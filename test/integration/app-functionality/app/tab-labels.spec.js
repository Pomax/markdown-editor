/**
 * @fileoverview Integration tests for the labels of the tabs in the tab bar:
 * the whole of a label's text is drawn, descenders included, in the active
 * tab and in a tab that is not active, and a tab shows only its file's name,
 * with the file's full path as its title, also when another open file has
 * the same name.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  activeTabLabel,
  closeApp,
  drawnTabs,
  launchApp,
  openDocument,
  projectRoot,
  tabLabels,
} from '../../test-utils.js';

const imagesPath = path.join(projectRoot, `test`, `fixtures`, `images.md`);
const sectionsPath = path.join(projectRoot, `test`, `fixtures`, `many-sections.md`);

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([imagesPath]));
  await expect.poll(() => tabLabels(app)).toContain(`images.md`);
  await openDocument(app, page, sectionsPath);
  await expect.poll(() => activeTabLabel(app)).toBe(`many-sections.md`);
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * Expects the text of the label of the tab for a file to be drawn inside
 * every box it is drawn in: the label, the tab within its borders, and the
 * tab bar below its top border. The text is a line of the label's font,
 * centered from top to bottom in the label. Fails with how far, in CSS
 * pixels, the text reaches past the top and the bottom of each box, where
 * a reach above zero is cut off.
 * @param {string} fileName
 */
async function expectWholeLabelDrawn(fileName) {
  const { tabBar } = await app.bars.state();
  const tab = (await drawnTabs(app)).find((drawn) => drawn.label === fileName);
  if (!tab) throw new Error(`the tab bar has no tab for ${fileName}`);
  const textTop = tab.labelRect.y + (tab.labelRect.height - tab.textHeight) / 2;
  const textBottom = textTop + tab.textHeight;
  const boxes = {
    label: { top: tab.labelRect.y, bottom: tab.labelRect.y + tab.labelRect.height },
    tab: { top: tab.rect.y + 1, bottom: tab.rect.y + tab.rect.height - 1 },
    bar: { top: 1, bottom: tabBar.height },
  };
  const reach = Object.fromEntries(
    Object.entries(boxes).map(([name, { top, bottom }]) => [
      name,
      { top: top - textTop, bottom: textBottom - bottom },
    ]),
  );
  const furthest = Math.max(...Object.values(reach).flatMap(({ top, bottom }) => [top, bottom]));
  expect(furthest, JSON.stringify(reach)).toBeLessThanOrEqual(0);
}

test(`the label of the active tab is drawn whole, descenders included`, async () => {
  await expectWholeLabelDrawn(`many-sections.md`);
});

test(`the label of a tab that is not active is drawn whole, descenders included`, async () => {
  await expectWholeLabelDrawn(`images.md`);
});

test(`tabs for two files with the same name each show only the name, with the full path as their title`, async ({}, testInfo) => {
  const firstPath = testInfo.outputPath(`first`, `notes.md`);
  const secondPath = testInfo.outputPath(`second`, `notes.md`);
  for (const filePath of [firstPath, secondPath]) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `# Notes\n`);
    await openDocument(app, page, filePath);
  }
  const notes = async () => (await drawnTabs(app)).filter((tab) => tab.label === `notes.md`);
  await expect.poll(async () => (await notes()).length).toBe(2);
  const shown = (await notes()).map(({ label, title }) => ({ label, title }));
  expect(shown).toEqual(
    [firstPath, secondPath].map((filePath) => ({
      label: `notes.md`,
      title: path.toNamespacedPath(fs.realpathSync.native(filePath)),
    })),
  );
});
