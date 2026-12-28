/**
 * @fileoverview Integration tests for the image modal dialog: the image
 * toolbar button opens it, inserting from it creates a paragraph holding
 * the image, and on an existing image it opens pre-filled with that
 * image's data, with a red Delete button at the far left that removes the
 * image from the document, with the block it leaves empty, and its file
 * from disk.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  FIXTURE_IMAGE,
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  openDocumentWith,
  setWritingView,
  topLevelBlocks,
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
 * @returns {Promise<string>} The document's markdown.
 */
function editorContent() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}

/**
 * Puts a copy of the fixture image named `picture.png` next to a file,
 * writes a document to the file that shows the image after a line of text,
 * and opens it in the writing view.
 * @param {string} file
 */
async function openDocumentWithPicture(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(FIXTURE_IMAGE, path.join(path.dirname(file), `picture.png`));
  await setWritingView(page);
  await openDocumentWith(app, page, file, `some text\n\n![Picture](./picture.png)\n`);
}

test(`clicking image button opens the image modal`, async () => {
  const imageButton = page.locator(`[data-button-id="image"]`);
  await imageButton.click();

  const dialog = page.locator(`.image-dialog`);
  await expect(dialog).toBeVisible();

  // Verify the modal has the expected fields
  const srcInput = page.locator(`#image-src`);
  const altInput = page.locator(`#image-alt`);
  const hrefInput = page.locator(`#image-href`);
  const browseBtn = page.locator(`.image-browse-btn`);

  await expect(srcInput).toBeVisible();
  await expect(altInput).toBeVisible();
  await expect(hrefInput).toBeVisible();
  await expect(browseBtn).toBeVisible();

  // Cancel the dialog
  const cancelBtn = page.locator(`.image-btn--cancel`);
  await cancelBtn.click();
  await expect(dialog).not.toBeVisible();
});

test(`inserting an image via the modal creates a paragraph holding the image`, async () => {
  // Click the image button
  const imageButton = page.locator(`[data-button-id="image"]`);
  await imageButton.click();

  const dialog = page.locator(`.image-dialog`);
  await expect(dialog).toBeVisible();

  // Fill in the fields
  await page.fill(`#image-src`, `test-image.png`);
  await page.fill(`#image-alt`, `Test Image`);

  // Click Insert
  const insertBtn = page.locator(`.image-btn--insert`);
  await insertBtn.click();
  await expect(dialog).not.toBeVisible();

  // Verify the image was put in a paragraph in the editor
  const image = page.locator(`.editor p.md-paragraph img[alt="Test Image"]`);
  await expect(image).toHaveCount(1);

  // Verify the markdown content includes the image syntax
  const content = await page.evaluate(() => window.editorAPI?.getContent());
  expect(content).toContain(`![Test Image](test-image.png)`);
});

test(`clicking image button on existing image opens edit modal with pre-filled data`, async () => {
  // Set up: load content with a paragraph + image and switch to writing view.
  // The leading paragraph prevents clickInEditor from landing on the image
  // (which would trigger click-to-edit and open the modal prematurely).
  await page.evaluate((content) => {
    window.editorAPI?.setContent(content);
  }, `some text\n\n![Test Image](test-image.png)`);
  await page.waitForSelector(`.editor [data-node-id]`);
  await setWritingView(page);

  // Click on the first paragraph (safe), then arrow down to the image line.
  const firstLine = page.locator(`.editor [data-node-id]`).first();
  await clickInEditor(page, firstLine);
  await page.keyboard.press(`ArrowDown`);
  await page.waitForTimeout(100);

  // Now click the image toolbar button with cursor on the image node.
  const imageButton = page.locator(`[data-button-id="image"]`);
  await imageButton.click();

  const dialog = page.locator(`.image-dialog[open]`);

  // Check that the heading says "Edit Image"
  const heading = page.locator(`.image-dialog-header h2`);
  await expect(heading).toHaveText(`Edit Image`);

  // Check that the fields are pre-filled
  const srcInput = page.locator(`#image-src`);
  const altInput = page.locator(`#image-alt`);
  await expect(srcInput).toHaveValue(`test-image.png`);
  await expect(altInput).toHaveValue(`Test Image`);

  // Check that the button says "Update"
  const updateBtn = page.locator(`.image-btn--insert`);
  await expect(updateBtn).toHaveText(`Update`);

  // Cancel
  const cancelBtn = page.locator(`.image-btn--cancel`);
  await cancelBtn.click();
  await expect(dialog).not.toBeVisible();
});

