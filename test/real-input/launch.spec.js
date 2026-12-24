/**
 * @fileoverview What the screen shows while the app starts, on Linux. The
 * screen is recorded, ten pictures to the second, from before the app is
 * started until five seconds after. The app then draws its own main window
 * to a picture, and the screen has to show the top row of that picture at
 * exactly one place, which gives the window's place on the screen. Every
 * picture of the recording is then looked at, where the window is:
 * - the top row and the tab bar, with the first document's tab, come in
 *   the same picture: none shows one of them without the other;
 * - from that picture on, every picture shows both as the app draws them
 *   at the end;
 * - from that picture on, every pixel of the title bar, of the menu bar
 *   and of the document area is as in that picture or as in the last one,
 *   so nothing is drawn there that then moves or changes its size. The
 *   menu bar's labels do change once: GTK draws them lighter until the
 *   desktop has made the window the active one;
 * - the first document's page has, from when the harness attaches to it,
 *   the size it has at the end, and is not resized.
 * The test sends no click and no key and does not move the pointer. It
 * saves the recording and what each picture of it showed.
 */

import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp, launchRecording } from '../integration/test-utils.js';
import { onScreen, runner } from './runner.js';

/**
 * What one picture of the recording showed of the app's window: how much
 * of the top row and of the tab bar, and, from the first picture that
 * shows both, how much of the title bar, of the menu bar and of the
 * document area is built of that picture and the last one.
 * @typedef {{ picture: number, top: number, tabs: number, title: number | null, menu: number | null, document: number | null }} Seen
 */

/**
 * How much of a bar has to be the same on the screen for the screen to
 * show the bar: all but one pixel in a hundred.
 * @type {number}
 */
const SHOWN = 0.99;

/**
 * How much of the title bar, of the menu bar and of the document area has
 * to be as in the window's first picture or as in the last one: all but
 * five pixels in a thousand, as the caret blinks.
 * @type {number}
 */
const BUILT = 0.995;

/** The bars the app draws itself, as the runner's answer names them. */
const BARS = /** @type {const} */ ([`top`, `tabs`]);

/** The parts that are built of two pictures, as the runner's answer names them. */
const BUILT_PARTS = /** @type {const} */ ([`title`, `menu`, `document`]);

test.skip(process.platform !== `linux`, `the Linux runner alone records the screen`);

test(`the app's window is complete in the first picture the screen shows of it, and nothing in it moves afterwards`, async () => {
  const { app, page } = await launchApp([], { visible: true, recordLaunch: true });
  /** @param {string} name */
  const out = (name) => test.info().outputPath(name);
  try {
    await expect.poll(() => onScreen(app.pid)).toBe(true);
    const drawn = runner(`picture`, app.pid, out(`drawn.png`));
    const screen = runner(`monitor`, app.pid, out(`screen.png`)).path;
    const { top } = drawn.parts;
    if (!top)
      throw new Error(`the app's picture lacks its top row: ${JSON.stringify(drawn.parts)}`);
    /** @type {{ x: number, y: number, same: number }[]} */
    const places = runner(
      `find`,
      app.pid,
      screen,
      drawn.path,
      top.x,
      top.y,
      top.width,
      top.height,
    ).places;
    expect(places, `the places the screen shows the top row at`).toHaveLength(1);
    const origin = { x: places[0].x - top.x, y: places[0].y - top.y };

    const launch = launchRecording(app);
    /** @type {{ complete: number | null, pictures: Seen[] }} */
    const seen = runner(
      `launch`,
      app.pid,
      launch.video,
      drawn.path,
      origin.x,
      origin.y,
      JSON.stringify(drawn.parts),
    );
    const sizes = await launch.sizes();
    const size = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    writeFileSync(
      out(`launch.json`),
      JSON.stringify({ origin, parts: drawn.parts, size, sizes, seen }, null, 2),
    );
    await test
      .info()
      .attach(`launch`, { path: out(`launch.json`), contentType: `application/json` });
    await test.info().attach(`video`, { path: launch.video, contentType: `video/x-matroska` });

    const complete = seen.complete ?? Infinity;
    expect(
      seen.complete,
      `the first picture that shows the top row and the tab bar`,
    ).not.toBeNull();
    const before = seen.pictures.filter(({ picture }) => picture < complete);
    const from = seen.pictures.filter(({ picture }) => picture >= complete);
    /**
     * The numbers of the pictures a check finds fault with.
     * @param {Seen[]} pictures
     * @param {(seen: Seen) => boolean} faulty
     * @returns {number[]}
     */
    const numbers = (pictures, faulty) => pictures.filter(faulty).map(({ picture }) => picture);

    expect
      .soft(
        numbers(before, (one) => BARS.some((bar) => one[bar] >= SHOWN)),
        `the pictures that show the top row or the tab bar before one shows both`,
      )
      .toEqual([]);
    for (const bar of BARS) {
      expect
        .soft(
          numbers(from, (one) => one[bar] < SHOWN),
          `the pictures of the window that do not show the ${bar} bar as the app draws it at the end`,
        )
        .toEqual([]);
    }
    for (const part of BUILT_PARTS) {
      expect
        .soft(
          numbers(from, (one) => (one[part] ?? 0) < BUILT),
          `the pictures in which the ${part} area shows what is neither in the window's first picture nor in the last`,
        )
        .toEqual([]);
    }
    expect
      .soft(
        sizes
          .filter(
            ({ what, width, height }) =>
              what === `resize` || width !== size.width || height !== size.height,
          )
          .map(({ what, width, height }) => `${what}: ${width}x${height}`),
        `the times the document's page was resized, or had another size than the ${size.width}x${size.height} it has at the end`,
      )
      .toEqual([]);
  } finally {
    await closeApp(app);
  }
});
