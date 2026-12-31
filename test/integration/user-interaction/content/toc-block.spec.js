/**
 * @fileoverview Integration tests for a table of contents block in the
 * writing view, in the app.
 *
 * A table of contents block is as high as its list while the cursor is not
 * on it, and one line while it is, so moving the cursor on to it or off it
 * moves everything under it. The caret stays in view through that, to
 * within the one pixel a scroll offset is rounded by, also when the list is
 * taller than the view.
 */

import { expect, test } from '@playwright/test';
import {
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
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

/**
 * The text of the block the cursor is in, and by how many pixels the caret
 * is outside the view of the document's scroll container: the caret's own
 * box, or its block's where the caret has no box.
 * @returns {Promise<{ text: string, outside: number }>}
 */
function cursorBlock() {
  return page.evaluate(() => {
    const shown = /** @type {any} */ (window).__editor;
    const id = shown.getBlockNodeId();
    const block = shown.container.querySelector(`[data-node-id="${id}"]`);
    const view = shown.container.parentElement.getBoundingClientRect();
    const caret = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
    const box = caret?.height ? caret : block.getBoundingClientRect();
    return {
      text: shown.syntaxTree.findNodeById(id).content,
      outside: Math.round(Math.max(0, view.top - box.top, box.bottom - view.bottom)),
    };
  });
}

test.describe(`A table of contents block in the writing view`, () => {
  test(`moving the cursor on to a block whose list is taller than the view, and off it, keeps the caret in view`, async () => {
    const headings = Array.from({ length: 80 }, (_, i) => `## Heading ${i + 1}`);
    await setWritingView(page);
    await loadContent(page, [`before`, `[TOC]`, `after`, ...headings].join(`\n\n`));
    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `before` }));

    const listHeight = await editor
      .locator(`.md-toc nav`)
      .evaluate((list) => list.getBoundingClientRect().height);
    const viewHeight = await editor.evaluate((el) => el.parentElement?.clientHeight ?? 0);
    expect(listHeight).toBeGreaterThan(viewHeight);

    for (const [key, text] of [
      [`ArrowDown`, `[TOC]`],
      [`ArrowDown`, `after`],
      [`ArrowUp`, `[TOC]`],
      [`ArrowUp`, `before`],
    ]) {
      await page.keyboard.press(key);
      await expect.poll(async () => (await cursorBlock()).text).toBe(text);
      await expect.poll(async () => (await cursorBlock()).outside).toBeLessThanOrEqual(1);
    }
  });
});
