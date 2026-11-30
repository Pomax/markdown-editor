/**
 * @fileoverview Browser tests for the view-mode toggle in the top row: it
 * has no label and names the view it switches to, "Source View" in the
 * writing view.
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

test(`view mode toggle has no label`, async () => {
  await expect(page.locator(`.toolbar-view-mode-group`)).not.toContainText(`View:`);
});

test(`view mode toggle in writing view says Source View`, async () => {
  const toggle = page.locator(`.toolbar-view-mode-toggle`);
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveText(`Source View`);
});
