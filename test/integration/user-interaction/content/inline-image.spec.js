/**
 * @fileoverview Integration tests for inline image syntax during typing.
 *
 * Verifies that typing ![alt](src) in a paragraph produces an inline
 * image rather than a stray '!' + link, and that the node stays a
 * paragraph (not converted to a block-level image node).
 */

import { expect, test } from '@playwright/test';
import {
  FIXTURE_IMAGE,
  HOME,
  SHOWN_DOCUMENT,
  closeApp,
  launchApp,
  loadContent,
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

test(`typing ![alt](src) in writing view renders an inline image`, async () => {
  await setWritingView(page);
  await loadContent(page, `hello`);

  // Click on the paragraph to focus it
  const line = page.locator(`.editor [data-node-id]`, { hasText: `hello` });
  await line.click();

  // Move to end of line and type image syntax
  await page.keyboard.press(`End`);
  await page.keyboard.type(` ![photo](${FIXTURE_IMAGE})`);

  // The node should stay a paragraph (not become a block-level image)
  const paragraph = page.locator(`.editor [data-node-id].md-paragraph`);
  await expect(paragraph).toBeVisible();

  // An inline <img> should be rendered inside the paragraph
  const img = paragraph.locator(`img`);
  await expect(img).toBeVisible();
  await expect(img).toHaveAttribute(`alt`, `photo`);
});

test(`typing standalone ![alt](src) suppresses block-level image conversion`, async () => {
  await setWritingView(page);
  await loadContent(page, ``);

  // Click in the editor to focus
  const line = page.locator(`.editor [data-node-id]`).first();
  await line.click();

  // Type a full image syntax as the only content
  await page.keyboard.type(`![my image](${FIXTURE_IMAGE})`);

  // Should stay a paragraph, not become a block-level image node
  const paragraph = page.locator(`.editor [data-node-id].md-paragraph`);
  await expect(paragraph).toBeVisible();

  // Should contain an inline <img>
  const img = paragraph.locator(`img`);
  await expect(img).toBeVisible();
});

test(`image syntax round-trips through source view correctly`, async () => {
  await setWritingView(page);
  await loadContent(page, `before ![alt](${FIXTURE_IMAGE}) after`);

  // In writing view, the paragraph should contain an inline image
  const paragraph = page.locator(`.editor [data-node-id].md-paragraph`);
  await expect(paragraph).toBeVisible();
  const img = paragraph.locator(`img`);
  await expect(img).toBeVisible();

  // Switch to source view — should show raw markdown
  await setSourceView(page);
  await expect
    .poll(() => page.locator(`.editor textarea`).inputValue())
    .toContain(`![alt](${FIXTURE_IMAGE})`);

  // Switch back to writing view — image should still render
  await setWritingView(page);
  const imgAfter = page.locator(`.editor [data-node-id].md-paragraph img`);
  await expect(imgAfter).toBeVisible();
});

test(`removing ! in source view converts inline image to link`, async () => {
  // Type the image syntax so it stays a paragraph (block conversion suppressed)
  await setWritingView(page);
  await loadContent(page, ``);
  const line = page.locator(`.editor [data-node-id]`).first();
  await line.click();
  await page.keyboard.type(`![alt](url)`);

  // Verify it's still a paragraph with an inline image
  const paragraph = page.locator(`.editor [data-node-id].md-paragraph`);
  await expect(paragraph).toBeVisible();

  // Switch to source view
  await setSourceView(page);

  // Click on the textarea and move to beginning, then delete the '!'
  const textarea = page.locator(`.editor textarea`);
  await expect(textarea).toHaveValue(`![alt](url)\n`);
  await textarea.click();
  for (let i = 0; i < 10; i++) await page.keyboard.press(`ArrowUp`);
  await page.keyboard.press(HOME);
  await page.keyboard.press(`Delete`);

  // Now the textarea should contain [alt](url) — a link
  await expect(textarea).toHaveValue(`[alt](url)\n`);

  // Switch to writing view — should render as a link, not an image
  await setWritingView(page);
  const link = page.locator(`.editor [data-node-id].md-paragraph a`);
  await expect(link).toBeVisible();
  const noImg = page.locator(`.editor [data-node-id].md-paragraph img`);
  await expect(noImg).toHaveCount(0);
});

test(`an image in a tab opened after the first is limited to the page width`, async () => {
  await setWritingView(page);
  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  const editor = page.locator(`${SHOWN_DOCUMENT} .editor`);
  await expect(editor).toBeVisible();
  await page.evaluate(async (content) => {
    await window.editorAPI?.setContent(content);
  }, `![photo](${FIXTURE_IMAGE})`);
  const img = editor.locator(`img`);
  await expect(img).toBeVisible();
  await expect(img).toHaveCSS(`max-width`, `100%`);
});
