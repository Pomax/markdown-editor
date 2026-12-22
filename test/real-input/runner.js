/**
 * @fileoverview Helpers for the real-input specs: the Windows runner,
 * which sends real keyboard and mouse input to the app and reads back its
 * window and menu, the point of an element in the window's client area,
 * and a drag that must show no black field.
 */

import { spawnSync } from 'node:child_process';
import { expect } from '@playwright/test';
import { WIN_RUNNER_BINARY } from '../../scripts/build-win-runner.js';
import { TOP_ROW_HEIGHT } from '../integration/test-utils.js';

/** How long a person takes, in milliseconds, before their first input to an app just opened. */
const FIRST_INPUT_PAUSE = 500;

/**
 * How long a person who knows the app takes, in milliseconds, to move the
 * mouse to what they click or drag.
 */
const POINTING_PAUSE = 400;

/**
 * How long a typist at 100 words a minute, 500 characters a minute, takes
 * for one key press, in milliseconds.
 */
const KEY_PAUSE = 120;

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
 * the time of one key press before every key and typed character.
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
    pause(POINTING_PAUSE);
    return send(command, pid, ...args);
  }
  const presses = command === `type` ? [...args.map(String).join(` `)] : args;
  let answer;
  for (const press of presses) {
    pause(KEY_PAUSE);
    answer = send(command, pid, press);
  }
  return answer;
}

/**
 * Sends one runner command for the app's process and returns its answer.
 * @param {string} command
 * @param {number} pid
 * @param {...(string | number)} args
 * @returns {any}
 */
function send(command, pid, ...args) {
  const result = spawnSync(WIN_RUNNER_BINARY, [command, String(pid), ...args.map(String)], {
    encoding: `utf-8`,
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`win-runner ${command}: ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout);
}

/**
 * The middle of an element in the window's client area, in physical
 * pixels. The page the element is on is below the app's top row.
 * @param {import('@playwright/test').Locator} locator
 * @returns {Promise<{ x: number, y: number }>}
 */
export async function clientPoint(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`element not laid out`);
  const ratio = await locator.page().evaluate(() => window.devicePixelRatio);
  return {
    x: Math.round((box.x + box.width / 2) * ratio),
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
