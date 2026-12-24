/**
 * @fileoverview Integration tests for File → Copy File Path.
 *
 * Verifies that the menu item copies the active file's path to the
 * system clipboard, and that it is disabled when no file path exists.
 */

import path from 'node:path';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { closeApp, launchApp, openDocument, projectRoot } from '../../test-utils.js';

const readmePath = path.join(projectRoot, `README.md`);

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

test(`Copy File Path is disabled when no file is open`, async () => {
  const enabled = await app.menu.isEnabled([`File`, `Utilities`, `Copy File Path`]);

  expect(enabled).toBe(false);
});

test(`Copy File Path copies the active file path to the clipboard`, async () => {
  // Open a file with a real path, which makes it the active document's
  // file, and wait for the menu, which is rebuilt after the open, to
  // enable the item.  Click it via the Menu API.
  await openDocument(app, page, readmePath);
  await expect.poll(() => app.menu.isEnabled([`File`, `Utilities`, `Copy File Path`])).toBe(true);
  await app.menu.click([`File`, `Utilities`, `Copy File Path`]);

  const clipboardText = await app.clipboard.readText();

  expect(clipboardText).toBe(path.toNamespacedPath(fs.realpathSync.native(readmePath)));
});
