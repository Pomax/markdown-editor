/**
 * @fileoverview The real mouse on its own, through the platform's runner.
 * Dragging it over a line of text selects that text, a click on the Bold
 * button of the button bar bolds what is selected, and a click on the
 * Italic button puts it in italics as well. No key is pressed: every step
 * is the mouse's, and each one is checked on the page.
 */

import { expect, test } from '@playwright/test';
import { closeApp, launchApp, loadContent } from '../integration/test-utils.js';
import {
  HAS_RUNNER,
  NO_RUNNER,
  clickElement,
  clientPoint,
  lookAtTheResult,
  runner,
  screenshotTheResult,
} from './runner.js';

test.skip(!HAS_RUNNER, NO_RUNNER);

/** @type {import('../integration/tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { visible: true }));
});

test.afterEach(screenshotTheResult(() => app));
test.afterEach(lookAtTheResult);

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * @returns {Promise<string>} The active document's markdown.
 */
function content() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}

test(`dragging the real mouse over a line selects its text, and clicks on the Bold and Italic buttons format it`, async () => {
  await loadContent(page, `select this`);
  runner(`focus`, app.pid);
  const line = page.locator(`.editor [data-node-id]`).first();
  const start = await clientPoint(line, 0);
  const end = await clientPoint(line, 0.99);
  runner(`drag`, app.pid, start.x, start.y, end.x, end.y);
  await expect.poll(() => page.evaluate(() => String(window.getSelection()))).toBe(`select this`);

  await clickElement(app, page.locator(`[data-button-id="bold"]`));
  await expect.poll(async () => (await content()).trimEnd()).toBe(`**select this**`);

  await clickElement(app, page.locator(`[data-button-id="italic"]`));
  await expect.poll(async () => (await content()).trimEnd()).toBe(`***select this***`);
});
