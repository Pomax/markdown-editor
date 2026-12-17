/**
 * @fileoverview Integration tests for the tab context menu: a right-click
 * on a tab in the tab bar shows Copy File Path, which copies that tab's
 * file path to the system clipboard, active tab or not, and which is
 * disabled for a tab that has no file. The test build records the menu
 * with the pointer position instead of popping it up.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  activeTabLabel,
  closeApp,
  drawnTabs,
  launchApp,
  projectRoot,
  tabLabels,
} from '../../test-utils.js';

const readmePath = path.join(projectRoot, `README.md`);
const detailsPath = path.join(projectRoot, `test`, `fixtures`, `details.md`);

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

test.beforeAll(async () => {
  ({ app } = await launchApp([readmePath]));
  await expect.poll(() => tabLabels(app)).toContain(`README.md`);
  await app.sendMenuAction(`file:loaded`, {
    success: true,
    content: `# Details\n`,
    filePath: detailsPath,
  });
  await expect.poll(() => tabLabels(app)).toContain(`details.md`);
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * Right-clicks a tab and waits for its menu to be recorded.
 * @param {string} label
 * @returns {Promise<{ x: number, y: number, items: any[] }>} The recorded menu.
 */
async function rightClickTab(label) {
  const count = (await app.contextMenus()).length;
  const tab = (await drawnTabs(app)).find((drawn) => drawn.label === label);
  if (!tab) throw new Error(`the tab bar has no tab ${label}`);
  const x = Math.round(tab.rect.x + tab.rect.width / 2);
  const y = Math.round(tab.rect.y + tab.rect.height / 2);
  await app.bars.pointer(`tabs`, `menu`, { x, y });
  await expect.poll(async () => (await app.contextMenus()).length).toBe(count + 1);
  const menu = (await app.contextMenus()).at(-1);
  expect({ x: menu.x, y: menu.y }).toEqual({ x, y });
  return menu;
}

test(`a right-click on a tab shows Copy File Path at the pointer, and only that`, async () => {
  const menu = await rightClickTab(`README.md`);
  expect(menu.items).toEqual([{ label: `Copy File Path`, enabled: true }]);
});

test(`Copy File Path copies the path of the tab that was right-clicked`, async () => {
  await expect.poll(() => activeTabLabel(app)).toBe(`details.md`);
  await rightClickTab(`README.md`);
  expect(await app.contextMenu.click(`Copy File Path`)).toBe(true);
  await expect
    .poll(() => app.clipboard.readText())
    .toBe(path.toNamespacedPath(fs.realpathSync.native(readmePath)));

  await rightClickTab(`details.md`);
  expect(await app.contextMenu.click(`Copy File Path`)).toBe(true);
  await expect.poll(() => app.clipboard.readText()).toBe(detailsPath);
});

test(`a tab with no file shows Copy File Path disabled, and it cannot be chosen`, async () => {
  await app.sendMenuAction(`file:new`);
  await expect.poll(() => tabLabels(app)).toContain(`Untitled`);
  const menu = await rightClickTab(`Untitled`);
  expect(menu.items).toEqual([{ label: `Copy File Path`, enabled: false }]);
  expect(await app.contextMenu.click(`Copy File Path`)).toBe(false);
});
