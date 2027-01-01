/**
 * @fileoverview Integration tests for the table of contents sidebar in the
 * source view.
 *
 * In the source view the sidebar lists the headings of the markdown in the
 * textarea, as that markdown is now: a heading typed there is listed, and
 * one taken out again by undo is not, while a line that only looks like a
 * heading, in a code block, never is. Scrolling marks the heading whose
 * section fills most of the view. Clicking a heading in the sidebar scrolls
 * the line it is written on to the top of the view and puts the caret in
 * it, and leaves the markdown in the textarea as it is, edits included.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  MOD,
  SHOWN_DOCUMENT,
  closeApp,
  launchApp,
  loadContent,
  projectRoot,
  setSourceView,
  setWritingView,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
});

test.afterAll(async () => {
  await closeApp(app);
});

/** Lines that fill more than the view. */
const FILLER = Array.from({ length: 70 }, (_, i) => `filler ${i + 1}`).join(`\n\n`);

/**
 * Loads a document in the writing view, and shows it in the source view,
 * scrolled to its top.
 * @param {string} content
 */
async function loadInSourceView(content) {
  await setWritingView(page);
  await loadContent(page, content);
  await setSourceView(page);
  await page.locator(`${SHOWN_DOCUMENT} .editor`).evaluate((editor) => {
    /** @type {HTMLElement} */ (editor.parentElement).scrollTop = 0;
  });
}

/**
 * The text of each heading the sidebar lists.
 * @returns {Promise<string[]>}
 */
function listed() {
  return page.locator(`${SHOWN_DOCUMENT} .toc-sidebar .toc-link`).allTextContents();
}

/**
 * The text of the heading the sidebar marks as active, or an empty string
 * when it marks none.
 * @returns {Promise<string>}
 */
async function active() {
  const marked = await page
    .locator(`${SHOWN_DOCUMENT} .toc-sidebar .toc-link.toc-active`)
    .allTextContents();
  return marked.join(`|`);
}

/**
 * The markdown in the textarea.
 * @returns {Promise<string>}
 */
function source() {
  return page.locator(`${SHOWN_DOCUMENT} .editor textarea`).inputValue();
}

/**
 * How far the line that some text of the textarea is on is below the top of
 * the view of the document's scroll container, in whole pixels.
 * @param {string} text
 * @returns {Promise<number>}
 */
function lineFromTop(text) {
  return page.evaluate((written) => {
    const editor = /** @type {any} */ (window).__editor;
    const renderer = editor.sourceRendererV2;
    const rect = renderer.getCaretRect(renderer.textarea.value.indexOf(written));
    const view = editor.container.parentElement.getBoundingClientRect();
    return Math.round(rect.top - view.top);
  }, text);
}

/**
 * Scrolls the view so that the line some text of the textarea is on is at
 * its top.
 * @param {string} text
 */
async function scrollLineToTop(text) {
  const fromTop = await lineFromTop(text);
  await page.locator(`${SHOWN_DOCUMENT} .editor`).evaluate((editor, by) => {
    /** @type {HTMLElement} */ (editor.parentElement).scrollTop += by;
  }, fromTop);
}

/**
 * Puts the caret at the end of the markdown in the textarea, with the
 * keyboard focus.
 */
async function caretAtEnd() {
  await page.locator(`${SHOWN_DOCUMENT} .editor textarea`).evaluate((element) => {
    const textarea = /** @type {HTMLTextAreaElement} */ (element);
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  });
}

/**
 * Clicks a heading in the sidebar.
 * @param {string} text
 */
async function clickInSidebar(text) {
  await page.locator(`${SHOWN_DOCUMENT} .toc-sidebar .toc-link`, { hasText: text }).click();
}

