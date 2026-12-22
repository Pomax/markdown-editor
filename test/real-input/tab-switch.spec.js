/**
 * @fileoverview A tab switch with the real mouse: typing on the real
 * keyboard after a click on another tab lands in the document that tab
 * shows, and not in the one that was shown before.
 */

import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  activeTabLabel,
  clickTab,
  closeApp,
  drawnTabs,
  launchApp,
  loadContent,
  newDocument,
  setWritingView,
  tabLabels,
} from '../integration/test-utils.js';
import { clickElement, runner } from './runner.js';

test.skip(process.platform !== `win32`, `the Windows runner sends input on Windows only`);

/** @type {import('../integration/tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { visible: true }));
});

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
