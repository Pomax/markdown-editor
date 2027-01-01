/**
 * @fileoverview File > New shows the new document, and a click on a tab
 * shows that tab's document, each within ten seconds, five times over.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  clickInBar,
  clickTab,
  closeApp,
  drawnTabs,
  isShownDocument,
  launchApp,
  loadContent,
  projectRoot,
} from '../../test-utils.js';

const readmeContent = fs.readFileSync(path.join(projectRoot, `README.md`), `utf-8`);

/** How many times each action is done. */
const RUNS = 5;

/** How long a document may take to be shown, in ms. */
const SHOWN_WITHIN = 10_000;

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
  await loadContent(page, readmeContent);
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

test(`File > New shows the new, empty document within ten seconds`, async () => {
  test.setTimeout(60_000);
  for (let run = 0; run < RUNS; run++) {
    await clickTab(app, 0);
    await expect.poll(async () => (await shownText()).length).toBeGreaterThan(0);
    await expect.poll(() => app.spareReady(), { timeout: 15_000 }).toBe(true);
    const count = (await drawnTabs(app)).length;
    await app.menu.click([`File`, `New`]);
    await expect
      .poll(
        async () =>
          (await drawnTabs(app)).length === count + 1 &&
          (await isShownDocument(app)) &&
          (await shownText()) === ``,
        { timeout: SHOWN_WITHIN },
      )
      .toBe(true);
  }
});

test(`clicking a tab shows its document within ten seconds`, async () => {
  const heading = readmeContent
    .split(`\n`)[0]
    .replace(/^#+\s*/, ``)
    .trim();
  for (let run = 0; run < RUNS; run++) {
    await clickTab(app, -1);
    await expect.poll(shownText).toBe(``);
    const first = (await drawnTabs(app))[0];
    await clickInBar(app, `tabs`, first.labelRect);
    await expect
      .poll(async () => (await isShownDocument(app)) && (await shownText()).includes(heading), {
        timeout: SHOWN_WITHIN,
      })
      .toBe(true);
  }
});
