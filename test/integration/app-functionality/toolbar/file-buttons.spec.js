/**
 * @fileoverview Integration tests for the file buttons of the app's top
 * row: the top row has three file-operation buttons (New, Open, Save) with
 * their labels and icons at its left, with the View switch at its right,
 * and the page fills the window between the top row and the tab bar.
 */

import { expect, test } from '@playwright/test';
import { closeApp, launchApp, topRowButton } from '../../test-utils.js';

/** The top row's padding at its left and its right, in CSS pixels. */
const PADDING = 16;

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { keepWindowSize: true }));
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * The file buttons, as the top row draws them.
 * @returns {Promise<import('../../test-utils.js').DrawnButton[]>}
 */
async function fileButtons() {
  const { top } = await app.bars.state();
  return top.buttons.filter((/** @type {import('../../test-utils.js').DrawnButton} */ button) =>
    button.id.startsWith(`file-`),
  );
}

test(`file-button group exists and contains three buttons`, async () => {
  expect(await fileButtons()).toHaveLength(3);
});

test(`file buttons have correct labels`, async () => {
  expect((await topRowButton(app, `file-new`)).label).toBe(`New File`);
  expect((await topRowButton(app, `file-open`)).label).toBe(`Open File`);
  expect((await topRowButton(app, `file-save`)).label).toBe(`Save File`);
});

test(`file buttons contain SVG icons`, async () => {
  for (const button of await fileButtons()) {
    expect(button.icon, button.id).toBeGreaterThan(0);
  }
});

test(`the file buttons are at the left of the top row, and the View switch at its right`, async () => {
  const { top } = await app.bars.state();
  const first = await topRowButton(app, `file-new`);
  const viewSwitch = await topRowButton(app, `view-switch`);
  expect(Math.round(first.rect.x), JSON.stringify(top)).toBe(PADDING);
  expect(Math.round(viewSwitch.rect.x + viewSwitch.rect.width), JSON.stringify(top)).toBe(
    Math.round(top.width - PADDING),
  );
});

/**
 * How far the page's size is from the room the window leaves it, in CSS
 * pixels, with that room's width: the page is to be as wide as the top
 * row, and as high as what is between the top row and the tab bar.
 * @returns {Promise<{ width: number, height: number, roomWidth: number }>}
 */
async function pageMisfit() {
  const { top, tabBarTop } = await app.bars.state();
  const size = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  return {
    width: Math.abs(size.width - top.width),
    height: Math.abs(size.height - (tabBarTop - top.height)),
    roomWidth: top.width,
  };
}

test(`the page fills the window between the top row and the tab bar, also after the window is resized`, async () => {
  const before = await pageMisfit();
  expect(Math.max(before.width, before.height), JSON.stringify(before)).toBeLessThanOrEqual(1);

  const state = await app.windowState();
  await app.setWindowBounds({ width: state.width - 100, height: state.height });
  await expect.poll(async () => (await pageMisfit()).roomWidth).toBeLessThan(before.roomWidth - 50);
  await expect
    .poll(async () => {
      const after = await pageMisfit();
      return Math.max(after.width, after.height);
    })
    .toBeLessThanOrEqual(1);
});
