/**
 * @fileoverview What the open documents share: a setting saved in one
 * document's preferences dialog, the page width and the table of contents
 * width dragged in one document, and the search bar's state all carry over
 * to the other open documents; the main window's title is the active
 * document's, its minimum size follows the active document's button bar,
 * and Reload restores the session.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  MOD,
  SHOWN_DOCUMENT,
  activeTabLabel,
  clickTab,
  closeApp,
  launchApp,
  loadContent,
  newDocument,
  openDocument,
  projectRoot,
  setSourceView,
  setWritingView,
  tabLabels,
} from '../../test-utils.js';

const DOCUMENT = `# Title\n\n## First\n\n### Inner\n\nA paragraph about cake.`;
const readmePath = path.join(projectRoot, `README.md`);
const loremPath = path.join(projectRoot, `test`, `fixtures`, `lorem.md`);

/**
 * Launches the app with two untitled documents holding DOCUMENT, in
 * writing view, with the second one active.
 * @returns {Promise<{ app: import('../../tauri-app.js').TauriApp, page: import('@playwright/test').Page }>}
 */
async function launchWithTwoDocuments() {
  const { app, page } = await launchApp();
  await loadContent(page, DOCUMENT);
  await setWritingView(page);
  await newDocument(app);
  await loadContent(page, DOCUMENT);
  await setWritingView(page);
  return { app, page };
}

/**
 * Drags the visible handle a selector finds by a distance, with DOM mouse
 * events.
 * @param {import('@playwright/test').Page} page
 * @param {string} handle
 * @param {number} dx
 */
async function drag(page, handle, dx) {
  await page.evaluate(
    ([selector, offset]) => {
      const distance = Number(offset);
      const element = [...document.querySelectorAll(/** @type {string} */ (selector))].find(
        (candidate) => candidate.getClientRects().length > 0,
      );
      if (!element) throw new Error(`no visible ${selector}`);
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      /** @param {EventTarget} target @param {string} type @param {number} at */
      const fire = (target, type, at) =>
        target.dispatchEvent(new MouseEvent(type, { clientX: at, clientY: y, bubbles: true }));
      fire(element, `mousedown`, x);
      for (let step = 1; step <= 5; step++) {
        fire(document, `mousemove`, x + (distance * step) / 5);
      }
      fire(document, `mouseup`, x + distance);
    },
    [handle, dx],
  );
}

/**
 * The widths of the shown document's page and table of contents.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ page: number, toc: number }>}
 */
function shownWidths(page) {
  return page.evaluate((shown) => {
    const editor = document.querySelector(`${shown} .editor`);
    const toc = document.querySelector(`${shown} .toc-sidebar`);
    return {
      page: Math.round(editor?.getBoundingClientRect().width ?? 0),
      toc: Math.round(toc?.getBoundingClientRect().width ?? 0),
    };
  }, SHOWN_DOCUMENT);
}

test(`a setting saved in one document's preferences dialog applies in the other open documents`, async () => {
  const { app, page } = await launchWithTwoDocuments();
  try {
    /** @returns {Promise<boolean>} */
    const headingNumberShows = () =>
      page
        .locator(`${SHOWN_DOCUMENT} .editor h3`, { hasText: `Inner` })
        .first()
        .evaluate((element) =>
          getComputedStyle(element, `::before`).content.includes(`counter(h3)`),
        );
    await expect.poll(headingNumberShows).toBe(true);
    await app.sendMenuAction(`edit:preferences`);
    await page.locator(`#section-numbering`).setChecked(false);
    await page.locator(`.preferences-btn--save`).click();
    await expect.poll(headingNumberShows).toBe(false);
    await clickTab(app, 0);
    await expect.poll(headingNumberShows).toBe(false);
  } finally {
    await closeApp(app);
  }
});