test.describe(`The table of contents sidebar in the source view`, () => {
  test(`lists the headings of the markdown, and no line in a code block that looks like one`, async () => {
    await loadInSourceView(
      `# Title\n\n## First\n\n\`\`\`sh\n# not a heading\n\`\`\`\n\n> ### In a quote\n\n## Second`,
    );

    await expect.poll(listed).toEqual([`Title`, `First`, `In a quote`, `Second`]);
  });

  test(`lists a heading typed in the textarea, and not one that undo takes out again`, async () => {
    await loadInSourceView(`# Title\n\n## First\n\ntext`);
    await expect.poll(listed).toEqual([`Title`, `First`]);

    await caretAtEnd();
    await page.keyboard.press(`Enter`);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`## Added`);
    await expect.poll(listed).toEqual([`Title`, `First`, `Added`]);

    await page.keyboard.type(`\`\`\``);
    await expect.poll(listed).toEqual([`Title`, `First`, `Added\`\`\``]);

    for (let i = 0; i < `## Added\`\`\``.length; i++) await page.keyboard.press(`${MOD}+z`);
    await expect.poll(listed).toEqual([`Title`, `First`]);
  });

  test(`a line typed in a code block that looks like a heading is not listed`, async () => {
    await loadInSourceView(`# Title\n\ntext`);

    await caretAtEnd();
    await page.keyboard.press(`Enter`);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`\`\`\``);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`# in code`);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`\`\`\``);
    await page.keyboard.press(`Enter`);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`## Real`);

    await expect.poll(listed).toEqual([`Title`, `Real`]);
  });

  test(`clicking a heading scrolls its line to the top of the view and puts the caret in it, and keeps edits`, async () => {
    await loadInSourceView(`# Title\n\n${FILLER}\n\n## Second Heading\n\n${FILLER}`);
    await caretAtEnd();
    await page.keyboard.type(` edited`);
    const edited = await source();
    expect(edited.endsWith(` edited`)).toBe(true);
    expect(Math.abs(await lineFromTop(`## Second Heading`))).toBeGreaterThan(100);

    await clickInSidebar(`Second Heading`);

    await expect
      .poll(async () => Math.abs(await lineFromTop(`## Second Heading`)))
      .toBeLessThanOrEqual(2);
    expect(await source()).toBe(edited);
    const caret = await page.locator(`${SHOWN_DOCUMENT} .editor textarea`).evaluate((element) => {
      const textarea = /** @type {HTMLTextAreaElement} */ (element);
      return {
        focused: document.activeElement === textarea,
        before: textarea.value.slice(0, textarea.selectionStart).split(`\n`).pop(),
        after: textarea.value.slice(textarea.selectionStart).split(`\n`)[0],
      };
    });
    expect(caret).toEqual({ focused: true, before: `## `, after: `Second Heading` });
    await expect.poll(active).toBe(`Second Heading`);
  });

  test(`clicking a heading written in a quote, or in a details block, scrolls to its line`, async () => {
    await loadInSourceView(
      `# Title\n\n${FILLER}\n\n> ### In a quote\n\n${FILLER}\n\n<details>\n\n<summary>More</summary>\n\n#### In details\n\n</details>\n\n${FILLER}`,
    );

    await clickInSidebar(`In a quote`);
    await expect
      .poll(async () => Math.abs(await lineFromTop(`> ### In a quote`)))
      .toBeLessThanOrEqual(2);

    await clickInSidebar(`In details`);
    await expect
      .poll(async () => Math.abs(await lineFromTop(`#### In details`)))
      .toBeLessThanOrEqual(2);
  });

  test(`scrolling marks the heading whose section fills most of the view`, async () => {
    const lorem = await readFile(path.join(projectRoot, `test`, `fixtures`, `lorem.md`), `utf-8`);
    await loadInSourceView(lorem);
    const headings = await listed();
    expect(headings).toContain(`Chapter 5`);

    await expect.poll(async () => headings.slice(0, 2).includes(await active())).toBe(true);

    await scrollLineToTop(`Chapter 5`);
    await expect.poll(active).toBe(`Chapter 5`);

    await scrollLineToTop(`Chapter 2`);
    await expect.poll(active).toBe(`Chapter 2`);
  });

  test(`back in the writing view the sidebar lists the headings typed in the source view`, async () => {
    await loadInSourceView(`# Title\n\ntext`);
    await caretAtEnd();
    await page.keyboard.press(`Enter`);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`## Typed in source`);
    await expect.poll(listed).toEqual([`Title`, `Typed in source`]);

    await setWritingView(page);
    await expect.poll(listed).toEqual([`Title`, `Typed in source`]);
    await expect(page.locator(`${SHOWN_DOCUMENT} .editor h2`)).toHaveText(`Typed in source`);
  });
});
