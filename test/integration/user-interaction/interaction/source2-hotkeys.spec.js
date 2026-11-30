/**
 * @fileoverview Integration tests for keyboard shortcuts in source2 mode.
 *
 * Verifies that formatting hotkeys (Ctrl+B, Ctrl+I, Ctrl+K, etc.) work
 * in the source2 textarea by triggering the same code path as toolbar
 * button clicks, that Ctrl+Z undoes an edit made in either view from
 * either view, that in either view only the key chosen in the Preferences
 * dialog's Undo section redoes, and that shortcuts are exact.
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { KeyboardHandler } from '../../../../src/web/scripts/editor/handlers/keyboard-handler.js';
import {
  END,
  HOME,
  MOD,
  REDO_SETTINGS,
  clickInEditor,
  closeApp,
  expectUndoAndRedo,
  launchApp,
  loadContent,
  pressLetterInOtherCase,
  projectRoot,
  setSource2View,
  setWritingView,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  rmSync(path.join(projectRoot, `test-results`, `settings`, path.basename(test.info().file)), {
    recursive: true,
    force: true,
  });
  ({ app, page } = await launchApp());
});

test.afterAll(async () => {
  await closeApp(app);
});

test.beforeEach(async () => {
  await setWritingView(page);
});

/**
 * Returns the current textarea value in source2 mode.
 * @returns {Promise<string>}
 */
async function getTextareaValue() {
  return page.locator(`#editor.source-view-v2 textarea`).inputValue();
}

/**
 * Returns the editor's markdown.
 * @returns {Promise<string>}
 */
async function getEditorContent() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}

