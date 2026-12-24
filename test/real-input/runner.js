/**
 * @fileoverview Helpers for the real-input specs: the input runner of the
 * platform, the Windows runner, the macOS runner or the Linux runner, which
 * sends real keyboard and mouse input to the app and reads back its window
 * and menu,
 * the point of an element in the window's client area, and a drag that
 * must show no black field.
 */

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { expect } from '@playwright/test';
import { INPUT_RUNNER_BINARY } from '../../scripts/build-input-runner.js';
import { startDesktopRunner } from '../integration/desktop-runner.js';
import { LINE_KEYS } from '../integration/mac-webview.js';
import { TOP_ROW_HEIGHT } from '../integration/test-utils.js';

/** Whether this platform has an input runner: Windows, macOS and Linux. */
export const HAS_RUNNER = [`win32`, `darwin`, `linux`].includes(process.platform);

/** Why a real-input spec does not run on this platform. */
export const NO_RUNNER = `real input is sent on Windows, macOS and Linux only`;

/**
 * A key combination the specs write as Windows has it, as macOS has it:
 * Control is Command, and Home and End move along the line with Command
 * and the arrow keys, or to the document's start and end with Control.
 * @param {string} combo
 * @returns {string}
 */
function platformCombo(combo) {
  if (process.platform !== `darwin`) return combo;
  const parts = combo.split(`+`);
  const key = parts.pop() ?? ``;
  const control = parts.includes(`Control`);
  const held = parts.filter((part) => part !== `Control`);
  if (control && (key === `Home` || key === `End`)) {
    return [...held, `Meta`, key === `Home` ? `ArrowUp` : `ArrowDown`].join(`+`);
  }
  if (parts.length === 0 && (key === `Home` || key === `End`)) {
    return key === `End` ? `LineEnd` : `LineStart`;
  }
  if (key in LINE_KEYS) {
    return [...held, /** @type {Record<string, string>} */ (LINE_KEYS)[key]].join(`+`);
  }
  return [...held, ...(control ? [`Meta`] : []), key].join(`+`);
}

/** How long a person takes, in milliseconds, before their first input to an app just opened. */
const FIRST_INPUT_PAUSE = 500;

/**
 * How long a person who knows the app takes, in milliseconds, to move the
 * mouse to what they click or drag.
 */
const POINTING_PAUSE = 400;

/**
 * How long a typist at 200 words a minute, 1000 characters a minute,
 * takes for one key press, in milliseconds.
 */
const KEY_PAUSE = 60;

/**
 * How long a person takes, in milliseconds, to look at what their input
 * did before they go on, or close the app.
 */
const LOOKING_PAUSE = 1000;

/**
 * Waits as long as a person looks at what their input did, before the
 * next test or closing the app.
 * @returns {Promise<void>}
 */
export function lookAtTheResult() {
  return new Promise((resolve) => setTimeout(resolve, LOOKING_PAUSE));
}

/**
 * After every test, writes what the screen showed of the app's window,
 * through the runner, to `screen.png` in the test's output folder and
 * attaches it to the report, so every result can be looked at as a person
 * saw it. After a test that failed, it also attaches the app's documents
 * as the backend has them (each one's window, and which is shown) and the
 * window the test harness takes for the shown document's. For a spec's
 * `test.afterEach`, with the app the spec launched.
 * @param {() => import('../integration/tauri-app.js').TauriApp | undefined} app
 * @returns {(fixtures: object, testInfo: import('@playwright/test').TestInfo) => Promise<void>}
 */
export function screenshotTheResult(app) {
  return async ({}, testInfo) => {
    const launched = app();
    if (!launched) return;
    const path = testInfo.outputPath(`screen.png`);
    try {
      send(`screenshot`, launched.pid, path);
      await testInfo.attach(`screen`, { path, contentType: `image/png` });
    } catch (error) {
      await testInfo.attach(`screen`, { body: String(error), contentType: `text/plain` });
    }
    if (testInfo.status === testInfo.expectedStatus) return;
    const documents = await launched.documentsState().catch((error) => String(error));
    const documentsPath = testInfo.outputPath(`documents.json`);
    writeFileSync(
      documentsPath,
      JSON.stringify({ harnessWindow: launched.activeWindow, documents }, null, 2),
    );
    await testInfo.attach(`documents`, {
      path: documentsPath,
      contentType: `application/json`,
    });
  };
}

