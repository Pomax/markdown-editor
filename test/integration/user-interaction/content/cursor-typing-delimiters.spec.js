/**
 * @fileoverview Integration tests for cursor position while typing inline
 * delimiters in writing view.
 *
 * Typing `*`, `_`, `~~`, or `<sub>` leaves the cursor immediately after
 * the typed character.  The test that types a character reference such as
 * `&larr;` and copies it is in clipboard.spec.js.
 */

import { expect, test } from '@playwright/test';
import {
  END,
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  setSourceView,
  setWritingView,
  treeCursorTextAround,
  typeAndGetCursor,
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

test(`cursor stays after * when typing "this is a *"`, async () => {
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `this is a *`);
  expect(lineText).toContain(`this is a *`);
  expect(cursorOffset).toBe(lineText.length);
});

test(`cursor stays after _ when typing "this is a _"`, async () => {
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `this is a _`);
  expect(lineText).toContain(`this is a _`);
  expect(cursorOffset).toBe(lineText.length);
});

test(`cursor stays after ~~ when typing "this is a ~~"`, async () => {
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `this is a ~~`);
  expect(lineText).toContain(`this is a ~~`);
  expect(cursorOffset).toBe(lineText.length);
});

test(`cursor stays after < when typing "<sub>"`, async () => {
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `<sub>`);
  expect(lineText).toContain(`<sub>`);
  expect(cursorOffset).toBe(lineText.length);
});

test(`cursor stays correct when completing bold **text**`, async () => {
  // Type the full sequence: **bold** — cursor should track correctly
  // through both matched delimiters.
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `**bold**`);
  // After the closing **, the rendered text is just "bold" and cursor
  // should be at the end of the visible text.
  expect(lineText).toBe(`bold`);
  expect(cursorOffset).toBe(4);
});

test(`cursor stays correct when completing italic *text*`, async () => {
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `*italic*`);
  expect(lineText).toBe(`italic`);
  expect(cursorOffset).toBe(6);
});

test(`cursor stays correct when completing bold+italic ***text***`, async () => {
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `***word***`);
  // After the closing ***, the rendered text is just "word" and cursor
  // should be at the end of the visible text.
  expect(lineText).toBe(`word`);
  expect(cursorOffset).toBe(4);
});

test(`typing **** is treated as plain text`, async () => {
  const { cursorOffset, lineText } = await typeAndGetCursor(page, `test ****`);
  expect(lineText).toContain(`****`);
  expect(cursorOffset).toBe(lineText.length);
});

test(`typing after closing ** produces plain text, not bold`, async () => {
  await loadContent(page, ``);
  await setWritingView(page);
  const editor = page.locator(`.editor`);
  await editor.click();
  await page.waitForTimeout(100);

  for (const ch of `**bold**`) {
    await page.keyboard.press(ch);
    await page.waitForTimeout(50);
  }
  for (const ch of ` after`) {
    await page.keyboard.press(ch === ` ` ? `Space` : ch);
    await page.waitForTimeout(50);
  }
  await page.waitForTimeout(100);

  await setSourceView(page);
  const srcText = await page.locator(`.editor textarea`).inputValue();
  expect(srcText).toMatch(/\*\*bold\*\* after/);
});

test(`an HTML entity typed in inline code stays as typed, and one typed after it becomes its character`, async () => {
  await typeAndGetCursor(page, `\`&amp;\` &amp;`);
  expect(await treeCursorTextAround(page, 20, 20)).toEqual({
    type: `paragraph`,
    before: `\`&amp;\` &`,
    after: ``,
  });
});

test(`an HTML entity typed in a code block stays as typed`, async () => {
  const fence = `\`\`\``;
  await loadContent(page, `${fence}\ncode\n${fence}`);
  await setWritingView(page);
  await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());
  await page.keyboard.press(END);
  for (const ch of ` &rarr;`) {
    await page.keyboard.press(ch === ` ` ? `Space` : ch);
    await page.waitForTimeout(50);
  }
  await expect
    .poll(() => page.evaluate(() => window.editorAPI?.getContent() ?? ``))
    .toContain(`code &rarr;`);
});

test(`an HTML entity typed in a table cell becomes its character`, async () => {
  await loadContent(page, `| a |\n| --- |\n| b |`);
  await setWritingView(page);
  await clickInEditor(page, page.locator(`.editor td`).first());
  await page.keyboard.press(END);
  for (const ch of `&rarr;`) {
    await page.keyboard.press(ch);
    await page.waitForTimeout(50);
  }
  await expect
    .poll(() => page.evaluate(() => window.editorAPI?.getContent() ?? ``))
    .toContain(`| b\u2192 |`);
});