test.describe(`Source2 hotkey formatting`, () => {
  test(`Ctrl+B wraps selected text with ** delimiters`, async () => {
    await loadContent(page, `make this bold`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 9));
    await page.keyboard.press(`${MOD}+b`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`make **this** bold`);
  });

  test(`Ctrl+I wraps selected text with * delimiters`, async () => {
    await loadContent(page, `make this italic`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 9));
    await page.keyboard.press(`${MOD}+i`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`make *this* italic`);
  });

  test(`Ctrl+\` wraps selected text with backtick delimiters`, async () => {
    await loadContent(page, `make this code`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 9));
    await page.keyboard.press(`${MOD}+\``);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`make \`this\` code`);
  });

  test(`Ctrl+B with collapsed cursor bolds the word under the caret`, async () => {
    await loadContent(page, `bold this word`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(7, 7));
    await page.keyboard.press(`${MOD}+b`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`bold **this** word`);
  });

  test(`Ctrl+Alt+1 changes line to heading 1`, async () => {
    await loadContent(page, `plain paragraph`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));
    await page.keyboard.press(`${MOD}+Alt+1`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`# plain paragraph`);
  });

  test(`Ctrl+Alt+0 changes heading back to paragraph`, async () => {
    await loadContent(page, `## a heading`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 5));
    await page.keyboard.press(`${MOD}+Alt+0`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`a heading`);
  });

  test(`Ctrl+Shift+Q toggles blockquote prefix`, async () => {
    await loadContent(page, `a quote`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));
    await page.keyboard.press(`${MOD}+Shift+q`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`> a quote`);
  });

  test(`Tab types a tab character at the caret`, async () => {
    await loadContent(page, `a quote`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));
    await page.keyboard.press(`Tab`);
    await page.waitForTimeout(200);

    expect(await getTextareaValue()).toBe(`a \tquote`);
    await expect(textarea).toBeFocused();
  });

  test(`Shift+Tab changes nothing and keeps the focus in the textarea`, async () => {
    await loadContent(page, `a quote`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));
    await page.keyboard.press(`Shift+Tab`);
    await page.waitForTimeout(200);

    expect(await getTextareaValue()).toBe(`a quote`);
    await expect(textarea).toBeFocused();
  });

  test(`Ctrl+- wraps selected text with ~~ delimiters`, async () => {
    await loadContent(page, `strike this out`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(7, 11));
    await page.keyboard.press(`${MOD}+-`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`strike ~~this~~ out`);
  });

  test(`Ctrl+Shift+ArrowDown wraps selected text with <sub> tags`, async () => {
    await loadContent(page, `H2O`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(1, 2));
    await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`H<sub>2</sub>O`);
  });

  test(`Ctrl+Shift+ArrowUp wraps selected text with <sup> tags`, async () => {
    await loadContent(page, `x2`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(1, 2));
    await page.keyboard.press(`${MOD}+Shift+ArrowUp`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`x<sup>2</sup>`);
  });

  test(`Ctrl+Shift+B toggles unordered list prefix`, async () => {
    await loadContent(page, `a list item`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));
    await page.keyboard.press(`${MOD}+Shift+b`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`- a list item`);
  });

  test(`Ctrl+Shift+N toggles ordered list prefix`, async () => {
    await loadContent(page, `a numbered item`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));
    await page.keyboard.press(`${MOD}+Shift+n`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`1. a numbered item`);
  });

  test(`Ctrl+Shift+X toggles checklist prefix`, async () => {
    await loadContent(page, `a task`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(2, 2));
    await page.keyboard.press(`${MOD}+Shift+x`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`- [ ] a task`);
  });

  test(`Ctrl+Shift+I opens the image dialog`, async () => {
    await loadContent(page, `some text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await page.keyboard.press(`${MOD}+Shift+i`);
    await page.waitForTimeout(200);

    const dialog = page.locator(`.image-dialog`);
    await expect(dialog).toBeVisible();

    // Close the dialog
    await page.locator(`.image-btn--cancel`).click();
  });

  test(`Ctrl+Shift+T opens the table dialog`, async () => {
    await loadContent(page, `some text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await page.keyboard.press(`${MOD}+Shift+t`);
    await page.waitForTimeout(200);

    const dialog = page.locator(`.table-dialog`);
    await expect(dialog).toBeVisible();

    // Close the dialog
    await page.locator(`.table-btn--cancel`).click();
  });

  test(`Ctrl+K opens the link dialog`, async () => {
    await loadContent(page, `some text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await page.keyboard.press(`${MOD}+k`);
    await page.waitForTimeout(200);

    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    // Close the dialog
    await page.locator(`.link-btn--cancel`).click();
  });

  test(`Ctrl+K with cursor on a word prefills the link text field`, async () => {
    await loadContent(page, `click here please`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(8, 8));
    await page.keyboard.press(`${MOD}+k`);
    await page.waitForTimeout(200);

    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    const textInput = page.locator(`#link-text`);
    await expect(textInput).toHaveValue(`here`);

    // Close the dialog
    await page.locator(`.link-btn--cancel`).click();
  });

  test(`Ctrl+K link dialog inserts markdown link`, async () => {
    await loadContent(page, `click here please`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(8, 8));
    await page.keyboard.press(`${MOD}+k`);
    await page.waitForTimeout(200);

    const urlInput = page.locator(`#link-url`);
    await urlInput.fill(`https://example.com`);
    await page.locator(`.link-btn--insert`).click();
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`click [here](https://example.com) please`);
  });

  test(`Ctrl+K with selected text prefills the link text field`, async () => {
    await loadContent(page, `click here please`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 10));
    await page.keyboard.press(`${MOD}+k`);
    await page.waitForTimeout(200);

    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    const textInput = page.locator(`#link-text`);
    await expect(textInput).toHaveValue(`here`);

    await page.locator(`.link-btn--cancel`).click();
  });

  test(`Ctrl+K with no word under cursor opens dialog with empty text`, async () => {
    await loadContent(page, `hello  world`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    // Place cursor on the second space (between the two spaces)
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 6));
    await page.keyboard.press(`${MOD}+k`);
    await page.waitForTimeout(200);

    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    const textInput = page.locator(`#link-text`);
    await expect(textInput).toHaveValue(``);

    await page.locator(`.link-btn--cancel`).click();
  });

  test(`Ctrl+K with selection inserts link replacing the selection`, async () => {
    await loadContent(page, `click here please`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 10));
    await page.keyboard.press(`${MOD}+k`);
    await page.waitForTimeout(200);

    const urlInput = page.locator(`#link-url`);
    await urlInput.fill(`https://example.com`);
    await page.locator(`.link-btn--insert`).click();
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`click [here](https://example.com) please`);
  });

  test(`Ctrl+B with collapsed cursor toggles bold off on already-bold word`, async () => {
    await loadContent(page, `some **bold** text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(8, 8));
    await page.keyboard.press(`${MOD}+b`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`some bold text`);
  });

  test(`Ctrl+I with collapsed cursor toggles italic off on already-italic word`, async () => {
    await loadContent(page, `some *italic* text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(7, 7));
    await page.keyboard.press(`${MOD}+i`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`some italic text`);
  });

  test(`Ctrl+- with collapsed cursor toggles strikethrough off`, async () => {
    await loadContent(page, `some ~~struck~~ text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(9, 9));
    await page.keyboard.press(`${MOD}+-`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`some struck text`);
  });

  test(`Ctrl+\` with collapsed cursor toggles code off on already-code word`, async () => {
    await loadContent(page, `some \`code\` text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(7, 7));
    await page.keyboard.press(`${MOD}+\``);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`some code text`);
  });

  test(`Ctrl+I with collapsed cursor does not highlight the word`, async () => {
    await loadContent(page, `italic this word`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(9, 9));
    await page.keyboard.press(`${MOD}+i`);
    await page.waitForTimeout(200);

    const selStart = await textarea.evaluate(
      (/** @type {HTMLTextAreaElement} */ el) => el.selectionStart,
    );
    const selEnd = await textarea.evaluate(
      (/** @type {HTMLTextAreaElement} */ el) => el.selectionEnd,
    );
    expect(selStart).toBe(selEnd);
  });

  test(`Ctrl+Shift+ArrowUp with collapsed cursor does not highlight the word`, async () => {
    await loadContent(page, `x squared`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));
    await page.keyboard.press(`${MOD}+Shift+ArrowUp`);
    await page.waitForTimeout(200);

    const selStart = await textarea.evaluate(
      (/** @type {HTMLTextAreaElement} */ el) => el.selectionStart,
    );
    const selEnd = await textarea.evaluate(
      (/** @type {HTMLTextAreaElement} */ el) => el.selectionEnd,
    );
    expect(selStart).toBe(selEnd);
  });

  test(`Ctrl+Shift+ArrowDown with collapsed cursor does not highlight the word`, async () => {
    await loadContent(page, `H2O`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(1, 1));
    await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
    await page.waitForTimeout(200);

    const selStart = await textarea.evaluate(
      (/** @type {HTMLTextAreaElement} */ el) => el.selectionStart,
    );
    const selEnd = await textarea.evaluate(
      (/** @type {HTMLTextAreaElement} */ el) => el.selectionEnd,
    );
    expect(selStart).toBe(selEnd);
  });

  test(`Ctrl+Shift+ArrowUp with collapsed cursor toggles superscript off`, async () => {
    await loadContent(page, `x<sup>2</sup> is`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 6));
    await page.keyboard.press(`${MOD}+Shift+ArrowUp`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`x2 is`);
  });

  test(`Ctrl+Shift+ArrowDown with collapsed cursor toggles subscript off`, async () => {
    await loadContent(page, `H<sub>2</sub>O`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 6));
    await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`H2O`);
  });

  test(`Ctrl+Shift+ArrowUp on selected subscript text replaces sub with sup`, async () => {
    await loadContent(page, `H<sub>2</sub>O`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 7));
    await page.keyboard.press(`${MOD}+Shift+ArrowUp`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`H<sup>2</sup>O`);
  });

  test(`Ctrl+Shift+ArrowDown on selected superscript text replaces sup with sub`, async () => {
    await loadContent(page, `x<sup>2</sup>`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(6, 7));
    await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toBe(`x<sub>2</sub>`);
  });

  test(`Ctrl+Shift+C toggles code-block prefix`, async () => {
    await loadContent(page, `some code`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));
    await page.keyboard.press(`${MOD}+Shift+c`);
    await page.waitForTimeout(200);

    const value = await getTextareaValue();
    expect(value).toContain(`\`\`\``);
  });

  test(`Ctrl+Shift+C on an indented list item fences it at its own indentation`, async () => {
    await loadContent(page, `- item\n  - nested item`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) =>
      el.setSelectionRange(12, 12),
    );
    await page.keyboard.press(`${MOD}+Shift+c`);
    await expect.poll(getTextareaValue).toBe(`- item\n  \`\`\`\n  - nested item\n  \`\`\``);

    await page.keyboard.press(`${MOD}+Shift+c`);
    await expect.poll(getTextareaValue).toBe(`- item\n  - nested item`);
  });

  test(`applying same format twice with collapsed cursor toggles it off`, async () => {
    await loadContent(page, `some text`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(7, 7));
    await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
    await page.waitForTimeout(200);

    let value = await getTextareaValue();
    expect(value).toBe(`some <sub>text</sub>`);

    // Move cursor back onto the word and toggle off
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) =>
      el.setSelectionRange(10, 10),
    );
    await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
    await page.waitForTimeout(200);

    value = await getTextareaValue();
    expect(value).toBe(`some text`);
  });
});

