/**
 * @fileoverview A tab switch with the real mouse: typing on the real
 * keyboard after a click on another tab lands in the document that tab
 * shows, and not in the one that was shown before. A tab switch only
 * hides one document's window and shows another's: nothing is laid out,
 * no document window moves or changes size and no page is resized.
 */

import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  activeTabLabel,
  clickTab,
  closeApp,
  documentPages,
  drawnTabs,
  launchApp,
  loadContent,
  newDocument,
  setWritingView,
  tabLabels,
} from '../integration/test-utils.js';
import { clickElement, lookAtTheResult, runner } from './runner.js';

test.skip(
  process.platform !== `win32` && process.platform !== `darwin`,
  `input is sent by the Windows runner on Windows and inside the app's process on macOS`,
);

/** Whether input is sent inside the app's process, as on macOS. */
const IN_PROCESS = process.platform === `darwin`;

/** @type {import('../integration/tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { visible: true }));
});

test.afterEach(lookAtTheResult);

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * The text of the shown document's editor.
 * @returns {Promise<string>}
 */
function shownText() {
  return page.evaluate(
    (shown) => document.querySelector(`${shown} .editor`)?.textContent ?? ``,
    SHOWN_DOCUMENT,
  );
}

test(`typing after a tab switch lands in the visible document`, async () => {
  test.skip(IN_PROCESS, `the Windows runner sends input on Windows only`);
  await loadContent(page, `first`);
  await setWritingView(page);
  await clickElement(app, page.locator(`${SHOWN_DOCUMENT} .editor [data-node-id]`).first());
  runner(`keys`, app.pid, `End`);
  await newDocument(app);
  await loadContent(page, `second`);
  await setWritingView(page);
  await expect.poll(shownText).toBe(`second`);

  const ratio = await page.evaluate(() => window.devicePixelRatio);
  const { tabBarTop } = await app.bars.state();
  const first = (await drawnTabs(app))[0].labelRect;
  runner(`focus`, app.pid);
  runner(
    `click`,
    app.pid,
    Math.round((first.x + first.width / 2) * ratio),
    Math.round((tabBarTop + first.y + first.height / 2) * ratio),
  );
  await expect.poll(() => activeTabLabel(app)).toBe((await tabLabels(app))[0]);
  await expect.poll(shownText).toBe(`first`);

  runner(`type`, app.pid, ` typed`);
  await expect.poll(shownText).toBe(`first typed`);
  await clickTab(app, 1);
  await expect.poll(shownText).toBe(`second`);
});

/**
 * Where each open document's window is and how large it is.
 * @returns {Promise<Record<string, { x: number, y: number, width: number, height: number }>>}
 */
async function documentWindowPlaces() {
  /** @type {{ window: string }[]} */
  const documents = await app.documentsState();
  /** @type {Record<string, { x: number, y: number, width: number, height: number }>} */
  const places = {};
  for (const { window } of documents) {
    const { x, y, width, height } = await app.windowState(window);
    places[window] = { x, y, width, height };
  }
  return places;
}

/**
 * Clicks a tab with the real mouse and waits for its document to be shown.
 * @param {number} index - The tab's place in the tab bar.
 */
async function clickTabWithTheMouse(index) {
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  const { tabBarTop } = await app.bars.state();
  const tab = (await drawnTabs(app))[index];
  const x = Math.round((tab.labelRect.x + tab.labelRect.width / 2) * ratio);
  const y = Math.round((tabBarTop + tab.labelRect.y + tab.labelRect.height / 2) * ratio);
  if (IN_PROCESS) {
    await app.input(`focus`, [], `main`);
    await app.input(`click`, [String(x), String(y)], `main`);
  } else {
    runner(`focus`, app.pid);
    runner(`click`, app.pid, x, y);
  }
  await expect.poll(async () => (await drawnTabs(app)).findIndex((t) => t.active)).toBe(index);
}

test(`switching between documents with the real mouse lays nothing out, moves or resizes no document window and resizes no page`, async () => {
  const contents = [
    `# One\n\nThe first document.`,
    `# Two\n\n## Part\n\nThe second document.`,
    `# Three\n\n- a list\n- of items`,
  ];
  while ((await tabLabels(app)).length < contents.length) await newDocument(app);
  for (const [index, content] of contents.entries()) {
    await clickTab(app, index);
    await loadContent(page, content);
  }
  await expect.poll(() => app.spareReady(), { timeout: 15_000 }).toBe(true);
  for (const documentPage of await documentPages(app)) {
    await documentPage.evaluate(() => {
      const counted = /** @type {any} */ (window);
      counted.resizes = 0;
      window.addEventListener(`resize`, () => counted.resizes++);
    });
  }
  const places = await documentWindowPlaces();
  const layouts = await app.layoutCount();

  for (const index of [0, 1, 2, 1, 0]) {
    await clickTabWithTheMouse(index);
    await expect.poll(shownText).toContain(contents[index].split(`\n`)[0].slice(2));
  }
  await lookAtTheResult();

  expect(await app.layoutCount()).toBe(layouts);
  expect(await documentWindowPlaces()).toEqual(places);
  for (const documentPage of await documentPages(app)) {
    expect(await documentPage.evaluate(() => /** @type {any} */ (window).resizes)).toBe(0);
  }
});

test(`a new document's window is where the other documents' windows are, at their size, when its tab is first shown`, async () => {
  const before = await documentWindowPlaces();
  await newDocument(app);
  const shown = app.activeWindow ?? ``;
  const places = await documentWindowPlaces();
  for (const place of Object.values(before)) {
    expect(places[shown]).toEqual(place);
  }
});
