/**
 * @fileoverview Integration tests for toolbar button clicks in source mode.
 *
 * Verifies that clicking toolbar buttons (bold, italic, strikethrough,
 * heading, blockquote, list, code, code-block) correctly modifies the
 * textarea content when the editor is in source mode. This exercises
 * the button-click → getFormatter() → source-formatter code path.
 *
 * Uses the project README.md as the base fixture.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  closeApp,
  launchApp,
  loadContent,
  projectRoot,
  setSourceView,
  setWritingView,
} from '../../test-utils.js';

import { parser } from '../../../../src/parser/dfa-parser.js';

const readmeContent = fs.readFileSync(path.join(projectRoot, `README.md`), `utf-8`);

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

test.beforeEach(async () => {
  await setWritingView(page);
});

/**
 * Returns the current textarea value in source mode.
 * @param {import('@playwright/test').Page} pg
 * @returns {Promise<string>}
 */
async function getTextareaValue(pg) {
  return pg.locator(`.editor.source-view-v2 textarea`).inputValue();
}

/**
 * Click a toolbar button by its data-button-id.
 * @param {import('@playwright/test').Page} pg
 * @param {string} buttonId
 */
async function clickToolbarButton(pg, buttonId) {
  await pg.locator(`[data-button-id="${buttonId}"]`).click();
  await pg.waitForTimeout(200);
}

test.describe(`Source toolbar — inline formatting via button click`, () => {
  test(`bold button wraps selected text with ** delimiters`, async () => {
    await loadContent(page, readmeContent);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    // Select the first 5 characters of the textarea
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 7));
    const before = await getTextareaValue(page);
    const selected = before.substring(2, 7);

    await clickToolbarButton(page, `bold`);

    const after = await getTextareaValue(page);
    expect(after).toContain(`**${selected}**`);
  });

  test(`italic button wraps selected text with * delimiters`, async () => {
    await loadContent(page, `make this italic`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 9));

    await clickToolbarButton(page, `italic`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`make *this* italic\n`);
  });

  test(`strikethrough button wraps selected text with ~~ delimiters`, async () => {
    await loadContent(page, `strike this out`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(7, 11));

    await clickToolbarButton(page, `strikethrough`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`strike ~~this~~ out\n`);
  });

  test(`code button wraps selected text with backtick delimiters`, async () => {
    await loadContent(page, `make this code`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 9));

    await clickToolbarButton(page, `code`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`make \`this\` code\n`);
  });

  test(`subscript button wraps selected text with <sub> tags`, async () => {
    await loadContent(page, `H2O`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(1, 2));

    await clickToolbarButton(page, `subscript`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`H<sub>2</sub>O\n`);
  });

  test(`superscript button wraps selected text with <sup> tags`, async () => {
    await loadContent(page, `x2`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(1, 2));

    await clickToolbarButton(page, `superscript`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`x<sup>2</sup>\n`);
  });

  for (const [buttonId, partly, whole, plain = `Bug fix`] of [
    [`bold`, `**B**ug fix`, `**Bug fix**`],
    [`bold`, `<b>B</b>ug fix`, `**Bug fix**`],
    [`bold`, `***B***ug fix`, `***B*ug fix**`, `*B*ug fix`],
    [`bold`, `**one** two\nthree`, `**one two\nthree**`, `one two\nthree`],
    [`italic`, `*B*ug fix`, `*Bug fix*`],
    [`strikethrough`, `~~B~~ug fix`, `~~Bug fix~~`],
    [`subscript`, `<sub>B</sub>ug fix`, `<sub>Bug fix</sub>`],
    [`superscript`, `<sup>B</sup>ug fix`, `<sup>Bug fix</sup>`],
    [`code`, `\`B\`ug fix`, `\`Bug fix\``],
  ]) {
    test(`${buttonId} button on ${partly} formats all of it, and clicking again removes that`, async () => {
      await loadContent(page, partly);
      await setSourceView(page);
      const textarea = page.locator(`.editor.source-view-v2 textarea`);
      await textarea.focus();
      await textarea.evaluate(
        (/** @type {HTMLTextAreaElement} */ el, length) => el.setSelectionRange(0, length),
        partly.length,
      );

      await clickToolbarButton(page, buttonId);
      expect(await getTextareaValue(page)).toBe(`${whole}\n`);
      await clickToolbarButton(page, buttonId);
      expect(await getTextareaValue(page)).toBe(`${plain}\n`);
    });
  }
});