test.describe(`Undo across views`, () => {
  test(`Ctrl+Z in source view undoes text typed in writing view`, async () => {
    await loadContent(page, `start`);
    await clickInEditor(page, page.locator(`#editor [data-node-id]`).first());
    await page.keyboard.press(END);
    await page.keyboard.type(` more`);
    await expect.poll(getEditorContent).toBe(`start more`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await page.keyboard.press(`${MOD}+z`);

    await expect.poll(getTextareaValue).toBe(`start`);
  });

  test(`Ctrl+Z in writing view undoes text typed in source view`, async () => {
    await loadContent(page, `start`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 5));
    await page.keyboard.type(` more`);
    await expect.poll(getTextareaValue).toBe(`start more`);
    await setWritingView(page);
    const paragraph = page.locator(`#editor [data-node-id]`).first();
    await paragraph.waitFor();
    await clickInEditor(page, paragraph);
    await page.keyboard.press(`${MOD}+z`);

    await expect.poll(getEditorContent).toBe(`start`);
  });

  test(`Ctrl+Z in source view undoes text typed in source view`, async () => {
    await loadContent(page, `start`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(5, 5));
    await page.keyboard.type(` more`);
    await expect.poll(getTextareaValue).toBe(`start more`);
    await page.keyboard.press(`${MOD}+z`);

    await expect.poll(getTextareaValue).toBe(`start`);
  });

  test(`Ctrl+Z in source view leaves the caret where the undone typing was`, async () => {
    await loadContent(page, `one three`);
    await setSource2View(page);

    const textarea = page.locator(`#editor.source-view-v2 textarea`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(3, 3));
    await page.keyboard.type(` two`);
    await expect.poll(getTextareaValue).toBe(`one two three`);
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(getTextareaValue).toBe(`one three`);
    await page.keyboard.type(`X`);

    await expect.poll(getTextareaValue).toBe(`oneX three`);
  });
});

