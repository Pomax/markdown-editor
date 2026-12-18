/**
 * @fileoverview Integration tests for the right-click context menu.
 *
 * The app pops up Copy, Cut, Paste, a separator and Inspect Element
 * on a right-click in the document that the page did not prevent, and no
 * menu at all, not even the webview's own, on a right-click anywhere in
 * its UI: the toolbar, the table of contents, the tab bar beside the
 * tabs, and the margin beside the page. The test build records the menu
 * with the pointer position instead of popping it up, so these tests
 * check what was recorded, that nothing is recorded where the page
 * prevented the event or over the UI, that Copy, Cut and Paste send the
 * same keystrokes as the Edit items, and that Inspect Element opens
 * DevTools: on the image under the pointer on Windows and macOS, and with
 * no element chosen on Linux.
 */

import process from 'node:process';
import { expect, test } from '@playwright/test';
import { FIXTURE_IMAGE, closeApp, launchApp, loadContent } from '../../test-utils.js';

/**
 * The items of the context menu, as the test hooks describe them.
 * @type {{ label?: string, enabled?: boolean, type?: string }[]}
 */
const CONTEXT_MENU_ITEMS = [
  { label: `Copy`, enabled: true },
  { label: `Cut`, enabled: true },
  { label: `Paste`, enabled: true },
  { type: `separator` },
  { label: `Inspect Element`, enabled: true },
];

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
  await loadContent(page, `# Heading\n\nSome text to right-click on.\n\n![tile](${FIXTURE_IMAGE})`);
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * @returns {Promise<number>} How many context menus have been recorded.
 */
async function recordedCount() {
  return (await app.contextMenus()).length;
}

/**
 * The middle of the paragraph, in whole CSS pixels. The editor replaces a
 * block's element when the caret moves into or out of it, as a right-click
 * does, so an element that is gone by the time it is measured is looked
 * up and measured again.
 * @returns {Promise<{ x: number, y: number }>}
 */
async function paragraphPoint() {
  const paragraph = page.locator(`.editor [data-node-id]`).nth(1);
  let box = await paragraph.boundingBox();
  while (!box) box = await paragraph.boundingBox();
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

/**
 * Right-clicks the paragraph and waits for the menu to be recorded.
 */
async function openContextMenu() {
  const count = await recordedCount();
  const { x, y } = await paragraphPoint();
  await page.mouse.click(x, y, { button: `right` });
  await expect.poll(recordedCount).toBe(count + 1);
}

/**
 * The middle of an element, in whole CSS pixels.
 * @param {string} selector
 * @returns {Promise<{ x: number, y: number }>}
 */
async function middleOf(selector) {
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} not laid out`);
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

/**
 * Right-clicks a point and reports how many menus that recorded, and
 * whether the right-click's default was prevented, which is what keeps
 * the webview's own menu from showing.
 * @param {{ x: number, y: number }} point
 * @returns {Promise<{ recorded: number, prevented: boolean }>}
 */
async function rightClickAt({ x, y }) {
  const count = await recordedCount();
  await page.evaluate(() => {
    const own = /** @type {any} */ (window);
    own.__contextMenuPrevented = undefined;
    window.addEventListener(
      `contextmenu`,
      (event) => {
        own.__contextMenuPrevented = event.defaultPrevented;
      },
      { once: true },
    );
  });
  await page.mouse.click(x, y, { button: `right` });
  await expect
    .poll(() => page.evaluate(() => /** @type {any} */ (window).__contextMenuPrevented))
    .toBeDefined();
  await page.waitForTimeout(300);
  return {
    recorded: (await recordedCount()) - count,
    prevented: await page.evaluate(() => /** @type {any} */ (window).__contextMenuPrevented),
  };
}

/**
 * Right-clicks a point of one of the app's own bars, in CSS pixels of the
 * bar, and reports how many menus that recorded.
 * @param {'top' | 'tabs'} bar
 * @param {{ x: number, y: number }} point
 * @returns {Promise<number>}
 */
async function rightClickInBar(bar, point) {
  const count = await recordedCount();
  await app.bars.pointer(bar, `menu`, point);
  await page.waitForTimeout(300);
  return (await recordedCount()) - count;
}

test(`no menu shows for a right-click on the toolbar`, async () => {
  const { top } = await app.bars.state();
  expect(await rightClickInBar(`top`, { x: top.width / 2, y: top.height / 2 })).toBe(0);
});

test(`no menu shows for a right-click on the table of contents`, async () => {
  expect(await rightClickAt(await middleOf(`.toc-sidebar`))).toEqual({
    recorded: 0,
    prevented: true,
  });
});

test(`no menu shows for a right-click on the tab bar beside the tabs`, async () => {
  const { tabBar } = await app.bars.state();
  const point = { x: tabBar.width - 10, y: tabBar.height / 2 };
  const onTab = tabBar.tabs.some(
    (/** @type {import('../../test-utils.js').DrawnTab} */ { rect }) =>
      point.x >= rect.x && point.x < rect.x + rect.width,
  );
  expect(onTab).toBe(false);
  expect(await rightClickInBar(`tabs`, point)).toBe(0);
});

test(`no menu shows for a right-click in the margin beside the page`, async () => {
  const box = await page.locator(`.editor-container`).boundingBox();
  if (!box) throw new Error(`.editor-container not laid out`);
  const point = { x: Math.round(box.x + 10), y: Math.round(box.y + box.height / 2) };
  const inDocument = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest(`.editor`) !== null,
    point,
  );
  expect(inDocument).toBe(false);
  expect(await rightClickAt(point)).toEqual({ recorded: 0, prevented: true });
});

test(`a right-click in the document still shows the document's menu`, async () => {
  expect(await rightClickAt(await paragraphPoint())).toEqual({ recorded: 1, prevented: true });
});