/** The commands that point the mouse. */
const POINTING_COMMANDS = new Set([`click`, `drag`, `watch`]);

/** The commands that send input. */
const INPUT_COMMANDS = new Set([...POINTING_COMMANDS, `keys`, `type`]);

/** The processes that have had input. */
const hadInput = new Set();

/**
 * Waits, without giving up the thread, for a number of milliseconds.
 * @param {number} ms
 */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Runs one runner command for the app's process and returns its answer.
 * Input comes at the speed of a person: a pause before the first input to
 * the app, the time to point the mouse before every click and drag, and
 * the time of one key press before every key and typed character. On Linux
 * the runner's mouse takes the pointing time itself, travelling to the
 * point.
 * @param {string} command
 * @param {number} pid
 * @param {...(string | number)} args
 * @returns {any}
 */
export function runner(command, pid, ...args) {
  if (!INPUT_COMMANDS.has(command)) return send(command, pid, ...args);
  if (!hadInput.has(pid)) {
    pause(FIRST_INPUT_PAUSE);
    hadInput.add(pid);
  }
  if (POINTING_COMMANDS.has(command)) {
    if (process.platform !== `linux`) pause(POINTING_PAUSE);
    return send(command, pid, ...args);
  }
  // A text is typed by one runner, which takes a key press's time between
  // its keys; starting a runner for each key would add its start-up time.
  const presses =
    command === `type`
      ? [args.map(String).join(` `)]
      : args.map((arg) => platformCombo(String(arg)));
  let answer;
  for (const press of presses) {
    pause(KEY_PAUSE - (Date.now() - (lastKeyAt.get(pid) ?? 0)));
    lastKeyAt.set(pid, Date.now());
    answer = send(command, pid, press);
  }
  return answer;
}

/**
 * Whether the app says its main window is on the screen, on Linux, or
 * false while the app does not answer yet.
 * @param {number} pid
 * @returns {boolean}
 */
export function onScreen(pid) {
  try {
    return send(`state`, pid).mapped === true;
  } catch {
    return false;
  }
}

/**
 * When the last key was sent to each app's process, so the next one comes
 * one key press after it, with the time the runner takes to send a key
 * counted in that key press rather than added to it.
 * @type {Map<number, number>}
 */
const lastKeyAt = new Map();

/**
 * Picks a file in the file dialog the app has on screen, as a person with
 * the file's path on the clipboard does: on macOS Cmd+Shift+G, paste the
 * path, Return to go to it and Return to open it; on Windows paste the
 * path in the file name box and Return. The clipboard is put back as it
 * was. Waits until the dialog is on screen, and until it is gone.
 * @param {import('../integration/tauri-app.js').TauriApp} app
 * @param {string} filePath
 */
export async function pickInFileDialog(app, filePath) {
  await expect.poll(() => runner(`dialogs`, app.pid).length).toBe(1);
  const saved = await app.clipboard.readText();
  await app.clipboard.writeText(filePath);
  try {
    if (process.platform === `darwin`) {
      runner(`keys`, app.pid, `Meta+Shift+G`);
      pause(POINTING_PAUSE);
      runner(`keys`, app.pid, `Meta+V`, `Enter`);
    } else {
      runner(`keys`, app.pid, `Control+V`);
    }
    // Return opens the file once the dialog shows it chosen; a person who
    // sees the dialog still there presses Return again, and stops once it
    // is gone, as Return would then press the page's own default button.
    for (let tries = 0; tries < 10 && runner(`dialogs`, app.pid).length > 0; tries++) {
      pause(POINTING_PAUSE);
      if (runner(`dialogs`, app.pid).length > 0) runner(`keys`, app.pid, `Enter`);
    }
    await expect.poll(() => runner(`dialogs`, app.pid).length).toBe(0);
  } finally {
    if (typeof saved === `string`) await app.clipboard.writeText(saved);
  }
}