test.describe(`Shortcuts are exact, by the character and whatever its case`, () => {
  const isMac = process.platform === `darwin`;

  /** @typedef {Record<string, boolean>} Held */

  /** @type {Held} */
  const CTRL = { [isMac ? `metaKey` : `ctrlKey`]: true };
  const CTRL_SHIFT = { ...CTRL, shiftKey: true };
  const CTRL_ALT = { ...CTRL, altKey: true };

  /** @type {[string, Held, string][]} */
  const SHORTCUTS = [
    [`b`, CTRL, `format:bold`],
    [`i`, CTRL, `format:italic`],
    [`k`, CTRL, `insert:link`],
    [`\``, CTRL, `format:code`],
    [`-`, CTRL, `format:strikethrough`],
    [`ArrowDown`, CTRL_SHIFT, `format:subscript`],
    [`ArrowUp`, CTRL_SHIFT, `format:superscript`],
    [`1`, CTRL_ALT, `changeType:heading1`],
    [`2`, CTRL_ALT, `changeType:heading2`],
    [`3`, CTRL_ALT, `changeType:heading3`],
    [`4`, CTRL_ALT, `changeType:heading4`],
    [`5`, CTRL_ALT, `changeType:heading5`],
    [`6`, CTRL_ALT, `changeType:heading6`],
    [`0`, CTRL_ALT, `changeType:paragraph`],
    [`q`, CTRL_SHIFT, `changeType:blockquote`],
    [`c`, CTRL_SHIFT, `changeType:code-block`],
    [`m`, CTRL_SHIFT, `changeType:math-block`],
    [`i`, CTRL_SHIFT, `insert:image`],
    [`v`, CTRL_SHIFT, `insert:video`],
    [`a`, CTRL_SHIFT, `insert:audio`],
    [`t`, CTRL_SHIFT, `insert:table`],
    [`b`, CTRL_SHIFT, `list:unordered-list`],
    [`n`, CTRL_SHIFT, `list:ordered-list`],
    [`x`, CTRL_SHIFT, `list:checklist`],
    [`f`, CTRL, `search:open`],
    [`/`, CTRL, `view:toggle`],
  ];

  /**
   * The actions of the shortcuts that key presses are found to be.
   * @param {object[]} presses - What each press's event has, beside no modifiers and no codes.
   * @returns {(string | undefined)[]}
   */
  function actionsOf(presses) {
    const handler = new KeyboardHandler(/** @type {any} */ (undefined));
    const none = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    return presses.map((press) => {
      const event = /** @type {any} */ ({ code: ``, keyCode: 0, ...none, ...press });
      return handler.findMatchingShortcut(event)?.action;
    });
  }

  test(`every shortcut is found by its character, in either case`, () => {
    const actions = SHORTCUTS.map(([, , action]) => action);
    const lower = SHORTCUTS.map(([key, held]) => ({ key, ...held }));
    const upper = lower.map((press) => ({
      ...press,
      key: press.key.length === 1 ? press.key.toUpperCase() : press.key,
    }));
    expect(actionsOf(lower)).toEqual(actions);
    expect(actionsOf(upper)).toEqual(actions);
  });

  test(`no shortcut goes by a code or by where a key is on the keyboard`, () => {
    const presses = [
      { key: `?`, code: `KeyB`, keyCode: 66, ...CTRL },
      { key: `?`, code: `KeyQ`, keyCode: 81, ...CTRL_SHIFT },
      { key: `^`, code: `Backquote`, keyCode: 192, ...CTRL },
      { key: `#`, code: `Slash`, keyCode: 191, ...CTRL },
      { key: `?`, code: `Minus`, keyCode: 189, ...CTRL },
      { key: `&`, code: `Digit1`, keyCode: 49, ...CTRL_ALT },
    ];
    expect(actionsOf(presses)).toEqual(presses.map(() => undefined));
  });

  test(`no shortcut is found with a modifier more or a modifier fewer than it has`, () => {
    for (const [key, held, action] of SHORTCUTS) {
      for (const modifier of [`altKey`, `ctrlKey`, `metaKey`, `shiftKey`]) {
        const [found] = actionsOf([{ key, ...held, [modifier]: !held[modifier] }]);
        expect(found).not.toBe(action);
      }
    }
  });

  /**
   * Loads a paragraph into writing view, with the caret after its second
   * letter.
   */
  async function putCaretInParagraph() {
    await loadContent(page, `first`);
    await clickInEditor(page, page.locator(`#editor [data-node-id]`).first());
    await page.keyboard.press(HOME);
    await page.keyboard.press(`ArrowRight`);
    await page.keyboard.press(`ArrowRight`);
  }

  for (const [key, result] of [
    [`Enter`, `fi\n\nrst`],
    [`Backspace`, `frst`],
    [`Delete`, `fist`],
  ]) {
    test(`${key} edits, and with a modifier held it does not`, async () => {
      const caret = () => page.evaluate(() => window.getSelection()?.focusOffset);
      const browserEdits = () => page.evaluate(() => /** @type {any} */ (window).browserEdits);
      await putCaretInParagraph();
      await page.evaluate(() => {
        /** @type {string[]} */
        const edits = [];
        /** @type {any} */ (window).browserEdits = edits;
        const record = (/** @type {Event} */ event) => {
          edits.push(`${event.type} ${/** @type {InputEvent} */ (event).inputType}`);
        };
        document.addEventListener(`beforeinput`, record, true);
        document.addEventListener(`input`, record, true);
      });
      for (const modifier of [`Alt`, `Control`, `Meta`, `Shift`]) {
        await page.keyboard.press(`${modifier}+${key}`);
        await page.waitForTimeout(50);
        expect.soft(await browserEdits(), modifier).toEqual([]);
        expect.soft(await getEditorContent(), modifier).toBe(`first`);
        expect.soft(await caret(), modifier).toBe(2);
      }
      await page.keyboard.press(key);
      await expect.poll(getEditorContent).toBe(result);
    });
  }

  test(`a letter is typed, and with Ctrl, Cmd or Alt held it is not`, async () => {
    await putCaretInParagraph();
    for (const modifier of isMac ? [`Control`, `Meta`] : [`Alt`, `Control`, `Meta`]) {
      await page.keyboard.press(`${modifier}+j`);
      await page.waitForTimeout(50);
      expect(await getEditorContent()).toBe(`first`);
    }
    await page.keyboard.press(`j`);
    await expect.poll(getEditorContent).toBe(`fijrst`);
  });

  test(`Ctrl+A selects the block, and with another modifier held it does not`, async () => {
    const selected = () => page.evaluate(() => window.getSelection()?.toString().trim());
    await putCaretInParagraph();
    for (const modifier of [`Alt`, isMac ? `Control` : `Meta`]) {
      await page.keyboard.press(`${modifier}+${MOD}+a`);
      await page.waitForTimeout(50);
      expect(await selected()).toBe(``);
    }
    await page.keyboard.press(`${MOD}+a`);
    await expect.poll(selected).toBe(`first`);
  });

  test(`Ctrl+A selects the block, whatever the case of the A`, async () => {
    await loadContent(page, `first\n\nsecond`);
    await clickInEditor(page, page.locator(`#editor [data-node-id]`).first());
    await pressLetterInOtherCase(page, { letter: `A`, shift: false });
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString().trim()))
      .toBe(`first`);
  });
});

