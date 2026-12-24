/**
 * @fileoverview Times how long it takes from File > New until the new
 * document is the one shown, and from a click on a tab until that tab's
 * document is the one shown, each as the middle of five runs, and reports
 * both times as annotations and on the console.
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

/** How many times each action is timed. */
const RUNS = 5;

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

/**
 * Milliseconds from just before an action until a check holds, asking as
 * fast as the page answers.
 * @param {() => Promise<unknown>} action
 * @param {() => Promise<boolean>} done
 * @returns {Promise<number>}
 */
async function timeUntil(action, done) {
  const start = performance.now();
  await action();
  const deadline = start + 10_000;
  while (!(await done())) {
    if (performance.now() > deadline) throw new Error(`the document was not shown in time`);
  }
  return performance.now() - start;
}

/**
 * The middle one of some times.
 * @param {number[]} times
 * @returns {number}
 */
function median(times) {
  return [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
}

/**
 * Reports a time as an annotation of the test and on the console.
 * @param {string} name
 * @param {number[]} times
 */
function report(name, times) {
  const middle = Math.round(median(times));
  test.info().annotations.push({
    type: name,
    description: `${middle} ms (${times.map(Math.round).join(`, `)})`,
  });
  console.log(`${name}: ${middle} ms, runs: ${times.map(Math.round).join(`, `)}`);
}

test(`time from File > New until the new document is on screen`, async () => {
  test.setTimeout(60_000);
  const times = [];
  for (let run = 0; run < RUNS; run++) {
    await clickTab(app, 0);
    await expect.poll(async () => (await shownText()).length).toBeGreaterThan(0);
    await expect.poll(() => app.spareReady(), { timeout: 15_000 }).toBe(true);
    const count = (await drawnTabs(app)).length;
    times.push(
      await timeUntil(
        () => app.menu.click([`File`, `New`]),
        async () =>
          (await drawnTabs(app)).length === count + 1 &&
          (await isShownDocument(app)) &&
          (await shownText()) === ``,
      ),
    );
  }
  report(`File > New`, times);
});

test(`time from clicking a tab until its document is on screen`, async () => {
  const heading = readmeContent
    .split(`\n`)[0]
    .replace(/^#+\s*/, ``)
    .trim();
  const times = [];
  for (let run = 0; run < RUNS; run++) {
    await clickTab(app, -1);
    await expect.poll(shownText).toBe(``);
    const first = (await drawnTabs(app))[0];
    times.push(
      await timeUntil(
        () => clickInBar(app, `tabs`, first.labelRect),
        async () => (await isShownDocument(app)) && (await shownText()).includes(heading),
      ),
    );
  }
  report(`tab switch`, times);
});