test(`a right-click records the context menu at the pointer`, async () => {
  const count = await recordedCount();
  const { x, y } = await paragraphPoint();
  await page.mouse.click(x, y, { button: `right` });
  await expect.poll(recordedCount).toBe(count + 1);
  const menus = await app.contextMenus();
  expect(menus.at(-1)).toEqual({ x, y, items: CONTEXT_MENU_ITEMS });
});

test(`nothing is recorded where the page prevented the event`, async () => {
  await page.evaluate(() => {
    document.addEventListener(`contextmenu`, (event) => event.preventDefault(), { once: true });
  });
  const count = await recordedCount();
  const { x, y } = await paragraphPoint();
  await page.mouse.click(x, y, { button: `right` });
  // A right-click the page did not prevent is recorded after the one it
  // did, so a single new menu means the prevented one recorded nothing.
  await page.mouse.click(x, y, { button: `right` });
  await expect.poll(recordedCount).toBe(count + 1);
  await page.waitForTimeout(300);
  expect(await recordedCount()).toBe(count + 1);
});

test(`Copy, Cut and Paste send the same keystrokes as the Edit items`, async () => {
  await app.menu.click([`Edit`, `Copy`]);
  await app.menu.click([`Edit`, `Cut`]);
  await app.menu.click([`Edit`, `Paste`]);
  const edit = (await app.sentKeystrokes()).slice(-3);

  for (const label of [`Copy`, `Cut`, `Paste`]) {
    await openContextMenu();
    expect(await app.contextMenu.click(label)).toBe(true);
  }
  const context = (await app.sentKeystrokes()).slice(-3);

  expect(context).toEqual([`Ctrl+C`, `Ctrl+X`, `Ctrl+V`]);
  expect(context).toEqual(edit);
});

test(`Inspect Element opens DevTools on the image under the pointer`, async () => {
  test.skip(process.platform === `linux`, `the app inspects a point on Windows and macOS only`);
  expect(await app.isDevtoolsOpen()).toBe(false);
  const count = await recordedCount();
  const image = await middleOf(`.editor img`);
  await page.mouse.click(image.x, image.y, { button: `right` });
  await expect.poll(recordedCount).toBe(count + 1);
  const { x, y } = (await app.contextMenus()).at(-1);
  await page.evaluate(() => {
    const own = /** @type {any} */ (window);
    window.addEventListener(
      `contextmenu`,
      (event) => {
        if (!own.__inspectNextContextMenu) return;
        own.__inspected = event.target;
        own.__inspectedAt = { x: event.clientX, y: event.clientY };
        own.__inspectedAtPoint =
          document.elementFromPoint(event.clientX, event.clientY) === event.target;
        // Takes focus from the page, as DevTools opening in the app does.
        setTimeout(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());
      },
      { capture: true },
    );
  });
  expect(await app.contextMenu.click(`Inspect Element`)).toBe(true);
  await expect.poll(() => app.inspections()).toEqual([{ x, y }]);
  await expect.poll(() => app.isDevtoolsOpen()).toBe(true);
  await page.waitForTimeout(500);
  expect(
    await page.evaluate(() => {
      const own = /** @type {any} */ (window);
      return {
        tag: own.__inspected?.tagName,
        connected: own.__inspected?.isConnected,
        atPoint: own.__inspectedAtPoint,
        at: own.__inspectedAt,
      };
    }),
  ).toEqual({ tag: `IMG`, connected: true, atPoint: true, at: { x, y } });
});

test(`Inspect Element opens DevTools where the webview cannot inspect a point`, async () => {
  test.skip(process.platform !== `linux`, `Windows and macOS inspect the element at the point`);
  expect(await app.isDevtoolsOpen()).toBe(false);
  await openContextMenu();
  expect(await app.contextMenu.click(`Inspect Element`)).toBe(true);
  await expect.poll(() => app.isDevtoolsOpen()).toBe(true);
});
