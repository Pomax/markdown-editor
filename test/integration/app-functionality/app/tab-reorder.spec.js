/**
 * @fileoverview Integration tests for reordering tabs the way a browser
 * does: pressing a tab selects it, a dragged tab follows the pointer
 * within the tabs, a tab the dragged tab's middle moves onto slides over to
 * make room, the dragged tab is put where it was released, and the View
 * menu lists the open files in the tabs' new order.
 */

import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp, projectRoot } from '../../test-utils.js';

/**
 * The path of a fixture file.
 * @param {string} name
 */
function fixture(name) {
  return path.join(projectRoot, `test`, `fixtures`, name);
}

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([fixture(`details.md`)]));
  await expect(page.locator(`#tab-bar .tab-button`, { hasText: `details.md` })).toBeVisible();
  for (const name of [`lorem.md`, `nested.md`]) {
    await app.sendMenuAction(`file:loaded`, {
      success: true,
      content: `# ${name}\n`,
      filePath: fixture(name),
    });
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
  return page.locator(`#tab-bar .tab-label`).allTextContents();
}

/**
 * The label of the active tab.
 * @returns {Promise<string | undefined>}
 */
function activeTab() {
  return page.evaluate(
    () =>
      document.querySelector(`#tab-bar .tab-button.active .tab-label`)?.textContent ?? undefined,
  );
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
 * The box of the tab for a file, as it is drawn.
 * @param {string} fileName
 */
async function tabBox(fileName) {
  const box = await page.locator(`#tab-bar .tab-button`, { hasText: fileName }).boundingBox();
  if (!box) throw new Error(`the tab for ${fileName} is not laid out`);
  return box;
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

/** Where the pointer is, in CSS pixels of the page. */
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
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
}

/**
 * Moves the pointer sideways to a point of the page, in ten steps.
 * @param {number} x
 */
async function movePointerTo(x) {
  const startX = pointer.x;
  for (let step = 1; step <= 10; step++) {
    pointer.x = startX + ((x - startX) * step) / 10;
    await page.mouse.move(pointer.x, pointer.y);
  }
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
  await page.mouse.up();
}

test(`pressing a tab selects it before the button is released`, async () => {
  await pressTab(`details.md`);
  await expect.poll(activeTab).toBe(`details.md`);
  await page.mouse.up();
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
  await page.mouse.up();
  await expect.poll(tabOrder).toEqual([`details.md`, `lorem.md`, `nested.md`]);
});

test(`the tab the dragged tab's middle moves onto slides over before the button is released`, async () => {
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.tabTransitions = [];
    document.getElementById(`tab-bar`)?.addEventListener(`transitionrun`, (event) => {
      const button = /** @type {HTMLElement} */ (event.target).closest(`.tab-button`);
      const label = button?.querySelector(`.tab-label`)?.textContent;
      w.tabTransitions.push(`${label} ${/** @type {TransitionEvent} */ (event).propertyName}`);
    });
  });
  await pressTab(`details.md`);
  await expect.poll(activeTab).toBe(`details.md`);
  const details = await tabBox(`details.md`);
  const lorem = await tabBox(`lorem.md`);
  await movePointerTo(pointer.x + lorem.x + 5 - (details.x + details.width / 2));
  await expect
    .poll(() => page.evaluate(() => /** @type {any} */ (window).tabTransitions))
    .toContain(`lorem.md transform`);
  await expect
    .poll(async () => Math.abs((await tabBox(`lorem.md`)).x - details.x))
    .toBeLessThanOrEqual(1.5);
  await page.mouse.up();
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
