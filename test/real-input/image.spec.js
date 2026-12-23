/**
 * @fileoverview An image put in through the image dialog with the real
 * mouse and keyboard is shown: Ctrl+Shift+I opens the dialog, a click on
 * Browse shows the file dialog, in which the image is picked with the
 * keyboard, a click on Insert puts it in the document, and the image
 * the editor shows has loaded. The paragraph holding an image that does
 * not load, reached with the right arrow key from the end of the line
 * above it and selected with Shift+Home, is removed by Delete, as a line
 * of text is.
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
} from '../integration/test-utils.js';
import {
  HAS_RUNNER,
  NO_RUNNER,
  clickElement,
  lookAtTheResult,
  pickInFileDialog,
  runner,
  screenshotTheResult,
} from './runner.js';

test.skip(!HAS_RUNNER, NO_RUNNER);

/** @type {import('../integration/tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { visible: true }));
});

test.afterEach(screenshotTheResult(() => app));
test.afterEach(lookAtTheResult);

test.afterAll(async () => {
  await closeApp(app);
});

test(`an image picked with Browse and put in with Insert is shown`, async ({}, testInfo) => {
  const imagePath = testInfo.outputPath(`picture.png`);
  fs.copyFileSync(path.join(projectRoot, `test`, `fixtures`, `image.png`), imagePath);
  await loadContent(page, `Ctrl+Shift+I, Browse to an image, Insert: the image shows below.`);
  await clickElement(app, page.locator(`.editor [data-node-id]`).first());
  runner(`keys`, app.pid, `End`, `Control+Shift+I`);
  await expect(page.locator(`.image-dialog[open]`)).toHaveCount(1);
  await clickElement(app, page.locator(`.image-browse-btn`));
  await pickInFileDialog(app, imagePath);
  await expect(page.locator(`#image-src`)).toHaveValue(imagePath);
  await clickElement(app, page.locator(`.image-btn--insert`));
  await expect(page.locator(`.image-dialog[open]`)).toHaveCount(0);
  const image = page.locator(`.editor img`);
  await expect(image).toHaveCount(1);
  await expect
    .poll(() => image.evaluate((/** @type {HTMLImageElement} */ img) => img.naturalWidth))
    .toBeGreaterThan(0);
});

/** What the document of the image-removal test says the test does. */
const EXPLANATION = `Right arrow, Shift+Home and Delete remove the broken image below.`;

test(`the paragraph holding an image that does not load, selected with Shift+Home, is removed by Delete`, async () => {
  await setSourceView(page);
  await loadContent(
    page,
    `${EXPLANATION}\n\n![A screenshot of the editor](./nonsensefilename12345.png)\n\n`,
  );
  await setWritingView(page);
  await page.evaluate(() => {
    const text = /** @type {any} */ (window).__editor.syntaxTree.children[0];
    window.editorAPI?.placeCursorAtNode(text.id, text.content.length);
  });
  runner(`focus`, app.pid);
  runner(`keys`, app.pid, `ArrowRight`);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const line = document.querySelector(`.editor p.md-paragraph:has(img)`);
        const selection = window.getSelection();
        return !!line && !!selection?.isCollapsed && line.contains(selection.anchorNode);
      }),
    )
    .toBe(true);
  runner(`keys`, app.pid, `Shift+Home`);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const line = document.querySelector(`.editor p.md-paragraph:has(img)`);
        const img = line?.querySelector(`img`);
        const selection = window.getSelection();
        if (!line || !img || !selection || selection.rangeCount === 0) return false;
        const range = selection.getRangeAt(0);
        return (
          line.contains(range.startContainer) &&
          line.contains(range.endContainer) &&
          selection.containsNode(img)
        );
      }),
    )
    .toBe(true);
  runner(`keys`, app.pid, `Delete`);
  await expect
    .poll(() => page.evaluate(() => window.editorAPI?.getContent()))
    .toBe(`${EXPLANATION}\n`);
});
