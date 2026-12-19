/**
 * @fileoverview Integration tests for the view-mode toggle button in the toolbar.
 * Verifies the toggle cycles through
 * writing → source → source → writing, and stays in sync when the
 * view mode is changed externally via the menu/IPC. The toggle has no
 * label and names the view it switches to, "Source View" in the writing
 * view.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  clickTopRowButton,
  closeApp,
  defocusEditor,
  launchApp,
  loadContent,
  MOD,
  projectRoot,
  topRowButton,
} from '../../test-utils.js';
import { parser } from '../../../../src/parser/dfa-parser.js';

const readmePath = path.join(projectRoot, `README.md`);
const readmeContent = fs.readFileSync(readmePath, `utf-8`);

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * @returns {Promise<string | null>} The text of the view-mode toggle.
 */
async function toggleText() {
  return (await topRowButton(app, `view-switch`)).text;
}

test(`view mode toggle has no label`, async () => {
  const { top } = await app.bars.state();
  const texts = top.buttons.map(
    (/** @type {import('../../test-utils.js').DrawnButton} */ button) => button.text ?? ``,
  );
  expect(texts.join(` `)).not.toContain(`View:`);
});

test(`view mode toggle in writing view says Source View`, async () => {
  await expect.poll(toggleText).toBe(`Source View`);
});

test(`clicking toggle from source switches back to writing mode`, async () => {
  // Set up: ensure we are in source mode.
  await loadContent(page, readmeContent);
  await page.evaluate(() => window.editorAPI?.setViewMode(`source`));
  await page.locator(`.editor[data-view-mode="source"]`).waitFor();
  await expect.poll(toggleText).toBe(`Writing View`);

  // Click to advance from source to writing.
  await clickTopRowButton(app, `view-switch`);

  await expect.poll(toggleText).toBe(`Source View`);

  const editor = page.locator(`.editor`);
  await expect(editor).toHaveAttribute(`data-view-mode`, `writing`);

  // Defocus the editor so no node is focused.
  await defocusEditor(page);

  // In writing mode, unfocused headings hide their `#` syntax.
  const firstLine = page.locator(`.editor [data-node-id]`).first();
  const text = await firstLine.innerText();
  expect(text).not.toContain(`#`);
  const [readmeNode] = (await parser.parse(readmeContent)).children;
  expect(text).toContain(readmeNode.content);
});

test(`toggle stays in sync when view mode changes via menu`, async () => {
  // Set up: ensure we start in writing mode.
  await page.evaluate(() => window.editorAPI?.setViewMode(`writing`));
  await page.locator(`.editor[data-view-mode="writing"]`).waitFor();
  await expect.poll(toggleText).toBe(`Source View`);

  // Switch to source programmatically (simulating a menu action).
  await page.evaluate(() => window.editorAPI?.setViewMode(`source`));
  await page.locator(`.editor[data-view-mode="source"]`).waitFor();

  await expect.poll(toggleText).toBe(`Writing View`);

  // Switch back to writing programmatically.
  await page.evaluate(() => window.editorAPI?.setViewMode(`writing`));
  await page.locator(`.editor[data-view-mode="writing"]`).waitFor();

  await expect.poll(toggleText).toBe(`Source View`);
});

test(`Ctrl+/ toggles from writing view to source view and back`, async () => {
  const editor = page.locator(`.editor`);

  await page.evaluate(() => window.editorAPI?.setViewMode(`writing`));
  await page.locator(`.editor[data-view-mode="writing"]`).waitFor();
  await page.locator(`.editor [data-node-id]`).first().click();

  await page.keyboard.press(`${MOD}+/`);
  await expect(editor).toHaveAttribute(`data-view-mode`, `source`);
  await expect.poll(toggleText).toBe(`Writing View`);

  await page.keyboard.press(`${MOD}+/`);
  await expect(editor).toHaveAttribute(`data-view-mode`, `writing`);
  await expect.poll(toggleText).toBe(`Source View`);
});
