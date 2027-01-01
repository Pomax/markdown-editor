/**
 * @fileoverview The table of contents written in a document, in the app:
 * the "Enable inline table of contents" option and the "Inline ToC depth"
 * dropdown of the Preferences dialog's Table of Contents section, ticked
 * and 3 by default, under the "Sidebar ToC position" dropdown, and the
 * "Show document title" option under "Show table of contents", ticked by
 * default, and under "Enable inline table of contents", unticked by
 * default. A `[TOC]` line shows a numbered list of links to the document's
 * headings, to the depth saved, without a heading that has a `{:.no_toc}`
 * line under it, and File > Save HTML writes that list in a `nav`,
 * linking each heading by its id. Saved unticked, both lines are shown and
 * exported as the text they are. Each table of contents starts with the
 * document's title only with its "Show document title" option ticked.
 * Saving stores the settings.
 */

import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  closeApp,
  launchApp,
  openDocumentWith,
  projectRoot,
  setWritingView,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

/** @type {string} */
let htmlFile;

const DOCUMENT = `# Title\n\n[TOC]\n\n## First\n\n### Inner\n\n#### Deep\n\n## Hidden\n{:.no_toc}\n\nafter`;

test.beforeAll(async () => {
  rmSync(path.join(projectRoot, `test-results`, `settings`, path.basename(test.info().file)), {
    recursive: true,
    force: true,
  });
  ({ app, page } = await launchApp());
  const markdownFile = test.info().outputPath(`contents.md`);
  htmlFile = test.info().outputPath(`contents.html`);
  await fs.rm(htmlFile, { force: true });
  await openDocumentWith(app, page, markdownFile, DOCUMENT);
  await setWritingView(page);
  await app.recordOpenedUrls();
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * The text of each link the document's table of contents block shows.
 * @returns {Promise<string[]>}
 */
function listed() {
  return page.locator(`${SHOWN_DOCUMENT} .editor .md-toc nav a`).allTextContents();
}

/**
 * The text of each link the sidebar's table of contents shows.
 * @returns {Promise<string[]>}
 */
function sidebarListed() {
  return page.locator(`${SHOWN_DOCUMENT} .toc-sidebar .toc-link`).allTextContents();
}

/**
 * The stored value of a setting.
 * @param {string} key
 * @returns {Promise<unknown>}
 */
function storedSetting(key) {
  return page.evaluate(
    async (name) => (await window.pageToBackendBridge.getSetting(name))?.value,
    key,
  );
}

/**
 * Exports the document to HTML, and gives the body of the HTML written.
 * @returns {Promise<string>}
 */
async function exportedBody() {
  await fs.rm(htmlFile, { force: true });
  await app.sendMenuAction(`file:exportHtml`);
  await expect
    .poll(() => fs.readFile(htmlFile, `utf-8`).catch(() => ``), { timeout: 5000 })
    .toContain(`</html>`);
  const html = await fs.readFile(htmlFile, `utf-8`);
  return html.slice(html.indexOf(`<body>`));
}

test(`the Table of Contents section has the two inline options, ticked and 3, under Sidebar ToC position`, async () => {
  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#pref-toc label[for="toc-position-select"]`)).toHaveText(
    `Sidebar ToC position`,
  );
  await expect(page.locator(`#pref-toc label:has(#inline-toc)`)).toHaveText(
    `Enable inline table of contents`,
  );
  await expect(page.locator(`#pref-toc label[for="inline-toc-depth-select"]`)).toHaveText(
    `Inline ToC depth`,
  );
  await expect(page.locator(`#inline-toc`)).toBeChecked();
  await expect(page.locator(`#inline-toc-depth-select`)).toHaveValue(`3`);
  expect(await page.locator(`#inline-toc-depth-select option`).allTextContents()).toEqual([
    `1`,
    `2`,
    `3`,
    `4`,
    `5`,
    `6`,
  ]);
  await page.locator(`.preferences-btn--cancel`).click();
});

test(`the Table of Contents section has a Show document title option under each of the two tables of contents, the sidebar's ticked and the inline one's not`, async () => {
  await app.sendMenuAction(`edit:preferences`);
  expect(
    await page
      .locator(`#pref-toc label`)
      .evaluateAll((labels) => labels.map((label) => label.textContent?.trim())),
  ).toEqual([
    `Show table of contents`,
    `Show document title`,
    `Show section numbering`,
    `Sidebar ToC position`,
    `Enable inline table of contents`,
    `Show document title`,
    `Use table of contents heading`,
    `Inline ToC depth`,
  ]);
  await expect(page.locator(`#toc-title`)).toBeChecked();
  await expect(page.locator(`#inline-toc-title`)).not.toBeChecked();
  await expect(page.locator(`#inline-toc-heading`)).toBeChecked();
  await expect(page.locator(`#inline-toc-heading-text`)).toBeVisible();
  await expect(page.locator(`#inline-toc-heading-text`)).toHaveValue(`Table of contents`);
  await page.locator(`.preferences-btn--cancel`).click();
});

test(`by default a [TOC] line lists the headings three levels deep, numbered, without the title and the {:.no_toc} one`, async () => {
  await expect.poll(listed).toEqual([`First`, `Inner`]);
  await expect(
    page.locator(`${SHOWN_DOCUMENT} .editor .md-toc nav > ol > li > ol > li`),
  ).toHaveText(`Inner`);
  expect(
    await page
      .locator(`${SHOWN_DOCUMENT} .editor .md-toc nav > ol`)
      .evaluate((list) => getComputedStyle(list).listStyleType),
  ).toBe(`decimal`);
});

test(`the export writes the list in a nav, linking each heading by its id`, async () => {
  const body = await exportedBody();
  expect(body).toContain(
    `<nav><h2>Table of contents</h2><ol><li><a href="#first">First</a><ol><li><a href="#inner">Inner</a></li></ol></li></ol></nav>`,
  );
  for (const id of [`title`, `first`, `inner`, `deep`, `hidden`]) {
    expect(body).toMatch(new RegExp(`<h[1-6] id="${id}"><a href="#${id}">`));
  }
  expect(body).not.toMatch(/\[TOC\]|no_toc|class="|data-node-id/);
});

test(`a depth saved in Preferences is stored, and the list and the export go that deep`, async () => {
  await app.sendMenuAction(`edit:preferences`);
  await page.locator(`#inline-toc-depth-select`).selectOption(`2`);
  await page.locator(`.preferences-btn--save`).click();

  await expect.poll(listed).toEqual([`First`]);
  expect(await storedSetting(`inlineTocDepth`)).toBe(2);
  expect(await exportedBody()).toContain(
    `<nav><h2>Table of contents</h2><ol><li><a href="#first">First</a></li></ol></nav>`,
  );

  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#inline-toc-depth-select`)).toHaveValue(`2`);
  await page.locator(`#inline-toc-depth-select`).selectOption(`4`);
  await page.locator(`.preferences-btn--save`).click();
  await expect.poll(listed).toEqual([`First`, `Inner`, `Deep`]);
  expect(await storedSetting(`inlineTocDepth`)).toBe(4);
});

test(`saved unticked, the lines are shown and exported as the text they are, and ticked they work again`, async () => {
  await app.sendMenuAction(`edit:preferences`);
  await page.locator(`#inline-toc`).setChecked(false);
  await page.locator(`.preferences-btn--save`).click();

  const editor = page.locator(`${SHOWN_DOCUMENT} .editor`);
  await expect(editor.locator(`.md-toc`)).toHaveCount(0);
  await expect(editor.locator(`.md-paragraph`)).toHaveText([`[TOC]`, `{:.no_toc}`, `after`]);
  expect(await storedSetting(`inlineToc`)).toBe(false);
  expect(await page.evaluate(() => window.editorAPI?.getContent())).toBe(`${DOCUMENT}\n`);

  const body = await exportedBody();
  expect(body).toContain(`<p>[TOC]</p>`);
  expect(body).toContain(`<p>{:.no_toc}</p>`);
  expect(body).not.toContain(`<nav>`);

  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#inline-toc`)).not.toBeChecked();
  await page.locator(`#inline-toc`).setChecked(true);
  await page.locator(`.preferences-btn--save`).click();
  await expect.poll(listed).toEqual([`First`, `Inner`, `Deep`]);
  expect(await storedSetting(`inlineToc`)).toBe(true);
  expect(await page.evaluate(() => window.editorAPI?.getContent())).toBe(`${DOCUMENT}\n`);
});

test(`Show document title saved ticked for the inline table of contents is stored, and the list and the export start with the title`, async () => {
  await app.sendMenuAction(`edit:preferences`);
  await page.locator(`#inline-toc-title`).setChecked(true);
  await page.locator(`.preferences-btn--save`).click();

  await expect.poll(listed).toEqual([`Title`, `First`, `Inner`, `Deep`]);
  expect(await storedSetting(`inlineTocTitle`)).toBe(true);
  expect(await exportedBody()).toContain(
    `<nav><h2>Table of contents</h2><ol><li><a href="#title">Title</a><ol>`,
  );

  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#inline-toc-title`)).toBeChecked();
  await page.locator(`.preferences-btn--cancel`).click();
});

test(`the heading text saved is stored and heads the list and the export, and saved unticked there is no heading`, async () => {
  const heading = page.locator(`${SHOWN_DOCUMENT} .editor .md-toc nav > h2`);
  await expect(heading).toHaveText(`Table of contents`);
  await expect.poll(sidebarListed).toEqual([`Title`, `First`, `Inner`, `Deep`, `Hidden`]);

  await app.sendMenuAction(`edit:preferences`);
  await page.locator(`#inline-toc-heading-text`).fill(`In this document`);
  await page.locator(`.preferences-btn--save`).click();

  await expect(heading).toHaveText(`In this document`);
  expect(await storedSetting(`inlineTocHeading`)).toBe(true);
  expect(await storedSetting(`inlineTocHeadingText`)).toBe(`In this document`);
  expect(await exportedBody()).toContain(`<nav><h2>In this document</h2><ol>`);
  await expect.poll(sidebarListed).toEqual([`Title`, `First`, `Inner`, `Deep`, `Hidden`]);
  expect(await page.evaluate(() => window.editorAPI?.getContent())).toBe(`${DOCUMENT}\n`);

  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#inline-toc-heading-text`)).toHaveValue(`In this document`);
  await page.locator(`#inline-toc-heading`).setChecked(false);
  await expect(page.locator(`#inline-toc-heading-text`)).toBeHidden();
  await page.locator(`.preferences-btn--save`).click();

  await expect(heading).toHaveCount(0);
  expect(await storedSetting(`inlineTocHeading`)).toBe(false);
  expect(await exportedBody()).toContain(`<nav><ol>`);

  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#inline-toc-heading`)).not.toBeChecked();
  await expect(page.locator(`#inline-toc-heading-text`)).toBeHidden();
  await page.locator(`.preferences-btn--cancel`).click();
});

test(`Show document title saved unticked for the sidebar is stored, and the sidebar lists the headings without the title`, async () => {
  await expect.poll(sidebarListed).toEqual([`Title`, `First`, `Inner`, `Deep`, `Hidden`]);

  await app.sendMenuAction(`edit:preferences`);
  await page.locator(`#toc-title`).setChecked(false);
  await page.locator(`.preferences-btn--save`).click();

  await expect.poll(sidebarListed).toEqual([`First`, `Inner`, `Deep`, `Hidden`]);
  expect(await storedSetting(`tocTitle`)).toBe(false);
  await expect.poll(listed).toEqual([`Title`, `First`, `Inner`, `Deep`]);

  await app.sendMenuAction(`edit:preferences`);
  await expect(page.locator(`#toc-title`)).not.toBeChecked();
  await page.locator(`#toc-title`).setChecked(true);
  await page.locator(`.preferences-btn--save`).click();
  await expect.poll(sidebarListed).toEqual([`Title`, `First`, `Inner`, `Deep`, `Hidden`]);
  expect(await storedSetting(`tocTitle`)).toBe(true);
});
