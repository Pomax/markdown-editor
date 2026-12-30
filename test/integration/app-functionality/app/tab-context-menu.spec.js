/**
 * @fileoverview Integration tests for the tab context menu: a right-click
 * on a tab in the tab bar shows Copy File Path, which is disabled for a
 * tab that has no file. The test build records the menu with the pointer
 * position instead of popping it up. The test that it copies that tab's
 * file path to the system clipboard is in clipboard.spec.js.
 */

import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  closeApp,
  launchApp,
  newDocument,
  openDocument,
  projectRoot,
  rightClickTab,
  tabLabels,
} from '../../test-utils.js';

const readmePath = path.join(projectRoot, `README.md`);
const detailsPath = path.join(projectRoot, `test`, `fixtures`, `details.md`);

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

test.beforeAll(async () => {
  let page;
  ({ app, page } = await launchApp([readmePath]));
  await expect.poll(() => tabLabels(app)).toContain(`README.md`);
  await openDocument(app, page, detailsPath);
});

test.afterAll(async () => {
  await closeApp(app);
});

test(`a right-click on a tab shows Copy File Path at the pointer, and only that`, async () => {
  const menu = await rightClickTab(app, `README.md`);
  expect(menu.items).toEqual([{ label: `Copy File Path`, enabled: true }]);
});

test(`a tab with no file shows Copy File Path disabled, and it cannot be chosen`, async () => {
  await newDocument(app);
  await expect.poll(() => tabLabels(app)).toContain(`Untitled`);
  const menu = await rightClickTab(app, `Untitled`);
  expect(menu.items).toEqual([{ label: `Copy File Path`, enabled: false }]);
  expect(await app.contextMenu.click(`Copy File Path`)).toBe(false);
});
