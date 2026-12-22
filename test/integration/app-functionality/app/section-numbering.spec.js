/**
 * @fileoverview Section numbering: the "Show section numbering" options
 * of the Preferences dialog's Content and Table of Contents sections,
 * ticked by default, which show the section numbers of the headings in
 * writing view and of the table of contents, and the View menu items that
 * show or hide those numbers without changing the settings. What the View
 * menu chose wins over the settings until the next start, also for a
 * document opened after it chose.
 */

import { rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  closeApp,
  launchApp,
  loadContent,
  newDocument,
  projectRoot,
  SHOWN_DOCUMENT,
  setWritingView,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

const DOCUMENT = `# Title\n\n## First\n\n### Inner\n\n## Second\n\n### Other\n\n#### Deep`;

test.beforeAll(async () => {
  rmSync(path.join(projectRoot, `test-results`, `settings`, path.basename(test.info().file)), {
    recursive: true,
    force: true,
  });
  ({ app, page } = await launchApp());
  await loadContent(page, DOCUMENT);
  await setWritingView(page);
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * The labels of the View menu's two numbering items.
 * @returns {Promise<string[]>}
 */
async function numberingItems() {
  /** @type {{ label?: string, submenu?: { label?: string }[] }[]} */
  const items = await app.menu.items();
  const view = items.find((entry) => entry.label === `View`)?.submenu ?? [];
  return view.slice(3, 5).map((entry) => entry.label ?? ``);
}

/**
 * The section number each ToC link carries, or an empty string for none.
 * @returns {Promise<string[]>}
 */
function tocNumbers() {
  return page
    .locator(`.toc-sidebar .toc-link`)
    .evaluateAll((links) =>
      links.map((link) => /** @type {HTMLElement} */ (link).dataset.number ?? ``),
    );
}

/**
 * The `::before` content of the first element a locator finds.
 * @param {import('@playwright/test').Locator} locator
 * @returns {Promise<string>}
 */
function beforeContent(locator) {
  return locator.first().evaluate((element) => getComputedStyle(element, `::before`).content);
}

/**
 * Whether the ToC link of the second level heading "First" shows its number.
 * @returns {Promise<boolean>}
 */
async function tocNumberShows() {
  const content = await beforeContent(page.locator(`.toc-sidebar .toc-link`, { hasText: `First` }));
  return content !== `none` && content !== `normal`;
}

/**
 * Whether the third level heading "Inner" shows its number.
 * @returns {Promise<boolean>}
 */
async function headingNumberShows() {
  const content = await beforeContent(page.locator(`.editor h3`, { hasText: `Inner` }));
  return content.includes(`counter(h3)`);
}

/**
 * The stored value of a setting.
 * @param {string} key
 * @returns {Promise<unknown>}
 */
function storedSetting(key) {
  return page.evaluate(
    async (name) => (await window.pageToBackendBridge.getSetting(name))?.value,
    key,
  );
}

/**
 * Opens Preferences, sets both "Show section numbering" boxes and saves.
 * @param {boolean} ticked
 */
async function saveNumberingPreferences(ticked) {
  await app.sendMenuAction(`edit:preferences`);
  await page.locator(`#section-numbering`).setChecked(ticked);
  await page.locator(`#toc-numbering`).setChecked(ticked);
  await page.locator(`.preferences-btn--save`).click();
}

test(`the Content and Table of Contents sections each have Show section numbering, ticked`, async () => {
  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#pref-content label:has(#section-numbering)`)).toHaveText(
    `Show section numbering`,
  );
  await expect(page.locator(`#pref-toc label:has(#toc-numbering)`)).toHaveText(
    `Show section numbering`,
  );
  await expect(page.locator(`#section-numbering`)).toBeChecked();
  await expect(page.locator(`#toc-numbering`)).toBeChecked();
  await page.locator(`.preferences-btn--cancel`).click();
});

test(`by default the headings and the ToC show their section numbers, the ToC's followed by ") "`, async () => {
  await expect.poll(tocNumbers).toEqual([``, `1`, `1.1`, `2`, `2.1`, `2.1.1`]);
  expect(await tocNumberShows()).toBe(true);
  expect(
    await beforeContent(page.locator(`.toc-sidebar .toc-link`, { hasText: `First` })),
  ).toContain(`) `);
  expect(await beforeContent(page.locator(`.editor h3`, { hasText: `Inner` }))).toContain(
    `counter(h2)`,
  );
  expect(await headingNumberShows()).toBe(true);
  await expect.poll(numberingItems).toEqual([`Hide ToC numbering`, `Hide section numbering`]);
});

test(`unticked and saved, the numbers are hidden, and ticked and saved they show again`, async () => {
  await saveNumberingPreferences(false);
  await expect.poll(headingNumberShows).toBe(false);
  await expect.poll(tocNumberShows).toBe(false);
  await expect.poll(numberingItems).toEqual([`Show ToC numbering`, `Show section numbering`]);
  expect(await storedSetting(`sectionNumbering`)).toBe(false);
  expect(await storedSetting(`tocNumbering`)).toBe(false);

  await saveNumberingPreferences(true);
  await expect.poll(headingNumberShows).toBe(true);
  await expect.poll(tocNumberShows).toBe(true);
  await expect.poll(numberingItems).toEqual([`Hide ToC numbering`, `Hide section numbering`]);
});

test(`the View menu hides the numbers without changing the settings`, async () => {
  await app.menu.click([`View`, `Hide section numbering`]);
  await expect.poll(headingNumberShows).toBe(false);
  expect(await tocNumberShows()).toBe(true);
  await expect.poll(numberingItems).toEqual([`Hide ToC numbering`, `Show section numbering`]);

  await app.menu.click([`View`, `Hide ToC numbering`]);
  await expect.poll(tocNumberShows).toBe(false);
  await expect.poll(numberingItems).toEqual([`Show ToC numbering`, `Show section numbering`]);

  expect(await storedSetting(`sectionNumbering`)).toBe(true);
  expect(await storedSetting(`tocNumbering`)).toBe(true);
  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#section-numbering`)).toBeChecked();
  await expect(page.locator(`#toc-numbering`)).toBeChecked();
  await page.locator(`.preferences-btn--cancel`).click();
});

test(`saving Preferences stores the settings and keeps what the View menu chose`, async () => {
  await saveNumberingPreferences(true);
  await expect.poll(() => storedSetting(`sectionNumbering`)).toBe(true);
  expect(await headingNumberShows()).toBe(false);
  expect(await tocNumberShows()).toBe(false);
  expect(await numberingItems()).toEqual([`Show ToC numbering`, `Show section numbering`]);
});

test(`the View menu shows the numbers again`, async () => {
  await app.menu.click([`View`, `Show section numbering`]);
  await app.menu.click([`View`, `Show ToC numbering`]);
  await expect.poll(headingNumberShows).toBe(true);
  await expect.poll(tocNumberShows).toBe(true);
  await expect.poll(numberingItems).toEqual([`Hide ToC numbering`, `Hide section numbering`]);
});

test(`what the View menu chose is not kept for the next start`, async () => {
  test.setTimeout(30_000);
  await app.menu.click([`View`, `Hide section numbering`]);
  await expect.poll(headingNumberShows).toBe(false);
  await closeApp(app);
  ({ app, page } = await launchApp());
  await loadContent(page, DOCUMENT);
  await setWritingView(page);
  await expect.poll(headingNumberShows).toBe(true);
  await expect.poll(numberingItems).toEqual([`Hide ToC numbering`, `Hide section numbering`]);
});

test(`a document opened after Hide ToC numbering was picked in the View menu has no numbers in its table of contents`, async () => {
  await app.menu.click([`View`, `Hide ToC numbering`]);
  await expect.poll(numberingItems).toEqual([`Show ToC numbering`, `Hide section numbering`]);
  await newDocument(app);
  await loadContent(page, DOCUMENT);
  const link = page.locator(`${SHOWN_DOCUMENT} .toc-sidebar .toc-link`, { hasText: `First` });
  await expect(link).toHaveCount(1);
  expect(await link.evaluate((element) => element.dataset.number)).toBe(`1`);
  expect(await beforeContent(link)).toBe(`none`);
});