test.describe(`Source toolbar — block formatting via button click`, () => {
  test(`heading1 button adds # prefix to the current line`, async () => {
    await loadContent(page, `plain paragraph`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));

    await clickToolbarButton(page, `heading1`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`# plain paragraph\n`);
  });

  test(`heading2 button adds ## prefix to the current line`, async () => {
    await loadContent(page, `plain paragraph`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));

    await clickToolbarButton(page, `heading2`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`## plain paragraph\n`);
  });

  test(`heading3 button adds ### prefix to the current line`, async () => {
    await loadContent(page, `plain paragraph`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));

    await clickToolbarButton(page, `heading3`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`### plain paragraph\n`);
  });

  test(`heading4 button adds #### prefix to the current line`, async () => {
    await loadContent(page, `plain paragraph`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));

    await clickToolbarButton(page, `heading4`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`#### plain paragraph\n`);
  });

  test(`paragraph button removes heading prefix`, async () => {
    await loadContent(page, `## a heading`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 5));

    await clickToolbarButton(page, `paragraph`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`a heading\n`);
  });

  test(`blockquote button adds > prefix to the current line`, async () => {
    await loadContent(page, `a quote`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));

    await clickToolbarButton(page, `blockquote`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`> a quote\n`);
  });

  test(`blockquote button on a quoted line takes one quote level off`, async () => {
    await loadContent(page, `> > a quote`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 6));

    await clickToolbarButton(page, `blockquote`);

    expect(await getTextareaValue(page)).toBe(`> a quote\n`);
  });

  test(`heading button on a quoted line keeps the quote marker`, async () => {
    await loadContent(page, `> a heading`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(4, 4));

    await clickToolbarButton(page, `heading1`);

    expect(await getTextareaValue(page)).toBe(`> # a heading\n`);
  });

  test(`paragraph button on a quoted heading keeps the quote marker`, async () => {
    await loadContent(page, `> # a heading`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 6));

    await clickToolbarButton(page, `paragraph`);

    expect(await getTextareaValue(page)).toBe(`> a heading\n`);
  });

  test(`unordered-list button adds - prefix to the current line`, async () => {
    await loadContent(page, `a list item`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));

    await clickToolbarButton(page, `unordered-list`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`- a list item\n`);
  });

  test(`ordered-list button adds 1. prefix to the current line`, async () => {
    await loadContent(page, `a numbered item`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));

    await clickToolbarButton(page, `ordered-list`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`1. a numbered item\n`);
  });

  test(`checklist button adds - [ ] prefix to the current line`, async () => {
    await loadContent(page, `a task`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));

    await clickToolbarButton(page, `checklist`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`- [ ] a task\n`);
  });

  test(`code-block button wraps content with triple-backtick fences`, async () => {
    await loadContent(page, `some code`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));

    await clickToolbarButton(page, `code-block`);

    const value = await getTextareaValue(page);
    expect(value).toContain(`\`\`\``);
  });
});

test.describe(`Source toolbar — collapsed cursor formatting`, () => {
  test(`bold button with collapsed cursor bolds the word under the caret`, async () => {
    await loadContent(page, `bold this word`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(7, 7));

    await clickToolbarButton(page, `bold`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`bold **this** word\n`);
  });

  test(`italic button with collapsed cursor italicizes the word under the caret`, async () => {
    await loadContent(page, `italic this word`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(9, 9));

    await clickToolbarButton(page, `italic`);

    const value = await getTextareaValue(page);
    expect(value).toBe(`italic *this* word\n`);
  });
});

test.describe(`Source toolbar — README.md content`, () => {
  test(`toolbar bold on README content modifies textarea correctly`, async () => {
    await loadContent(page, readmeContent);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    await textarea.focus();

    // Select the text of the README's first node
    const [readmeNode] = (await parser.parse(readmeContent)).children;
    const nodeMarkdown = readmeNode.toMarkdown();
    const value = await getTextareaValue(page);
    const nodeIdx = value.indexOf(nodeMarkdown);
    expect(nodeIdx).toBeGreaterThan(-1);
    const textEnd = nodeIdx + nodeMarkdown.length;
    await textarea.evaluate(
      (/** @type {HTMLTextAreaElement} */ el, range) => el.setSelectionRange(range[0], range[1]),
      [textEnd - readmeNode.content.length, textEnd],
    );

    await clickToolbarButton(page, `bold`);

    const after = await getTextareaValue(page);
    expect(after).toContain(`**${readmeNode.content}**`);
  });
});
