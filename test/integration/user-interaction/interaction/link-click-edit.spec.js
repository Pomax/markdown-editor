/**
 * @fileoverview Integration tests for link interactions in writing mode.
 *
 * Verifies that:
 * - A link in writing mode shows the pointer
 * - A link in writing mode has its URL as its title
 * - Clicking a link in writing mode does NOT navigate away
 * - Clicking a link opens the link edit modal pre-filled
 * - Editing the link via the modal updates the parse tree
 * - Cancelling the modal preserves the original link
 * - Ctrl-clicking, or Cmd-clicking on macOS, a link to a .md or .markdown
 *   file opens that file in a new tab and shows it, or shows the tab it is
 *   open in, and Ctrl-clicking a mailto link or a link to a text file does
 *   nothing
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  activeTabLabel,
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  setWritingView,
  tabLabels,
  waitForShownDocument,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

const LINK_MD = `Visit [Example](https://example.com) for more.`;

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
});

test.afterAll(async () => {
  await closeApp(app);
});

test.describe(`Link click-to-edit`, () => {
  test.beforeEach(async () => {
    await loadContent(page, LINK_MD);
  });

  test(`clicking a link in writing mode opens the edit modal`, async () => {
    // Click the paragraph to focus it (renders as WYSIWYG with <a>)
    const paragraph = page.locator(`[data-node-id].md-paragraph`);
    await clickInEditor(page, paragraph);

    // Now click the rendered <a> element
    const link = page.locator(`[data-node-id].md-paragraph a`);
    await clickInEditor(page, link);

    // The link modal should appear
    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    // Heading should say "Edit Link"
    const heading = page.locator(`.link-dialog-header h2`);
    await expect(heading).toHaveText(`Edit Link`);

    // Fields should be pre-filled
    const textInput = page.locator(`#link-text`);
    const urlInput = page.locator(`#link-url`);
    await expect(textInput).toHaveValue(`Example`);
    await expect(urlInput).toHaveValue(`https://example.com`);

    // Button should say "Update"
    const updateBtn = page.locator(`.link-btn--insert`);
    await expect(updateBtn).toHaveText(`Update`);

    // Cancel the dialog
    const cancelBtn = page.locator(`.link-btn--cancel`);
    await cancelBtn.click();
    await expect(dialog).not.toBeVisible();
  });

  test(`editing a link via the modal updates the parse tree`, async () => {
    // Click paragraph then the link
    const paragraph = page.locator(`[data-node-id].md-paragraph`);
    await clickInEditor(page, paragraph);

    const link = page.locator(`[data-node-id].md-paragraph a`);
    await clickInEditor(page, link);

    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    // Clear and update the fields
    await page.fill(`#link-text`, `Google`);
    await page.fill(`#link-url`, `https://google.com`);

    // Submit
    const updateBtn = page.locator(`.link-btn--insert`);
    await updateBtn.click();
    await expect(dialog).not.toBeVisible();

    // Verify the parse tree was updated
    const markdown = await page.evaluate(() => window.editorAPI?.getContent() ?? ``);
    expect(markdown).toContain(`[Google](https://google.com)`);
    expect(markdown).not.toContain(`[Example](https://example.com)`);
  });

  test(`cancelling the modal does not change the link`, async () => {
    // Click paragraph then the link
    const paragraph = page.locator(`[data-node-id].md-paragraph`);
    await clickInEditor(page, paragraph);

    const link = page.locator(`[data-node-id].md-paragraph a`);
    await clickInEditor(page, link);

    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    // Change fields but cancel
    await page.fill(`#link-text`, `Changed`);
    await page.fill(`#link-url`, `https://changed.com`);
    const cancelBtn = page.locator(`.link-btn--cancel`);
    await cancelBtn.click();

    // Original content should be unchanged
    const markdown = await page.evaluate(() => window.editorAPI?.getContent() ?? ``);
    expect(markdown).toContain(`[Example](https://example.com)`);
  });

  test(`clicking a link does not navigate away`, async () => {
    // Click paragraph then the link
    const paragraph = page.locator(`[data-node-id].md-paragraph`);
    await clickInEditor(page, paragraph);

    const link = page.locator(`[data-node-id].md-paragraph a`);
    await clickInEditor(page, link);

    // We should still be on the same page (modal opens, not navigated away)
    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    // The editor content should still be present
    const editorVisible = await page.locator(`.editor`).isVisible();
    expect(editorVisible).toBe(true);

    // Cancel
    const cancelBtn = page.locator(`.link-btn--cancel`);
    await cancelBtn.click();
  });
});

test.describe(`Link with nested formatting`, () => {
  const BOLD_LINK_MD = `Click [**bold link**](https://bold.com) here.`;

  test.beforeEach(async () => {
    await loadContent(page, BOLD_LINK_MD);
  });

  test(`clicking bold text inside a link does not open the link modal`, async () => {
    const paragraph = page.locator(`[data-node-id].md-paragraph`);
    await clickInEditor(page, paragraph);

    // Click the <strong> inside the <a> — this is what a real user hits.
    const bold = page.locator(`[data-node-id].md-paragraph a strong`);
    await clickInEditor(page, bold);

    // The link modal should NOT appear — the user clicked the bold text,
    // not the link itself.
    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).not.toBeVisible();
  });

  test(`clicking the link element itself still opens the modal`, async () => {
    // Load content with a non-bold link so we can click the <a> directly.
    await loadContent(page, `Click [plain link](https://bold.com) here.`);

    const paragraph = page.locator(`[data-node-id].md-paragraph`);
    await clickInEditor(page, paragraph);

    const link = page.locator(`[data-node-id].md-paragraph a`);
    await clickInEditor(page, link);

    const dialog = page.locator(`.link-dialog`);
    await expect(dialog).toBeVisible();

    const textInput = page.locator(`#link-text`);
    await expect(textInput).toHaveValue(`plain link`);

    const urlInput = page.locator(`#link-url`);
    await expect(urlInput).toHaveValue(`https://bold.com`);

    const cancelBtn = page.locator(`.link-btn--cancel`);
    await cancelBtn.click();
  });
});

/**
 * The elements a selector finds in the document that is shown.
 * @param {string} selector
 * @returns {import('@playwright/test').Locator}
 */
