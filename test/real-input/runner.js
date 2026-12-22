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

/**
 * Runs one runner command for the app's process and returns its answer.
 * @param {string} command
 * @param {number} pid
 * @param {...(string | number)} args
 * @returns {any}
 */
export function runner(command, pid, ...args) {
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