test(`the page width and the table of contents width dragged in one document are the widths in the other open documents`, async () => {
  const { app, page } = await launchWithTwoDocuments();
  try {
    const before = await shownWidths(page);
    await drag(page, `.editor-resize-handle--right`, -60);
    await drag(page, `.toc-resize-handle`, 40);
    await expect.poll(() => shownWidths(page)).not.toEqual(before);
    const dragged = await shownWidths(page);
    expect(dragged.page).not.toBe(before.page);
    expect(dragged.toc).not.toBe(before.toc);
    await clickTab(app, 0);
    await expect.poll(() => shownWidths(page)).toEqual(dragged);
  } finally {
    await closeApp(app);
  }
});

test(`the search bar is open, with the same search text, in the document you switch to`, async () => {
  const { app, page } = await launchWithTwoDocuments();
  try {
    await page.locator(`${SHOWN_DOCUMENT} .editor h1`).first().click();
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.locator(`.search-bar`)).toBeVisible();
    await page.locator(`.search-input`).fill(`cake`);
    await clickTab(app, 0);
    await expect.poll(() => activeTabLabel(app)).toBe((await tabLabels(app))[0]);
    await expect(page.locator(`.search-bar`)).toBeVisible();
    await expect(page.locator(`.search-input`)).toHaveValue(`cake`);
  } finally {
    await closeApp(app);
  }
});

test(`the main window's title is the active document's title`, async () => {
  const { app, page } = await launchApp();
  try {
    /** @returns {Promise<string>} */
    const windowTitle = async () => (await app.windowState()).title;
    await openDocument(app, page, readmePath);
    await expect.poll(windowTitle).toBe(`README.md - Markdown Editor`);
    await openDocument(app, page, loremPath);
    await expect.poll(windowTitle).toBe(`lorem.md - Markdown Editor`);
    await clickTab(app, `README.md`);
    await expect.poll(windowTitle).toBe(`README.md - Markdown Editor`);
    await clickTab(app, `lorem.md`);
    await expect.poll(windowTitle).toBe(`lorem.md - Markdown Editor`);
  } finally {
    await closeApp(app);
  }
});

test(`the main window's minimum size follows the active document's button bar`, async () => {
  const { app, page } = await launchWithTwoDocuments();
  try {
    /**
     * Whether the shown document's button bar is inside its document area,
     * or the bar's and the area's boxes when it is not.
     * @returns {Promise<true | string>}
     */
    const buttonBarFits = () =>
      page.evaluate((shown) => {
        const area = document.querySelector(`${shown} .document-area`)?.getBoundingClientRect();
        const bar = document.querySelector(`${shown} .toolbar`)?.getBoundingClientRect();
        if (!area || !bar) return `no document area or button bar`;
        const inside =
          bar.left >= area.left &&
          bar.right <= area.right &&
          bar.top >= area.top &&
          bar.bottom <= area.bottom;
        return inside || JSON.stringify({ area, bar });
      }, SHOWN_DOCUMENT);
    await setSourceView(page);
    await app.setWindowBounds({ width: 400, height: 300 });
    await expect.poll(buttonBarFits).toBe(true);
    await clickTab(app, 0);
    await app.setWindowBounds({ width: 400, height: 300 });
    await expect.poll(buttonBarFits).toBe(true);
  } finally {
    await closeApp(app);
  }
});

test(`Reload restores the session`, async () => {
  const { app, page } = await launchApp();
  try {
    await openDocument(app, page, readmePath);
    await openDocument(app, page, loremPath);
    await clickTab(app, `README.md`);
    const labels = await tabLabels(app);
    await page.evaluate(() => window.pageToBackendBridge.reload());
    await expect.poll(() => tabLabels(app)).toEqual(labels);
    await expect.poll(() => activeTabLabel(app)).toBe(`README.md`);
    const readme = fs
      .readFileSync(readmePath, `utf-8`)
      .split(`\n`)[0]
      .replace(/^#+\s*/, ``);
    await expect
      .poll(() =>
        page
          .evaluate(
            (shown) => document.querySelector(`${shown} .editor`)?.textContent ?? ``,
            SHOWN_DOCUMENT,
          )
          .catch(() => ``),
      )
      .toContain(readme);
  } finally {
    await closeApp(app);
  }
});