function shown(selector) {
  return page.locator(`${SHOWN_DOCUMENT} .editor ${selector}`);
}

/**
 * Clicks an element with Ctrl held, or Cmd on macOS.
 * @param {import('@playwright/test').Locator} element
 */
async function modifierClick(element) {
  await element.evaluate((target, mac) => {
    target.dispatchEvent(
      new MouseEvent(`click`, { bubbles: true, cancelable: true, ctrlKey: !mac, metaKey: mac }),
    );
  }, process.platform === `darwin`);
}

/**
 * @returns {Promise<string | undefined>} The label of the active tab.
 */
function activeTab() {
  return activeTabLabel(app);
}

/**
 * @returns {Promise<number>} How many tabs there are.
 */
async function tabCount() {
  return (await tabLabels(app)).length;
}

/**
 * Loads a file through File > Load, and waits for its tab to be the active one.
 * @param {string} filePath
 */
async function load(filePath) {
  await app.setFileDialogResult(filePath);
  await app.menu.click([`File`, `Load...`]);
  await expect.poll(activeTab).toBe(path.basename(filePath));
  await waitForShownDocument(app);
  await setWritingView(page);
}

test(`a link in writing mode shows the pointer`, async () => {
  await loadContent(page, LINK_MD);
  await setWritingView(page);
  await expect(shown(`[data-node-id].md-paragraph a`)).toHaveCSS(`cursor`, `pointer`);
});

test(`a link in writing mode has its URL as its title`, async () => {
  await loadContent(page, LINK_MD);
  await setWritingView(page);
  await expect(shown(`[data-node-id].md-paragraph a`)).toHaveAttribute(
    `title`,
    `https://example.com`,
  );
});

test.describe(`Ctrl-click, or Cmd-click on macOS, on a link`, () => {
  for (const extension of [`md`, `markdown`]) {
    test(`to a .${extension} file opens that file in a new tab and shows it`, async ({}, testInfo) => {
      fs.writeFileSync(testInfo.outputPath(`linked.${extension}`), `# Linked\n`);
      const linking = testInfo.outputPath(`linking-${extension}.md`);
      fs.writeFileSync(linking, `See [the linked file](linked.${extension}).\n`);
      await load(linking);
      const before = await tabCount();

      await modifierClick(shown(`[data-node-id].md-paragraph a`));

      await expect.poll(activeTab).toBe(`linked.${extension}`);
      await expect.poll(tabCount).toBe(before + 1);
      await waitForShownDocument(app);
      await expect
        .poll(() => page.evaluate(() => window.editorAPI?.getContent()))
        .toBe(`# Linked\n`);
      await expect(page.locator(`.link-dialog`)).not.toBeVisible();
    });
  }

  test(`to a markdown file in the folder above opens that file in a new tab and shows it`, async ({}, testInfo) => {
    fs.writeFileSync(testInfo.outputPath(`above.md`), `# Above\n`);
    fs.mkdirSync(testInfo.outputPath(`below`), { recursive: true });
    const linking = testInfo.outputPath(`below`, `below.md`);
    fs.writeFileSync(linking, `See [the file above](../above.md).\n`);
    await load(linking);
    const before = await tabCount();

    await modifierClick(shown(`[data-node-id].md-paragraph a`));

    await expect.poll(activeTab).toBe(`above.md`);
    await expect.poll(tabCount).toBe(before + 1);
    await waitForShownDocument(app);
    await expect.poll(() => page.evaluate(() => window.editorAPI?.getContent())).toBe(`# Above\n`);
  });

  for (const href of [`open.md`, `./open.md`, `../here/open.md`]) {
    test(`to a file that is open, linked as ${href}, shows its tab and opens no other`, async ({}, testInfo) => {
      fs.mkdirSync(testInfo.outputPath(`here`), { recursive: true });
      const open = testInfo.outputPath(`here`, `open.md`);
      const opening = testInfo.outputPath(`here`, `opening.md`);
      fs.writeFileSync(open, `# Open\n`);
      fs.writeFileSync(opening, `See [the open file](${href}).\n`);
      await load(open);
      await load(opening);
      const before = await tabCount();

      await modifierClick(shown(`[data-node-id].md-paragraph a`));

      await expect.poll(activeTab).toBe(`open.md`);
      expect(await tabCount()).toBe(before);
    });
  }

  for (const [name, href, file] of [
    [`a mailto link`, `mailto:someone@example.com`, `mail.md`],
    [`a link to a text file`, `notes.txt`, `text.md`],
  ]) {
    test(`on ${name} does nothing`, async ({}, testInfo) => {
      fs.writeFileSync(testInfo.outputPath(`notes.txt`), `notes\n`);
      const linking = testInfo.outputPath(file);
      fs.writeFileSync(linking, `See [this](${href}).\n`);
      await load(linking);
      const before = await tabCount();

      await modifierClick(shown(`[data-node-id].md-paragraph a`));
      await page.waitForTimeout(300);

      await expect(page.locator(`.link-dialog`)).not.toBeVisible();
      expect(await tabCount()).toBe(before);
      await expect.poll(activeTab).toBe(file);
    });
  }
});
