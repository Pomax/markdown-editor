/**
 * @fileoverview Integration tests for math blocks in the writing view.
 *
 * Typing a `\[` line and Enter makes a math block, as do the Math Block
 * button and Ctrl+Shift+M. Clicking the rendered math shows its source, as
 * does an arrow key that moves the cursor onto the block, which puts the
 * cursor at the block's start when moving down or right and at its end
 * when moving up or left, and the math is drawn in the page text colour
 * after that colour changes in the preferences.
 */

import { expect, test } from '@playwright/test';
import {
  END,
  HOME,
  MOD,
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  newDocument,
  setSourceView,
  setWritingView,
  treeCursorTextAround,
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

/**
 * The text of the focused math block's source element.
 * @param {import('@playwright/test').Locator} editor
 * @returns {Promise<string>}
 */
async function mathSource(editor) {
  return editor.locator(`.md-math-block code.md-content`).evaluate((el) => el.textContent ?? ``);
}

/**
 * Sets the page text colour through the preferences dialog.
 * @param {string} color
 */
async function setTextColor(color) {
  await app.sendMenuAction(`edit:preferences`);
  const dialog = page.locator(`dialog.preferences-dialog`);
  await expect(dialog).toBeVisible();
  await page.locator(`#color-page-text`).fill(color);
  await dialog.locator(`.preferences-btn--save`).click();
  await expect(dialog).toBeHidden();
}

test.describe(`Math blocks in the writing view`, () => {
  test(`typing \\[ + Enter creates an empty math block`, async () => {
    await page.evaluate(() => window.editorAPI?.setContent(``));
    await page.waitForSelector(`.editor [data-node-id]`);
    await setWritingView(page);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor);

    await page.keyboard.type(`\\[`);
    await page.keyboard.press(`Enter`);

    await expect(editor.locator(`[data-node-id].md-math-block`)).toBeVisible();

    const markdown = await page.evaluate(() => window.editorAPI?.getContent() ?? ``);
    expect(markdown).toBe(`\\[\n\n\\]\n`);
  });

  test(`\\[ is not converted until Enter`, async () => {
    await page.evaluate(() => window.editorAPI?.setContent(``));
    await page.waitForSelector(`.editor [data-node-id]`);
    await setWritingView(page);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor);

    await page.keyboard.type(`\\[`);

    await expect(editor.locator(`[data-node-id].md-paragraph`)).toBeVisible();
    await expect(editor.locator(`[data-node-id].md-math-block`)).toHaveCount(0);
  });

  test(`Enter inside a math block inserts a newline, and the block shows its source`, async () => {
    await page.evaluate(() => window.editorAPI?.setContent(``));
    await page.waitForSelector(`.editor [data-node-id]`);
    await setWritingView(page);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor);

    await page.keyboard.type(`\\[`);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`a = b`);
    await page.keyboard.press(`Enter`);
    await page.keyboard.type(`c = d`);

    const markdown = await page.evaluate(() => window.editorAPI?.getContent() ?? ``);
    expect(markdown).toBe(`\\[\na = b\nc = d\n\\]\n`);

    await expect(editor.locator(`[data-node-id].md-math-block`)).toHaveCount(1);
    expect(await mathSource(editor)).toBe(`a = b\nc = d\n`);
  });

  test(`the Math Block button turns a paragraph into a math block, and shows when the cursor is in one`, async () => {
    await setWritingView(page);
    await loadContent(page, `x^2`);

    const editor = page.locator(`.editor`);
    const button = page.locator(`[data-button-id="math-block"]`);
    await clickInEditor(page, editor.locator(`.md-paragraph`));
    await expect(button).not.toHaveClass(/active/);

    await button.click();

    const markdown = await page.evaluate(() => window.editorAPI?.getContent() ?? ``);
    expect(markdown).toBe(`\\[\nx^2\n\\]\n`);
    await expect(button).toHaveClass(/active/);
  });

  test(`Ctrl+Shift+M turns a paragraph into a math block`, async () => {
    await setWritingView(page);
    await loadContent(page, `x^2`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`));
    await page.keyboard.press(`${MOD}+Shift+M`);

    await expect
      .poll(() => page.evaluate(() => window.editorAPI?.getContent() ?? ``))
      .toBe(`\\[\nx^2\n\\]\n`);
  });

  test(`the Math Block button puts \\[ and \\] lines around the line in source view, and takes them off again`, async () => {
    await setWritingView(page);
    await loadContent(page, `x^2`);
    await setSourceView(page);

    const textarea = page.locator(`.editor.source-view-v2 textarea`);
    const button = page.locator(`[data-button-id="math-block"]`);
    await textarea.focus();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => el.setSelectionRange(1, 1));

    await button.click();
    await expect(textarea).toHaveValue(`\\[\nx^2\n\\]\n`);

    await button.click();
    await expect(textarea).toHaveValue(`x^2\n`);

    await setWritingView(page);
  });

  test(`clicking a math block's rendered math shows its source`, async () => {
    await setWritingView(page);
    await loadContent(page, `\\[\n\\frac{\\pi}{2}\n\\]\n\nafter`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    const rendered = editor.locator(`.md-math-block .katex`);
    await expect(rendered).toBeVisible();

    await clickInEditor(page, rendered);

    await expect(editor.locator(`.md-math-block .katex`)).toHaveCount(0);
    expect(await mathSource(editor)).toBe(`\\frac{\\pi}{2}\n`);
  });

  /**
   * Loads a document of a paragraph, a math block and a paragraph, puts
   * the caret in the paragraph holding `start`, presses `keys` one after
   * the other, and expects the cursor in the math block with `before` just
   * before it and `after` just after it, and the block showing its source.
   * @param {string} start
   * @param {string[]} keys
   * @param {string} before
   * @param {string} after
   */
  async function expectArrowIntoMath(start, keys, before, after) {
    await setWritingView(page);
    await loadContent(page, `before\n\n\\[\n\\frac{\\pi}{2}\n\\]\n\nafter`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: start }));
    await expect(editor.locator(`.md-math-block .katex`)).toBeVisible();

    for (const key of keys) await page.keyboard.press(key);

    await expect
      .poll(() => treeCursorTextAround(page, before.length, after.length))
      .toEqual({ type: `math-block`, before, after });
    await expect(editor.locator(`.md-math-block .katex`)).toHaveCount(0);
    expect(await mathSource(editor)).toBe(`\\frac{\\pi}{2}\n`);
  }

  test(`Down on the line above a math block puts the cursor at the block's start, and shows its source`, async () => {
    await expectArrowIntoMath(`before`, [`ArrowDown`], ``, `\\fr`);
  });

  test(`Up on the line below a math block puts the cursor at the block's end, and shows its source`, async () => {
    await expectArrowIntoMath(`after`, [`ArrowUp`], `{2}`, ``);
  });

  test(`Right at the end of the paragraph above a math block puts the cursor at the block's start`, async () => {
    await expectArrowIntoMath(`before`, [END, `ArrowRight`], ``, `\\fr`);
  });

  test(`Left at the start of the paragraph below a math block puts the cursor at the block's end`, async () => {
    await expectArrowIntoMath(`after`, [HOME, `ArrowLeft`], `{2}`, ``);
  });

  test(`math is drawn in the page text colour, in every tab, after that colour changes`, async () => {
    await setWritingView(page);
    await loadContent(page, `\\[\nx\n\\]\n\nafter`);
    const first = page.locator(`.editor`).first();
    await clickInEditor(page, first.locator(`.md-paragraph`, { hasText: `after` }));
    const firstMath = first.locator(`.md-math-block .katex`);
    await expect(firstMath).toBeVisible();

    await newDocument(app);
    const second = page.locator(`.editor`).first();
    await expect(second).toBeVisible();
    await page.evaluate((content) => window.editorAPI?.setContent(content), `\\[\ny\n\\]\n\nafter`);
    await clickInEditor(page, second.locator(`.md-paragraph`, { hasText: `after` }));
    const secondMath = second.locator(`.md-math-block .katex`);
    await expect(secondMath).toBeVisible();

    await setTextColor(`#ff0000`);

    await expect(secondMath).toHaveCSS(`color`, `rgb(255, 0, 0)`);
    await expect(firstMath).toHaveCSS(`color`, `rgb(255, 0, 0)`);

    await setTextColor(`#212529`);
  });
});
