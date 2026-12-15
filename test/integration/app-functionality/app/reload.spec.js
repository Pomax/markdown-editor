/**
 * @fileoverview Integration test for the reload functionality.
 * Verifies that Help → Reload reloads the front-end and restores
 * open files from the database (same as a normal app launch), and that a
 * change made outside the app to an open file shows the notice that says
 * to reload: at once for the file in front, until it is dismissed or ten
 * seconds have passed, and for a file in a tab not in front once that tab
 * is switched to. Saving the file in front shows no notice.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeApp, flushOpenFiles, launchApp, openFile, projectRoot } from '../../test-utils.js';
import { parser } from '../../../../src/parser/dfa-parser.js';

const readmePath = path.join(projectRoot, `README.md`);
const readmeContent = fs.readFileSync(readmePath, `utf-8`);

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

test(`reload restores a saved file from disk`, async () => {
  // Persist the README as the open file in the settings DB so that
  // reload has something to restore.
  await app.settings.set(`openFiles`, [
    {
      filePath: readmePath,
      active: true,
      cursorOffset: 0,
      contentHash: 0,
      scrollTop: 0,
      cursorPath: undefined,
      tocHeadingPath: undefined,
    },
  ]);

  // Trigger reload via the IPC API
  await page.evaluate(() => window.pageToBackendBridge.reload());

  // Wait for the page to fully reload and the editor to re-initialise
  await page.waitForFunction(
    () => {
      return document.readyState === `complete` && !!window.editorAPI;
    },
    { timeout: 10000 },
  );

  // Wait for the content to be restored from disk
  const [readmeNode] = (await parser.parse(readmeContent)).children;
  const nodeMarkdown = readmeNode.toMarkdown();
  await page.waitForFunction(
    (markdown) => {
      const content = window.editorAPI?.getContent() ?? ``;
      return content.includes(markdown);
    },
    nodeMarkdown,
    { timeout: 10000 },
  );

  // Verify the content matches the on-disk file
  const contentAfter = await page.evaluate(() => window.editorAPI?.getContent() ?? ``);
  expect(contentAfter).toContain(nodeMarkdown);
});

/**
 * The text of the notice that an open file was changed outside the app,
 * with the keys of Help > Reload as the platform writes shortcuts.
 */
const CHANGED_NOTICE = `This file was changed, press ${process.platform === `darwin` ? `Shift-Command-R` : `Ctrl+Shift+R`} to reload it`;

/**
 * The notice that an open file was changed outside the app.
 */
function changedNotice() {
  return page.locator(`#file-changed-notice`);
}

/**
 * Opens a markdown file in a tab of its own, and waits until the backend
 * has the tab's file among the open files.
 * @param {string} file
 */
async function openWatchedFile(file) {
  await openFile(page, file);
  await expect(page.locator(`#tab-bar .tab-button.active .tab-label`)).toHaveText(
    path.basename(file),
  );
  await flushOpenFiles(page);
}

test(`a change outside the app to the file in front shows the notice until ten seconds have passed`, async ({}, testInfo) => {
  test.setTimeout(30_000);
  const file = testInfo.outputPath(`changed.md`);
  fs.writeFileSync(file, `# Before\n`);
  await openWatchedFile(file);

  fs.writeFileSync(file, `# After\n`);

  await expect(changedNotice()).toBeVisible();
  await expect(changedNotice()).toContainText(CHANGED_NOTICE);
  const shownAt = Date.now();
  await expect(changedNotice()).toBeHidden({ timeout: 12_000 });
  expect(Date.now() - shownAt).toBeGreaterThan(9_000);
});

test(`the notice hides when it is dismissed`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`dismissed.md`);
  fs.writeFileSync(file, `# Before\n`);
  await openWatchedFile(file);

  fs.writeFileSync(file, `# After\n`);
  await expect(changedNotice()).toBeVisible();

  await changedNotice().getByRole(`button`).click();
  await expect(changedNotice()).toBeHidden();
});

test(`saving the file in front shows no notice`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`saved.md`);
  fs.writeFileSync(file, `# Before\n`);
  await openWatchedFile(file);
  await page.evaluate(() => window.editorAPI?.setContent(`# Edited\n`));

  await app.sendMenuAction(`file:save`);

  await expect.poll(() => fs.readFileSync(file, `utf-8`), { timeout: 5000 }).toContain(`Edited`);
  await page.waitForTimeout(1000);
  await expect(changedNotice()).toBeHidden();
});

test(`a change outside the app to a file in a tab not in front shows the notice once that tab is switched to`, async ({}, testInfo) => {
  const behind = testInfo.outputPath(`behind.md`);
  const front = testInfo.outputPath(`front.md`);
  fs.writeFileSync(behind, `# Behind\n`);
  fs.writeFileSync(front, `# Front\n`);
  await openWatchedFile(behind);
  await openWatchedFile(front);

  fs.writeFileSync(behind, `# Changed\n`);
  await page.waitForTimeout(1000);
  await expect(changedNotice()).toBeHidden();

  await page.locator(`#tab-bar .tab-button`, { hasText: `behind.md` }).click();
  await expect(changedNotice()).toBeVisible();
  await expect(changedNotice()).toContainText(CHANGED_NOTICE);
});
