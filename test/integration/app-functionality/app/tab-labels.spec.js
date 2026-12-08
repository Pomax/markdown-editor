/**
 * @fileoverview Integration tests for the labels of the tabs in the tab bar:
 * the whole of a label's text is drawn, descenders included, in the active
 * tab and in a tab that is not active, and a tab shows only its file's name,
 * with the file's full path as its title, also when another open file has
 * the same name.
 */

import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp, projectRoot } from '../../test-utils.js';

const imagesPath = path.join(projectRoot, `test`, `fixtures`, `images.md`);
const sectionsPath = path.join(projectRoot, `test`, `fixtures`, `many-sections.md`);

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([imagesPath]));
  await expect(page.locator(`#tab-bar .tab-button`, { hasText: `images.md` })).toBeVisible();
  await app.sendMenuAction(`file:loaded`, {
    success: true,
    content: `# Sections\n`,
    filePath: sectionsPath,
  });
  await expect(
    page.locator(`#tab-bar .tab-button.active`, { hasText: `many-sections.md` }),
  ).toBeVisible();
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * Expects the text of the label of the tab for a file to be drawn inside
 * every box that clips it: the label, the tab and the tab bar. The text's
 * top and bottom are those of its glyphs in the label's font, on the
 * label's baseline. Fails with how far, in CSS pixels, the text reaches
 * past the top and the bottom of each box, where a reach above zero is
 * cut off.
 * @param {string} fileName
 */
async function expectWholeLabelDrawn(fileName) {
  const button = page.locator(`#tab-bar .tab-button`, { hasText: fileName });
  const reach = await button.evaluate((element) => {
    const label = /** @type {HTMLElement} */ (element.querySelector(`.tab-label`));
    const font = getComputedStyle(label);
    const context = /** @type {CanvasRenderingContext2D} */ (
      document.createElement(`canvas`).getContext(`2d`)
    );
    context.font = `${font.fontStyle} ${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
    const glyphs = context.measureText(label.textContent ?? ``);
    const marker = document.createElement(`span`);
    marker.style.display = `inline-block`;
    label.appendChild(marker);
    const baseline = marker.getBoundingClientRect().bottom;
    marker.remove();
    const textTop = baseline - glyphs.actualBoundingBoxAscent;
    const textBottom = baseline + glyphs.actualBoundingBoxDescent;
    /** @type {[string, Element][]} */
    const boxes = [
      [`label`, label],
      [`tab`, element],
      [`bar`, /** @type {Element} */ (element.parentElement)],
    ];
    return Object.fromEntries(
      boxes.map(([name, box]) => {
        const rect = box.getBoundingClientRect();
        const border = getComputedStyle(box);
        const top = rect.top + Number.parseFloat(border.borderTopWidth);
        const bottom = rect.bottom - Number.parseFloat(border.borderBottomWidth);
        return [name, { top: top - textTop, bottom: textBottom - bottom }];
      }),
    );
  });
  const furthest = Math.max(...Object.values(reach).flatMap(({ top, bottom }) => [top, bottom]));
  expect(furthest, JSON.stringify(reach)).toBeLessThanOrEqual(0);
}

test(`the label of the active tab is drawn whole, descenders included`, async () => {
  await expectWholeLabelDrawn(`many-sections.md`);
});

test(`the label of a tab that is not active is drawn whole, descenders included`, async () => {
  await expectWholeLabelDrawn(`images.md`);
});

test(`tabs for two files with the same name each show only the name, with the full path as their title`, async () => {
  const firstPath = path.join(projectRoot, `test`, `fixtures`, `first`, `notes.md`);
  const secondPath = path.join(projectRoot, `test`, `fixtures`, `second`, `notes.md`);
  for (const filePath of [firstPath, secondPath]) {
    await app.sendMenuAction(`file:loaded`, { success: true, content: `# Notes\n`, filePath });
  }
  const tabs = page.locator(`#tab-bar .tab-button`, { hasText: `notes.md` });
  await expect(tabs).toHaveCount(2);
  const shown = await tabs.evaluateAll((buttons) =>
    buttons.map((button) => ({
      label: button.querySelector(`.tab-label`)?.textContent,
      title: /** @type {HTMLElement} */ (button).title,
    })),
  );
  expect(shown).toEqual([
    { label: `notes.md`, title: firstPath },
    { label: `notes.md`, title: secondPath },
  ]);
});