test.describe(`Undo and redo by the redo setting`, () => {
  /**
   * Opens Preferences on its Undo section.
   */
  async function openUndoPreferences() {
    await app.sendMenuAction(`edit:preferences`);
    await page.locator(`.preferences-nav-link[data-section="pref-undo"]`).click();
  }

  /**
   * Ticks or unticks the option in Preferences and saves it.
   * @param {boolean} ticked
   */
  async function chooseInPreferences(ticked) {
    await openUndoPreferences();
    const option = page.locator(`#redo-with-shift-z`);
    if (ticked) await option.check();
    else await option.uncheck();
    await page.locator(`.preferences-btn--save`).click();
    await expect(page.locator(`dialog.preferences-dialog`)).toBeHidden();
  }

  /**
   * Types in a view, and expects undo and redo to work there as a state of
   * the redo setting has it.
   * @param {string} view
   * @param {typeof REDO_SETTINGS[number]} setting
   * @param {import('@playwright/test').Page} [pg] - The page of another start of the app.
   */
  async function expectUndoAndRedoIn(view, setting, pg = page) {
    const textarea = pg.locator(`#editor.source-view-v2 textarea`);
    const read = () =>
      view === `writing`
        ? pg.evaluate(() => window.editorAPI?.getContent() ?? ``)
        : textarea.inputValue();
    await setWritingView(pg);
    await loadContent(pg, `start`);
    if (view === `writing`) {
      await clickInEditor(pg, pg.locator(`#editor [data-node-id]`).first());
      await pg.keyboard.press(END);
    } else {
      await setSource2View(pg);
      await textarea.focus();
      await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) =>
        el.setSelectionRange(5, 5),
      );
    }
    await pg.keyboard.type(` more`);
    await expect.poll(read).toBe(`start more`);
    await expectUndoAndRedo(pg, read, setting);
  }

  test(`Preferences ends with an Undo section that has the option, ticked`, async () => {
    await openUndoPreferences();
    const mod = process.platform === `darwin` ? `cmd` : `ctrl`;
    await expect(page.locator(`.preferences-nav-link`).last()).toHaveText(`Undo`);
    await expect(page.locator(`.preferences-fieldset`).last().locator(`label`)).toHaveText(
      `use ${mod}+shift+Z instead of ${mod}+Y for redo`,
    );
    await expect(page.locator(`#pref-undo input[type="checkbox"]`)).toBeChecked();
    await page.locator(`.preferences-btn--cancel`).click();
  });

  test(`the sections of Preferences, and the list of them, are in alphabetical order`, async () => {
    await openUndoPreferences();
    const links = await page.locator(`.preferences-nav-link`).allTextContents();
    const legends = await page.locator(`.preferences-fieldset legend`).allTextContents();
    expect(links).toEqual([...links].sort((a, b) => a.localeCompare(b)));
    expect(legends).toEqual(links);
    await page.locator(`.preferences-btn--cancel`).click();
  });

  test(`with the redo setting never saved it is on: ${REDO_SETTINGS[0].rule}`, async () => {
    await expectUndoAndRedoIn(`writing`, REDO_SETTINGS[0]);
  });

  for (const setting of REDO_SETTINGS) {
    for (const view of [`writing`, `source`]) {
      test(`with the redo setting ${setting.state}, in ${view} view ${setting.rule}`, async () => {
        await chooseInPreferences(setting.withShiftZ);
        await expectUndoAndRedoIn(view, setting);
      });
    }

    test(`with the redo setting ${setting.state}, the next start has it ${setting.state}`, async () => {
      test.setTimeout(30_000);
      await chooseInPreferences(setting.withShiftZ);
      const next = await launchApp();
      try {
        await expectUndoAndRedoIn(`writing`, setting, next.page);
      } finally {
        await closeApp(next.app);
      }
    });
  }
});
