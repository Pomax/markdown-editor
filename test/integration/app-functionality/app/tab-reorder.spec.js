/**
 * @fileoverview Integration tests for reordering tabs the way a browser
 * does: pressing a tab selects it, a dragged tab follows the pointer
 * within the tabs, a tab the dragged tab's middle moves onto slides over to
 * make room, the dragged tab is put where it was released, the View
 * menu lists the open files in the tabs' new order, and the backend's
 * documents are in that order too.
 */

import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  activeTabLabel,
  closeApp,
  drawnTabs,
  launchApp,
  openDocument,
  projectRoot,
  tabLabels,
} from '../../test-utils.js';

/**
 * The path of a fixture file.
 * @param {string} name
 */
function fixture(name) {
  return path.join(projectRoot, `test`, `fixtures`, name);
}

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

test.beforeAll(async () => {
  let page;
  ({ app, page } = await launchApp([fixture(`details.md`)]));
  await expect.poll(tabOrder).toContain(`details.md`);
  for (const name of [`lorem.md`, `nested.md`]) {
    await openDocument(app, page, fixture(name));
  }
  await expect.poll(tabOrder).toEqual([`details.md`, `lorem.md`, `nested.md`]);
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * The labels of the tabs, in the order the tab bar shows them.
 * @returns {Promise<string[]>}
 */
function tabOrder() {
  return tabLabels(app);
}

/**
 * The label of the active tab.
 * @returns {Promise<string | undefined>}
 */
function activeTab() {
  return activeTabLabel(app);
}

/**
 * The labels of the open files in the View menu, in the order it lists them.
 * @returns {Promise<string[]>}
 */
async function viewMenuFiles() {
  const menu = await app.menu.items();
  const view = menu.find((/** @type {any} */ entry) => entry.label === `View`);
  return view.submenu
    .filter((/** @type {any} */ entry) => entry.type === `checkbox`)
    .map((/** @type {any} */ entry) => entry.label);
}

/**
 * The box of the tab for a file, as it is drawn, in CSS pixels of the tab
 * bar.
 * @param {string} fileName
 */
async function tabBox(fileName) {
  const tab = (await drawnTabs(app)).find((drawn) => drawn.label === fileName);
  if (!tab) throw new Error(`the tab bar has no tab for ${fileName}`);
  return tab.rect;
}

/**
 * Expects a position, in CSS pixels, to be within a pixel and a half of
 * another, more than the pointer's position moves when it is rounded to
 * whole pixels at the start and the end of a move.
 * @param {number} actual
 * @param {number} expected
 */
function expectNear(actual, expected) {
  expect(Math.abs(actual - expected), `${actual} is not near ${expected}`).toBeLessThanOrEqual(1.5);
}

/** Where the pointer is, in CSS pixels of the tab bar. */
const pointer = { x: 0, y: 0 };

/**
 * Moves the pointer to the middle of the tab for a file and presses the
 * left button there.
 * @param {string} fileName
 */
async function pressTab(fileName) {
  const box = await tabBox(fileName);
  pointer.x = box.x + box.width / 2;
  pointer.y = box.y + box.height / 2;
  await app.bars.pointer(`tabs`, `move`, pointer);
  await app.bars.pointer(`tabs`, `down`, pointer);
}

/**
 * Moves the pointer sideways to a point of the tab bar, in ten steps.
 * @param {number} x
 */
async function movePointerTo(x) {
  const startX = pointer.x;
  for (let step = 1; step <= 10; step++) {
    pointer.x = startX + ((x - startX) * step) / 10;
    await app.bars.pointer(`tabs`, `move`, pointer);
  }
}

/**
 * Releases the left button where the pointer is.
 */
async function releaseButton() {
  await app.bars.pointer(`tabs`, `up`, pointer);
}

/**
 * Presses the left button in the middle of the tab for a file, moves the
 * pointer to the point across the tab for another file at the given
 * fraction of that tab's width, and releases the button there.
 * @param {string} fileName
 * @param {string} targetName
 * @param {number} fraction
 */
async function dragTab(fileName, targetName, fraction) {
  const to = await tabBox(targetName);
  await pressTab(fileName);
  await movePointerTo(to.x + to.width * fraction);
  await releaseButton();
}

test(`pressing a tab selects it before the button is released`, async () => {
  await pressTab(`details.md`);
  await expect.poll(activeTab).toBe(`details.md`);
  await releaseButton();
  await expect.poll(tabOrder).toEqual([`details.md`, `lorem.md`, `nested.md`]);
});

test(`a dragged tab follows the pointer, and stays within the tabs`, async () => {
  await pressTab(`lorem.md`);
  await expect.poll(activeTab).toBe(`lorem.md`);
  const lorem = await tabBox(`lorem.md`);
  const nested = await tabBox(`nested.md`);
  await movePointerTo(pointer.x + 20);
  expectNear((await tabBox(`lorem.md`)).x, lorem.x + 20);
  await movePointerTo(pointer.x + 600);
  const held = await tabBox(`lorem.md`);
  expectNear(held.x + held.width, nested.x + nested.width);
  await movePointerTo(lorem.x + lorem.width / 2);
  await releaseButton();
  await expect.poll(tabOrder).toEqual([`details.md`, `lorem.md`, `nested.md`]);
});

test(`the tab the dragged tab's middle moves onto slides over before the button is released`, async () => {
  await pressTab(`details.md`);
  await expect.poll(activeTab).toBe(`details.md`);
  const details = await tabBox(`details.md`);
  const lorem = await tabBox(`lorem.md`);
  await movePointerTo(pointer.x + lorem.x + 5 - (details.x + details.width / 2));
  await expect
    .poll(async () => Math.abs((await tabBox(`lorem.md`)).x - details.x))
    .toBeLessThanOrEqual(1.5);
  await releaseButton();
  await expect.poll(tabOrder).toEqual([`lorem.md`, `details.md`, `nested.md`]);
});

test(`a tab dragged past the middle of a tab to its right is put after that tab`, async () => {
  await dragTab(`lorem.md`, `nested.md`, 0.75);
  await expect.poll(tabOrder).toEqual([`details.md`, `nested.md`, `lorem.md`]);
});

test(`a tab dragged past the middle of a tab to its left is put before that tab, and the View menu follows`, async () => {
  await dragTab(`lorem.md`, `details.md`, 0.25);
  await expect.poll(tabOrder).toEqual([`lorem.md`, `details.md`, `nested.md`]);
  await expect.poll(viewMenuFiles).toEqual([`lorem.md`, `details.md`, `nested.md`]);
});

test(`the documents.state hook lists the open documents in tab order, with the active one marked`, async () => {
  const documents = await app.documentsState();
  expect(
    documents.map(({ filePath, active }) => ({ name: path.basename(filePath ?? ``), active })),
  ).toEqual((await drawnTabs(app)).map(({ label, active }) => ({ name: label, active })));
  expect(documents.map(({ tabId }) => tabId)).toEqual((await drawnTabs(app)).map(({ id }) => id));
});
