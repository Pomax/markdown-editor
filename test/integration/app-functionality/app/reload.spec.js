/**
 * @fileoverview Integration tests for Help > Reload and for the notice that
 * says to use it. Reload reloads the active document's page and loads the
 * document's file into it as it is on disk, and leaves the other open
 * documents as they are. A change made outside the app to an open
 * document's file shows the notice that says to reload: at once for the
 * document on screen, until it is dismissed or ten seconds have passed, and
 * for another document once its tab is switched to. Saving a document shows
 * no notice.
 */

import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  activeTabLabel,
  clickTab,
  closeApp,
  launchApp,
  openDocumentWith,
  tabLabels,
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
 * The shown document's markdown, or nothing while its page is loading.
 * @returns {Promise<string>}
 */
function content() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``).catch(() => ``);
}

/**
 * Marks the shown document's page, so that a reload of the page shows as
 * the marker being gone.
 */
async function setReloadMarker() {
  await page.evaluate(() => {
    /** @type {any} */ (window).__beforeReload = true;
  });
}

/**
 * Whether the shown document's page still carries the marker.
 * @returns {Promise<boolean>}
 */
function hasReloadMarker() {
  return page.evaluate(() => /** @type {any} */ (window).__beforeReload === true).catch(() => true);
}

/**
 * Has the shown document's page ask for Help > Reload, and waits for the
 * page to have been reloaded.
 */
async function reload() {
  await setReloadMarker();
  await page.evaluate(() => window.pageToBackendBridge.reload());
  await expect.poll(hasReloadMarker, { timeout: 10_000 }).toBe(false);
}

/**
 * The text of the notice that a document's file was changed outside the
 * app, with the keys of Help > Reload as the platform writes shortcuts.
 */
const CHANGED_NOTICE = `This file was changed, press ${process.platform === `darwin` ? `Shift-Command-R` : `Ctrl+Shift+R`} to reload it`;

/**
 * The notice that the shown document's file was changed outside the app.
 */
function changedNotice() {
  return page.locator(`#file-changed-notice`);
}

test(`Reload loads the active document's file as it is on disk, without its unsaved changes`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`from-disk.md`);
  await openDocumentWith(app, page, file, `# Before\n`);
  await page.evaluate(() => window.editorAPI?.setContent(`# Unsaved\n`));
  fs.writeFileSync(file, `# After\n`);

  await reload();

  await expect.poll(content, { timeout: 10_000 }).toContain(`# After`);
  expect(await content()).not.toContain(`# Unsaved`);
  await expect.poll(() => activeTabLabel(app)).toBe(`from-disk.md`);
});

test(`Reload leaves the other open documents as they are`, async ({}, testInfo) => {
  const behind = testInfo.outputPath(`kept.md`);
  const front = testInfo.outputPath(`reloaded.md`);
  await openDocumentWith(app, page, behind, `# Kept\n`);
  await page.evaluate(() => window.editorAPI?.setContent(`# Kept, with unsaved changes\n`));
  await setReloadMarker();
  await openDocumentWith(app, page, front, `# Reloaded\n`);
  const labels = await tabLabels(app);
  const documents = await app.documentsState();

  await reload();

  await expect.poll(content, { timeout: 10_000 }).toContain(`# Reloaded`);
  expect(await tabLabels(app)).toEqual(labels);
  expect(
    (await app.documentsState()).map(({ tabId, window, filePath }) => ({
      tabId,
      window,
      filePath,
    })),
  ).toEqual(documents.map(({ tabId, window, filePath }) => ({ tabId, window, filePath })));
  await clickTab(app, `kept.md`);
  expect(await hasReloadMarker()).toBe(true);
  expect(await content()).toContain(`# Kept, with unsaved changes`);
});

test(`a change outside the app to the file of the document on screen shows the notice until ten seconds have passed`, async ({}, testInfo) => {
  test.setTimeout(30_000);
  const file = testInfo.outputPath(`changed.md`);
  await openDocumentWith(app, page, file, `# Before\n`);

  fs.writeFileSync(file, `# After\n`);

  await expect(changedNotice()).toBeVisible();
  await expect(changedNotice()).toContainText(CHANGED_NOTICE);
  const shownAt = Date.now();
  await expect(changedNotice()).toBeHidden({ timeout: 12_000 });
  expect(Date.now() - shownAt).toBeGreaterThan(9_000);
});

test(`the notice hides when it is dismissed`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`dismissed.md`);
  await openDocumentWith(app, page, file, `# Before\n`);

  fs.writeFileSync(file, `# After\n`);
  await expect(changedNotice()).toBeVisible();

  await page.locator(`#file-changed-notice button`).click();
  await expect(changedNotice()).toBeHidden();
});

test(`saving the document on screen shows no notice`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`saved.md`);
  await openDocumentWith(app, page, file, `# Before\n`);
  await page.evaluate(() => window.editorAPI?.setContent(`# Edited\n`));

  await app.sendMenuAction(`file:save`);

  await expect.poll(() => fs.readFileSync(file, `utf-8`), { timeout: 5000 }).toContain(`Edited`);
  await page.waitForTimeout(1000);
  await expect(changedNotice()).toBeHidden();
});

test(`a change outside the app to the file of a document not on screen shows the notice once its tab is switched to`, async ({}, testInfo) => {
  const behind = testInfo.outputPath(`behind.md`);
  const front = testInfo.outputPath(`front.md`);
  await openDocumentWith(app, page, behind, `# Behind\n`);
  await openDocumentWith(app, page, front, `# Front\n`);

  fs.writeFileSync(behind, `# Changed\n`);
  await page.waitForTimeout(1000);
  await expect(changedNotice()).toBeHidden();

  await clickTab(app, `behind.md`);
  await expect(changedNotice()).toBeVisible();
  await expect(changedNotice()).toContainText(CHANGED_NOTICE);
});

test(`Reload takes the notice away, and a later change outside the app shows it again`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`again.md`);
  await openDocumentWith(app, page, file, `# Before\n`);
  fs.writeFileSync(file, `# After\n`);
  await expect(changedNotice()).toBeVisible();

  await reload();

  await expect.poll(content, { timeout: 10_000 }).toContain(`# After`);
  await expect(changedNotice()).toBeHidden();
  fs.writeFileSync(file, `# Later\n`);
  await expect(changedNotice()).toBeVisible();
});