test(`the image dialog has no Delete button when inserting an image`, async () => {
  await loadContent(page, `some text`);
  await setWritingView(page);
  await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());
  await page.locator(`[data-button-id="image"]`).click();

  await expect(page.locator(`.image-dialog-header h2`)).toHaveText(`Insert Image`);
  await expect(page.locator(`.image-btn--delete`)).not.toBeVisible();
  await page.locator(`.image-btn--cancel`).click();
});

test(`the red Delete button at the far left removes the image from the document and its file from disk`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`delete-by-button.md`);
  await openDocumentWithPicture(file);
  await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());
  await page.keyboard.press(`ArrowDown`);
  await page.waitForTimeout(100);
  await page.locator(`[data-button-id="image"]`).click();
  await expect(page.locator(`.image-dialog-header h2`)).toHaveText(`Edit Image`);

  const look = await page.evaluate(() => {
    const footer = /** @type {HTMLElement} */ (document.querySelector(`.image-dialog-footer`));
    const button = /** @type {HTMLElement} */ (document.querySelector(`.image-btn--delete`));
    return {
      background: getComputedStyle(button).backgroundColor,
      left: button.getBoundingClientRect().left,
      footerLeft:
        footer.getBoundingClientRect().left +
        Number.parseFloat(getComputedStyle(footer).paddingLeft),
    };
  });
  expect(look.background).toBe(`rgb(220, 38, 38)`);
  expect(look.left).toBeCloseTo(look.footerLeft, 0);

  await page.locator(`.image-btn--delete`).click();

  await expect.poll(editorContent).not.toContain(`picture.png`);
  await expect.poll(() => topLevelBlocks(page)).toEqual([`some text`]);
  await expect.poll(() => fs.existsSync(path.join(path.dirname(file), `picture.png`))).toBe(false);
});

test(`Delete in the dialog that clicking an image opens removes the image from the document and its file from disk`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`delete-by-click.md`);
  await openDocumentWithPicture(file);
  await clickInEditor(page, page.locator(`.editor img[alt="Picture"]`));
  await expect(page.locator(`.image-dialog-header h2`)).toHaveText(`Edit Image`);

  await page.locator(`.image-btn--delete`).click();

  await expect.poll(editorContent).not.toContain(`picture.png`);
  await expect.poll(() => topLevelBlocks(page)).toEqual([`some text`]);
  await expect.poll(() => fs.existsSync(path.join(path.dirname(file), `picture.png`))).toBe(false);
});

test(`a new Filename for an image with a relative source renames its file in the document's folder`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`rename.md`);
  const folder = path.dirname(file);
  await openDocumentWithPicture(file);
  await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());
  await page.keyboard.press(`ArrowDown`);
  await page.waitForTimeout(100);
  await page.locator(`[data-button-id="image"]`).click();
  await expect(page.locator(`.image-dialog-header h2`)).toHaveText(`Edit Image`);
  await expect(page.locator(`#image-rename`)).toHaveValue(`picture.png`);

  await page.fill(`#image-rename`, `renamed.png`);
  await page.locator(`.image-btn--insert`).click();

  await expect.poll(() => fs.existsSync(path.join(folder, `renamed.png`))).toBe(true);
  expect(fs.existsSync(path.join(folder, `picture.png`))).toBe(false);
  await expect.poll(editorContent).toContain(`![Picture](./renamed.png)`);
});
