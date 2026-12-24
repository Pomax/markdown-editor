/**
 * @fileoverview What the screen shows of the app, checked before any real
 * input is sent, on Linux. The app is started as a user starts it, draws
 * its own main window to a picture and says which rectangle of that picture
 * each part is: the title bar, the menu bar, the top row, the document area
 * and the tab bar. A picture of the screen then has to show the top row at
 * exactly one place, every other part at the place its rectangle gives it
 * from there, and the document's page, as WebKit draws it, between the
 * bars. The bars have to be as high as the app's layout has them, and a
 * part that is not wholly on the screen is not shown. The test sends no
 * click and no key and does not move the pointer. It saves the picture of
 * the screen, the app's own picture, the page's, and the part of the screen
 * the app's window is on.
 */

import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { TAB_BAR_HEIGHT, TOP_ROW_HEIGHT, closeApp, launchApp } from '../integration/test-utils.js';
import { lookAtTheResult, onScreen, runner } from './runner.js';

/**
 * A rectangle of a picture, in its pixels.
 * @typedef {{ x: number, y: number, width: number, height: number }} Part
 */

/**
 * How much of a part has to be the same on the screen for the screen to
 * show the part: all but one pixel in a hundred.
 * @type {number}
 */
const SHOWN = 0.99;

/**
 * How much of the page has to be the same on the screen: all but two
 * pixels in a hundred, as the caret blinks.
 * @type {number}
 */
const PAGE_SHOWN = 0.98;

test.skip(
  process.platform !== `linux`,
  `the Linux runner alone reads the screen without sending input`,
);

test(`the screen shows the app's title bar, menu bar, top row, document and tab bar where their sizes put them`, async () => {
  const { app, page } = await launchApp([], { visible: true });
  /** @param {string} name */
  const out = (name) => test.info().outputPath(name);
  /**
   * Attaches a saved picture to the test's report.
   * @param {string} name
   */
  const attach = (name) =>
    test.info().attach(name, { path: out(`${name}.png`), contentType: `image/png` });
  try {
    await expect.poll(() => onScreen(app.pid)).toBe(true);
    await lookAtTheResult();

    /** @type {{ path: string, width: number, height: number, parts: Record<string, Part | null> }} */
    const drawn = runner(`picture`, app.pid, out(`drawn.png`));
    await page.screenshot({ path: out(`page.png`) });
    /** @type {string} */
    const screen = runner(`monitor`, app.pid, out(`screen.png`)).path;
    for (const name of [`screen`, `drawn`, `page`]) await attach(name);

    const bars = await app.bars.state();
    const size = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    expect(bars.top.height, `the top row's height`).toBe(TOP_ROW_HEIGHT);
    expect(bars.tabBar.height, `the tab bar's height`).toBe(TAB_BAR_HEIGHT);
    expect(bars.tabBar.width, `the tab bar's width against the top row's`).toBe(bars.top.width);
    expect(size.width, `the page's width against the top row's`).toBe(bars.top.width);
    expect(size.height, `the page's height against the room between the bars`).toBe(
      bars.tabBarTop - bars.top.height,
    );

    const { title, menu, top, document, tabs } = drawn.parts;
    if (!title || !menu || !top || !document || !tabs) {
      throw new Error(`the app's picture lacks a part: ${JSON.stringify(drawn.parts)}`);
    }
    /**
     * A part's rectangle as the runner's arguments.
     * @param {Part} part
     * @returns {number[]}
     */
    const rect = (part) => [part.x, part.y, part.width, part.height];

    /** @type {{ x: number, y: number, same: number }[]} */
    const places = runner(`find`, app.pid, screen, drawn.path, ...rect(top)).places;
    writeFileSync(
      out(`values.json`),
      JSON.stringify(
        { places, parts: drawn.parts, state: runner(`state`, app.pid), bars },
        null,
        2,
      ),
    );
    await test
      .info()
      .attach(`values`, { path: out(`values.json`), contentType: `application/json` });
    expect(places, `the places the screen shows the top row at`).toHaveLength(1);
    const origin = { x: places[0].x - top.x, y: places[0].y - top.y };
    runner(`crop`, app.pid, screen, out(`app.png`), origin.x, origin.y, drawn.width, drawn.height);
    await attach(`app`);

    for (const [name, part] of Object.entries({ title, menu, tabs })) {
      const { same } = runner(
        `shown`,
        app.pid,
        screen,
        drawn.path,
        ...rect(part),
        origin.x + part.x,
        origin.y + part.y,
      );
      expect(same, `how much of the ${name} the screen shows in its place`).toBeGreaterThanOrEqual(
        SHOWN,
      );
    }
    const { same } = runner(
      `shown`,
      app.pid,
      screen,
      out(`page.png`),
      0,
      0,
      document.width,
      document.height,
      origin.x + document.x,
      origin.y + document.y,
    );
    expect(
      same,
      `how much of the document's page the screen shows between the bars`,
    ).toBeGreaterThanOrEqual(PAGE_SHOWN);
  } finally {
    await closeApp(app);
  }
});
