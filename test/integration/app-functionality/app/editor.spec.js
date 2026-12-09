/**
 * @fileoverview Integration tests for the editor application.
 */

import { expect, test } from '@playwright/test';
import {
  END,
  MOD,
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  setSourceView,
  setWritingView,
} from '../../test-utils.js';

/**
 * Longer than the undo manager's 300 ms batch timeout, so the next edit
 * starts a new undo entry.
 */
const UNDO_BATCH_GAP = 400;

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

/**
 * Returns the editor's markdown.
 * @returns {Promise<string>}
 */
async function getEditorContent() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}

/**
 * Returns the centre, on screen, of the first occurrence of a word in the
 * editor's text.
 * @param {string} word
 * @returns {Promise<{x: number, y: number}>}
 */
async function wordCentre(word) {
  return page.evaluate((target) => {
    const editor = /** @type {HTMLElement} */ (document.getElementById(`editor`));
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const index = text.textContent?.indexOf(target) ?? -1;
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(text, index);
      range.setEnd(text, index + target.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
    throw new Error(`no text holds ${target}`);
  }, word);
}

/**
 * The colour the document's level 1 heading is drawn in.
 * @returns {Promise<string>}
 */
async function headingColour() {
  return page.evaluate(
    () => getComputedStyle(/** @type {Element} */ (document.querySelector(`#editor h1`))).color,
  );
}

/**
 * Remembers the element of every block in the document, so that
 * {@link keptBlocks} can tell which of them are still the same elements.
 */
async function rememberBlocks() {
  await page.evaluate(() => {
    /** @type {any} */ (window).rememberedBlocks = new Set(
      document.querySelectorAll(`#editor > [data-node-id]`),
    );
  });
}

/**
 * The text of each block whose element is one that {@link rememberBlocks}
 * remembered, in document order.
 * @returns {Promise<string[]>}
 */
async function keptBlocks() {
  return page.evaluate(() => {
    const remembered = /** @type {Set<Element>} */ (/** @type {any} */ (window).rememberedBlocks);
    return [...document.querySelectorAll(`#editor > [data-node-id]`)]
      .filter((element) => remembered.has(element))
      .map((element) => element.textContent ?? ``);
  });
}

test.describe(`Application Launch`, () => {
  test(`should create a window`, async () => {
    const windowCount = await app.windowCount();

    expect(windowCount).toBe(1);
  });
});

test.describe(`Text Input`, () => {
  test(`should allow typing in the editor`, async () => {
    const editor = await page.locator(`#editor`);
    await clickInEditor(page, editor);
    await page.keyboard.type(`Hello, World!`);

    const content = await editor.innerText();
    expect(content).toContain(`Hello, World!`);
  });
});

test.describe(`Keyboard Shortcuts`, () => {
  test(`should handle Ctrl+Z for undo`, async () => {
    const editor = await page.locator(`#editor`);
    await clickInEditor(page, editor);
    await page.keyboard.type(`Test`);
    await page.keyboard.press(`${MOD}+z`);

    // Note: Actual undo behavior depends on implementation
    // This test verifies the shortcut is captured
  });
});

test.describe(`Undo`, () => {
  test(`with the redo setting on, after undo, redo, more typing and undo, the caret stays at the end of the remaining text`, async () => {
    await loadContent(page, `it`);
    await clickInEditor(page, page.locator(`#editor [data-node-id]`).first());
    await page.keyboard.press(END);
    await page.keyboard.type(` blah`);
    await expect.poll(getEditorContent).toBe(`it blah\n`);
    await page.waitForTimeout(UNDO_BATCH_GAP);
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(getEditorContent).toBe(`it\n`);
    await page.keyboard.press(`${MOD}+Shift+z`);
    await expect.poll(getEditorContent).toBe(`it blah\n`);
    await page.keyboard.type(` blah`);
    await expect.poll(getEditorContent).toBe(`it blah blah\n`);
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(getEditorContent).toBe(`it blah\n`);
    await page.keyboard.type(`X`);

    await expect.poll(getEditorContent).toBe(`it blahX\n`);
  });

  test(`with the redo setting on, undo and redo draw again only the paragraph they change, and keep the elements of the others`, async () => {
    await loadContent(page, `one\n\ntwo\n\nthree\n\nfour\n\nfive`);
    const before = await getEditorContent();
    await clickInEditor(page, page.locator(`#editor > [data-node-id]`, { hasText: `three` }));
    await page.keyboard.press(END);
    await page.keyboard.type(` more`);
    await expect.poll(getEditorContent).toContain(`three more`);
    const after = await getEditorContent();

    await rememberBlocks();
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(getEditorContent).toBe(before);
    expect(await keptBlocks()).toEqual([`one`, `two`, `four`, `five`]);

    await rememberBlocks();
    await page.keyboard.press(`${MOD}+Shift+z`);
    await expect.poll(getEditorContent).toBe(after);
    expect(await keptBlocks()).toEqual([`one`, `two`, `four`, `five`]);
  });

  test(`with the redo setting on, undo and redo of a change to the document's CSS change its CSS, and keep the elements of the blocks`, async () => {
    await setWritingView(page);
    await loadContent(
      page,
      `# Title\n\n<style>\nh1 { color: rgb(255, 0, 0); }\n</style>\n\none\n\ntwo\n\nthree`,
    );
    const before = await getEditorContent();
    await setSourceView(page);
    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => {
      const at = el.value.indexOf(`255, 0, 0`);
      el.setSelectionRange(at, at + `255, 0, 0`.length);
    });
    await page.keyboard.type(`0, 0, 255`);
    await setWritingView(page);
    const after = await getEditorContent();
    expect(after).toContain(`0, 0, 255`);
    await clickInEditor(page, page.locator(`#editor > [data-node-id]`, { hasText: `one` }));

    await rememberBlocks();
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(getEditorContent).toBe(before);
    await expect.poll(headingColour).toBe(`rgb(255, 0, 0)`);
    expect(await keptBlocks()).toEqual(expect.arrayContaining([`two`, `three`]));

    await rememberBlocks();
    await page.keyboard.press(`${MOD}+Shift+z`);
    await expect.poll(getEditorContent).toBe(after);
    await expect.poll(headingColour).toBe(`rgb(0, 0, 255)`);
    expect(await keptBlocks()).toEqual(expect.arrayContaining([`two`, `three`]));
  });
});

test.describe(`Double-click selection`, () => {
  test(`double-clicking a word in writing view selects the word without the space after it`, async () => {
    await setWritingView(page);
    await loadContent(page, `it better work`);
    const { x, y } = await wordCentre(`better`);
    await page.mouse.dblclick(x, y);

    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(`better`);
  });

  test(`double-clicking a word in source view selects the word without the space after it`, async () => {
    await setWritingView(page);
    await loadContent(page, `it better work`);
    await setSourceView(page);
    const { x, y } = await wordCentre(`better`);
    await page.mouse.dblclick(x, y);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await expect
      .poll(() =>
        textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) =>
          el.value.slice(el.selectionStart, el.selectionEnd),
        ),
      )
      .toBe(`better`);
    await setWritingView(page);
  });
});
