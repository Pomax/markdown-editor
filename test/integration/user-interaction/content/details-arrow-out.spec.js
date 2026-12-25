/**
 * @fileoverview Integration tests for moving the cursor out of a details
 * block's summary with the arrow keys, in the writing view.
 */

import { expect, test } from '@playwright/test';
import {
  HOME,
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  setWritingView,
  treeCursorTextAround,
} from '../../test-utils.js';

const HEADING = `Yes, \`<details>\` is supported.`;
const SUMMARY = `The details element lets you fold "lots of stuff" behind a summary.`;
const CONTENT = [
  `#### ${HEADING}`,
  ``,
  `<details>`,
  ``,
  `<summary>${SUMMARY}</summary>`,
  ``,
  `It's super useful, so you can use those.`,
  ``,
  `</details>`,
  ``,
  `Additional text`,
  ``,
].join(`\n`);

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
 * Where the tree cursor and the caret are: the type and content of the
 * block the tree cursor is in, and the element the caret is in.
 * @returns {Promise<{ type: string | undefined, content: string | undefined, caretIn: string }>}
 */
function cursorPlace() {
  return page.evaluate(() => {
    const editor = /** @type {any} */ (window).__editor;
    const cursor = editor?.syntaxTree?.treeCursor;
    const node = cursor && editor.syntaxTree.findNodeById(cursor.blockNodeId ?? cursor.nodeId);
    const anchor = window.getSelection()?.anchorNode;
    const element = anchor instanceof Element ? anchor : anchor?.parentElement;
    return {
      type: node?.type,
      content: node?.content,
      caretIn: element
        ? `${element.tagName.toLowerCase()}.${element.className} in ${element.parentElement?.className}`
        : `nothing`,
    };
  });
}

/**
 * Loads the document and puts the cursor in the summary by a click on it.
 */
async function clickSummary() {
  await setWritingView(page);
  await loadContent(page, CONTENT);
  const summary = page.locator(`.editor .html-summary .md-paragraph`);
  await summary.waitFor({ state: `visible` });
  await clickInEditor(page, summary);
  await expect.poll(async () => (await cursorPlace()).content).toBe(SUMMARY);
}

test(`Up in the summary of a details block moves the cursor into the heading above it`, async () => {
  await clickSummary();
  await page.keyboard.press(`ArrowUp`);
  await expect.poll(cursorPlace).toMatchObject({ type: `heading4`, content: HEADING });
});

test(`Left at the start of the summary of a details block moves the cursor to the end of the heading above it`, async () => {
  await clickSummary();
  await page.keyboard.press(HOME);
  await page.keyboard.press(`ArrowLeft`);
  await expect.poll(cursorPlace).toMatchObject({ type: `heading4`, content: HEADING });
  expect(await treeCursorTextAround(page, 3, 1)).toEqual({
    type: `heading4`,
    before: `ed.`,
    after: ``,
  });
});

test(`Down in the heading above a details block moves the cursor into its summary`, async () => {
  await clickSummary();
  await clickInEditor(page, page.locator(`.editor > [data-node-id]`, { hasText: `is supported` }));
  await expect.poll(async () => (await cursorPlace()).type).toBe(`heading4`);
  await page.keyboard.press(`ArrowDown`);
  await expect.poll(cursorPlace).toMatchObject({ type: `paragraph`, content: SUMMARY });
});