/** How long one runner command may take before it is stopped, in milliseconds. */
const RUNNER_LIMIT = 20_000;

/**
 * Sends one runner command for the app's process and returns its answer.
 * On Linux the runner hands the command to the one that serves the
 * desktop, started with the first command.
 * @param {string} command
 * @param {number} pid
 * @param {...(string | number)} args
 * @returns {any}
 */
function send(command, pid, ...args) {
  if (process.platform === `linux`) startDesktopRunner();
  const started = Date.now();
  const result = spawnSync(INPUT_RUNNER_BINARY, [command, String(pid), ...args.map(String)], {
    encoding: `utf-8`,
    windowsHide: true,
    timeout: RUNNER_LIMIT,
  });
  if (result.error) {
    throw new Error(
      `input runner ${command} stopped after ${Date.now() - started} ms: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(`input runner ${command}: ${result.stderr.trim()}`);
  }
  if (process.env.TRACE_KEY_PATH && result.stderr) {
    process.stderr.write(
      `[runner ${command}, ${Date.now() - started} ms in all]\n${result.stderr}`,
    );
  }
  return JSON.parse(result.stdout);
}

/**
 * A point of an element in the window's client area, in physical pixels:
 * its middle, or, with `across`, the point that part of the way across it,
 * from 0 at its left edge to 1 at its right edge, at half its height. The
 * page the element is on is below the app's top row.
 * @param {import('@playwright/test').Locator} locator
 * @param {number} [across]
 * @returns {Promise<{ x: number, y: number }>}
 */
export async function clientPoint(locator, across = 0.5) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`element not laid out`);
  const ratio = await locator.page().evaluate(() => window.devicePixelRatio);
  return {
    x: Math.round((box.x + box.width * across) * ratio),
    y: Math.round((box.y + box.height / 2) * ratio) + Math.round(TOP_ROW_HEIGHT * ratio),
  };
}

/**
 * Brings the app to the front and clicks the middle of an element with
 * the real mouse.
 * @param {{ pid: number }} app
 * @param {import('@playwright/test').Locator} locator
 */
export async function clickElement(app, locator) {
  runner(`focus`, app.pid);
  const point = await clientPoint(locator);
  runner(`click`, app.pid, point.x, point.y);
}

/**
 * The menu state the runner reads: whether the menu bar is active, and
 * the shown labels of the open popup menu's items.
 * @param {{ pid: number }} app
 * @returns {{ active: boolean, items: string[] | null }}
 */
export function menuState(app) {
  const state = runner(`menu`, app.pid);
  const items = state.items?.map((/** @type {string} */ item) =>
    item.replace(/&/g, ``).split(`\t`)[0].trim(),
  );
  return { active: state.active, items: items ?? null };
}

/**
 * On macOS, what AppKit has for the keyboard: whether the app is active,
 * its key and main windows, and the menus in the menu bar, as a line for a
 * failing expectation's message; elsewhere an empty line. With
 * `TRACE_KEY_PATH=1` set for the run, the app's own `[key path]` lines in
 * the test output show each key press in full.
 * @param {import('../integration/tauri-app.js').TauriApp} app
 * @returns {Promise<string>}
 */
export async function keyState(app) {
  if (process.platform !== `darwin`) return ``;
  return `key state: ${JSON.stringify(await app.input(`keyState`, []))}`;
}

/** How many more black pixels than before a drag make a black field. */
const BLACK_FIELD = 1000;

/**
 * Drags from one point of the window to another with the real mouse and
 * expects no step of the drag to show a black field.
 * @param {{ pid: number }} app
 * @param {{ x: number, y: number }} from
 * @param {{ x: number, y: number }} to
 */
export function expectNoBlackFieldWhileDragging(app, from, to) {
  const watched = runner(`watch`, app.pid, from.x, from.y, to.x, to.y);
  const worst = watched.during.reduce(
    (/** @type {{ count: number }} */ most, /** @type {{ count: number }} */ step) =>
      step.count > most.count ? step : most,
  );
  const report = JSON.stringify({ before: watched.before, worst });
  expect(worst.count - watched.before.count, report).toBeLessThan(BLACK_FIELD);
}
