/**
 * @fileoverview The active document's window, measured against the five
 * requirements a document window has to meet, with the real mouse and
 * keyboard through the Windows runner: it covers the area between the top
 * row and the tab bar at the window's starting size and after a resize;
 * dragging the main window's edge shows no black; it is not a window of its
 * own in the system; the main window stays in front while it has the
 * keyboard focus, and the menu's shortcuts and Alt access keys work from
 * it; and hidden, it is not visible.
 */

import { expect, test } from '@playwright/test';
import { closeApp, launchApp, newDocument, tabLabels } from '../integration/test-utils.js';
import { expectNoBlackFieldWhileDragging, lookAtTheResult, menuState, runner } from './runner.js';

test.skip(process.platform !== `win32`, `the Windows runner sends input on Windows only`);

/** @type {import('../integration/tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { visible: true }));
});

/**
 * The label of the window of the document the app shows.
 * @returns {string}
 */
function shownWindow() {
  return app.activeWindow ?? ``;
}

test.afterEach(lookAtTheResult);

test.afterAll(async ({}, testInfo) => {
  if (process.env.KEEP_APP_OPEN) {
    testInfo.setTimeout(0);
    await new Promise(() => {});
  }
  await closeApp(app);
});

/**
 * How far, in physical pixels, the document window is off the area
 * between the top row and the tab bar: the largest difference of its left,
 * top, width and height from that area's.
 * @returns {Promise<number>}
 */
async function coverMisfit() {
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  const client = runner(`window`, app.pid).client;
  const { top, tabBarTop } = await app.bars.state();
  const own = await app.windowState(shownWindow());
  const topHeight = Math.round(top.height * ratio);
  const area = {
    x: client.x,
    y: client.y + topHeight,
    width: client.width,
    height: Math.round(tabBarTop * ratio) - topHeight,
  };
  const shown = {
    x: Math.round(own.x * ratio),
    y: Math.round(own.y * ratio),
    width: Math.round(own.width * ratio),
    height: Math.round(own.height * ratio),
  };
  return Math.max(
    .../** @type {(keyof typeof area)[]} */ ([`x`, `y`, `width`, `height`]).map((key) =>
      Math.abs(area[key] - shown[key]),
    ),
  );
}

/**
 * Checks that the top row and the tab bar are on screen and that nothing
 * covers them: the window under the middle of each, as the screen shows
 * it, is a bar of the app.
 */
async function expectBarsShown() {
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  const client = runner(`window`, app.pid).client;
  const { top, tabBarTop } = await app.bars.state();
  const x = Math.round(client.width / 2);
  const topRow = Math.round((top.height / 2) * ratio);
  const tabBar = Math.round((tabBarTop * ratio + client.height) / 2);
  expect(tabBarTop * ratio).toBeLessThan(client.height);
  await expect.poll(() => runner(`at`, app.pid, x, topRow)).toContain(`MarkdownEditorBar`);
  await expect.poll(() => runner(`at`, app.pid, x, tabBar)).toContain(`MarkdownEditorBar`);
}

/**
 * Brings the app to the front and clicks the middle of the document
 * window with the real mouse.
 */
async function clickInDocumentWindow() {
  const client = runner(`focus`, app.pid).client;
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  const { top, tabBarTop } = await app.bars.state();
  const y = Math.round(((top.height + tabBarTop) / 2) * ratio);
  runner(`click`, app.pid, Math.round(client.width / 2), y);
}

test(`dragging the main window's edge shows no black between the top row and the tab bar`, async () => {
  const start = await app.windowState();
  try {
    const client = runner(`focus`, app.pid).client;
    const corner = { x: client.width + 3, y: client.height + 3 };
    expectNoBlackFieldWhileDragging(app, corner, { x: corner.x - 200, y: corner.y - 150 });
    await expect.poll(() => runner(`window`, app.pid).client.width).toBeLessThan(client.width);
    const small = runner(`window`, app.pid).client;
    expectNoBlackFieldWhileDragging(app, { x: small.width + 3, y: small.height + 3 }, corner);
  } finally {
    await app.setWindowBounds({ width: start.width, height: start.height });
  }
});

test(`a document window does not appear as a separate window in the system`, () => {
  const windows = runner(`windows`, app.pid);
  expect(windows.length).toBeGreaterThanOrEqual(2);
  expect(windows.filter((/** @type {{ inTaskbar: boolean }} */ w) => w.inTaskbar)).toHaveLength(1);
  expect(windows.filter((/** @type {{ framed: boolean }} */ w) => w.framed)).toHaveLength(1);
});

test(`the main window is in front while a document window has keyboard focus`, async () => {
  await clickInDocumentWindow();
  await page.waitForTimeout(300);
  expect(runner(`window`, app.pid).foreground).toBe(true);
});

test(`a menu shortcut pressed while a document window has keyboard focus runs its menu item`, async () => {
  await clickInDocumentWindow();
  const before = (await tabLabels(app)).length;
  runner(`keys`, app.pid, `Control+N`);
  await expect.poll(async () => (await tabLabels(app)).length).toBe(before + 1);
  await app.menu.click([`File`, `Close`]);
  await expect.poll(async () => (await tabLabels(app)).length).toBe(before);
});

test(`Alt plus a menu's letter, pressed while a document window has keyboard focus, opens that menu`, async () => {
  await clickInDocumentWindow();
  runner(`keys`, app.pid, `Alt+F`);
  await expect.poll(() => menuState(app).items?.[0] ?? null).toBe(`New`);
  runner(`keys`, app.pid, `Escape`, `Escape`);
  await expect.poll(() => menuState(app).active).toBe(false);
});

test(`a visible document window covers the area between the top row and the tab bar`, async () => {
  const start = await app.windowState();
  runner(`screenshot`, app.pid, test.info().outputPath(`start.png`));
  await expectBarsShown();
  await expect.poll(coverMisfit).toBeLessThanOrEqual(1);
  await app.setWindowBounds({ width: 400, height: 300 });
  await expect.poll(async () => (await app.windowState()).width).toBeLessThan(start.width);
  runner(`screenshot`, app.pid, test.info().outputPath(`resized.png`));
  await expectBarsShown();
  await expect.poll(coverMisfit).toBeLessThanOrEqual(1);
});

test(`a hidden document window is not visible`, async () => {
  const first = shownWindow();
  await newDocument(app);
  await expect.poll(shownWindow).not.toBe(first);
  await expect.poll(async () => (await app.windowState(first)).visible).toBe(false);
  expect((await app.windowState(shownWindow())).visible).toBe(true);
});
