/**
 * @fileoverview Browser tests for the file-button group: the top row has
 * three file-operation buttons (New, Open, Save) with their labels and
 * icons in a group at its left, with the View switch at its right.
 */

import { expect, test } from '@playwright/test';
import { openServedPage } from '../integration/test-utils.js';

/** @type {import('@playwright/test').Page} */
let page;

/** @type {() => Promise<void>} */
let close;

test.beforeAll(async ({ browser }) => {
  ({ page, close } = await openServedPage(browser));
});

test.afterAll(async () => {
  await close();
});

test(`file-button group exists and contains three buttons`, async () => {
  const group = page.locator(`.toolbar-file-group`);
  await expect(group).toBeVisible();

  const buttons = group.locator(`.toolbar-button`);
  await expect(buttons).toHaveCount(3);
});

test(`file buttons have correct labels`, async () => {
  const newBtn = page.locator(`.toolbar-button[data-button-id="file-new"]`);
  const openBtn = page.locator(`.toolbar-button[data-button-id="file-open"]`);
  const saveBtn = page.locator(`.toolbar-button[data-button-id="file-save"]`);

  await expect(newBtn).toHaveAttribute(`aria-label`, `New File`);
  await expect(openBtn).toHaveAttribute(`aria-label`, `Open File`);
  await expect(saveBtn).toHaveAttribute(`aria-label`, `Save File`);
});

test(`file buttons contain SVG icons`, async () => {
  const group = page.locator(`.toolbar-file-group`);
  const svgs = group.locator(`.toolbar-button svg`);
  await expect(svgs).toHaveCount(3);
});

/**
 * Where the file buttons and the View switch are in the top row, in CSS
 * pixels, with the edges of the row's content and their own widths.
 * @returns {Promise<Record<string, number>>}
 */
function topRowLayout() {
  return page.evaluate(() => {
    /** @param {string} selector */
    const rect = (selector) =>
      /** @type {Element} */ (document.querySelector(selector)).getBoundingClientRect();
    const container = rect(`#toolbar-container`);
    const containerStyle = getComputedStyle(
      /** @type {Element} */ (document.querySelector(`#toolbar-container`)),
    );
    const fileGroup = rect(`.toolbar-file-group`);
    const viewGroup = rect(`.toolbar-view-mode-group`);
    return {
      contentLeft: container.left + Number.parseFloat(containerStyle.paddingLeft),
      contentRight: container.right - Number.parseFloat(containerStyle.paddingRight),
      fileGroupLeft: fileGroup.left,
      fileGroupRight: fileGroup.right,
      viewGroupLeft: viewGroup.left,
      viewGroupRight: viewGroup.right,
      neededWidth:
        Number.parseFloat(containerStyle.paddingLeft) +
        fileGroup.width +
        viewGroup.width +
        Number.parseFloat(containerStyle.paddingRight),
    };
  });
}

test(`the file buttons are at the left of the top row, and the View switch at its right`, async () => {
  const layout = await topRowLayout();
  expect(Math.round(layout.fileGroupLeft), JSON.stringify(layout)).toBe(
    Math.round(layout.contentLeft),
  );
  expect(Math.round(layout.viewGroupRight), JSON.stringify(layout)).toBe(
    Math.round(layout.contentRight),
  );
});
