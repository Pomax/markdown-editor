/**
 * @fileoverview Integration tests for paste support.
 *
 * Verifies that pasting text in both source and writing views:
 * - Inserts the text at the cursor position
 * - Re-parses pasted markdown so structure is preserved
 * - Handles multi-line paste correctly
 * - Replaces a selection when one is active
 * - Handles CRLF line endings
 *
 * Pasting image data writes it to a `<uuid4>.png` file next to a document
 * on disk and puts the image in the document, and in a document that is
 * not on disk pastes a line of text instead.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  END,
  HOME,
  MOD,
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  openDocumentWith,
  setSourceView,
  setWritingView,
} from '../../test-utils.js';

/**
 * A 2 by 2 red image, as RGBA bytes.
 * @type {number[]}
 */
const RED_PIXELS = Array.from({ length: 4 }, () => [255, 0, 0, 255]).flat();

/**
 * The first eight bytes of every PNG file.
 * @type {Buffer}
 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The markdown a pasted image is given, capturing its UUID v4.
 * @type {RegExp}
 */
const PASTED_IMAGE =
  /!\[alt text here\]\(\.\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.png\)/;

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
 * Write text to the system clipboard via the app's clipboard API.
 * @param {string} text
 */
async function writeClipboard(text) {
  await app.clipboard.writeText(text);
}

/**
 * Get the raw markdown content from the editor via the public API.
 * @returns {Promise<string>}
 */
async function getMarkdown() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}
// Force every test in this file into one serial worker so that concurrent
// clipboard writes from other workers cannot race with ours.
test.describe.configure({ mode: `serial` });

test.describe(`Paste in source view`, () => {
  test(`multi-line paste with CRLF line endings normalizes to LF in source view`, async () => {
    await loadContent(page, `\n`);
    await setSourceView(page);

    const textarea = page.locator(`.editor textarea`);
    await textarea.click();

    await writeClipboard(`first\r\n\r\nsecond\r\n\r\nthird`);
    await page.keyboard.press(`${MOD}+v`);

    await expect(textarea).toHaveValue(/first/);

    const text = await textarea.inputValue();
    expect(text).toBe(`first\n\nsecond\n\nthird`);
  });
});

test.describe(`Paste in writing view`, () => {
  test(`single-line paste inserts text at cursor`, async () => {
    await loadContent(page, `hello world`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);
    await page.keyboard.press(END);

    await writeClipboard(` appended`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const md = await getMarkdown();
    expect(md).toContain(`hello world appended`);
  });

  test(`multi-line paste creates correct node structure`, async () => {
    await loadContent(page, `start`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);
    await page.keyboard.press(END);

    await writeClipboard(`\n\n## Sub Heading\n\nBody text`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(300);

    const md = await getMarkdown();
    expect(md).toContain(`start`);
    expect(md).toContain(`## Sub Heading`);
    expect(md).toContain(`Body text`);
  });

  test(`pasting markdown heading into paragraph creates a heading node`, async () => {
    await loadContent(page, `\n`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);

    await writeClipboard(`# This is a heading`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const nodeType = await page.evaluate(() => {
      const tree = /** @type {any} */ (window).__editor?.syntaxTree;
      if (!tree) return;
      return tree.children[0]?.type;
    });
    expect(nodeType).toBe(`heading1`);
  });

  test(`paste replaces active selection`, async () => {
    await loadContent(page, `select this text`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);
    await page.keyboard.press(`${MOD}+a`);

    await writeClipboard(`replacement`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const md = await getMarkdown();
    expect(md).toContain(`replacement`);
    expect(md).not.toContain(`select this text`);
  });

  test(`paste does not trigger a full render`, async () => {
    await loadContent(page, `alpha\n\nbeta\n\ngamma`);
    await setWritingView(page);

    const lines = page.locator(`.editor [data-node-id]`);
    await clickInEditor(page, lines.nth(1));
    await page.keyboard.press(END);

    // Instrument fullRender AFTER clicking so click-triggered renders
    // don't produce false positives.
    await page.evaluate(() => {
      const editor = /** @type {any} */ (window).__editor;
      editor.pasteTestFullRenderCount = 0;
      const origFullRender = editor.fullRender.bind(editor);
      editor.fullRender = (/** @type {any[]} */ ...args) => {
        editor.pasteTestFullRenderCount++;
        return origFullRender(...args);
      };
    });

    await writeClipboard(` extra`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const count = await page.evaluate(
      () => /** @type {any} */ (window).__editor.pasteTestFullRenderCount,
    );
    expect(count).toBe(0);

    const md = await getMarkdown();
    expect(md).toContain(`beta extra`);
  });

  test(`multi-line paste with CRLF line endings works correctly`, async () => {
    await loadContent(page, `\n`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);

    await writeClipboard(`first\r\n\r\nsecond\r\n\r\nthird`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(300);

    const md = await getMarkdown();
    expect(md).toContain(`first`);
    expect(md).toContain(`second`);
    expect(md).toContain(`third`);
  });
});

test.describe(`Paste image data`, () => {
  test(`pasting an image into a document not on disk pastes a line of text`, async () => {
    await loadContent(page, `\n`);
    await setWritingView(page);
    await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());

    await app.clipboard.writeImage(2, 2, RED_PIXELS);
    await page.keyboard.press(`${MOD}+v`);

    await expect
      .poll(getMarkdown)
      .toContain(`you can only paste images into documents that exist on disk`);
  });

  test(`pasting an image in the writing view writes a uuid4 PNG and opens the image dialog on it`, async ({}, testInfo) => {
    const file = testInfo.outputPath(`paste-writing.md`);
    await setWritingView(page);
    await openDocumentWith(app, page, file, `text\n`);
    await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());
    await page.keyboard.press(END);

    await app.clipboard.writeImage(2, 2, RED_PIXELS);
    await page.keyboard.press(`${MOD}+v`);

    await expect.poll(getMarkdown).toMatch(PASTED_IMAGE);
    const name = `${(await getMarkdown()).match(PASTED_IMAGE)?.[1]}.png`;
    expect(fs.readFileSync(path.join(path.dirname(file), name)).subarray(0, 8)).toEqual(
      PNG_SIGNATURE,
    );
    await expect(page.locator(`.image-dialog[open]`)).toBeVisible();
    await expect(page.locator(`#image-src`)).toHaveValue(`./${name}`);
    await page.locator(`.image-btn--cancel`).click();
  });

  test(`pasting an image in the source view writes a uuid4 PNG and selects its alt text`, async ({}, testInfo) => {
    const file = testInfo.outputPath(`paste-source.md`);
    await openDocumentWith(app, page, file, `text\n`);
    await page.evaluate(() => window.editorAPI?.setViewMode(`source`));
    const textarea = page.locator(`.editor textarea`);
    await textarea.click();

    await app.clipboard.writeImage(2, 2, RED_PIXELS);
    await page.keyboard.press(`${MOD}+v`);

    await expect(textarea).toHaveValue(PASTED_IMAGE);
    const name = `${(await textarea.inputValue()).match(PASTED_IMAGE)?.[1]}.png`;
    expect(fs.readFileSync(path.join(path.dirname(file), name)).subarray(0, 8)).toEqual(
      PNG_SIGNATURE,
    );
    const selected = await textarea.evaluate((element) => {
      const area = /** @type {HTMLTextAreaElement} */ (element);
      return area.value.slice(area.selectionStart, area.selectionEnd);
    });
    expect(selected).toBe(`alt text here`);
  });
});
