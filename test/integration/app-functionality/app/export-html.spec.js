/**
 * @fileoverview Integration test for File > Export > HTML.
 *
 * Exporting writes `<name>.html` next to the loaded markdown file, and no
 * stylesheet, asking nothing when there is no such HTML file yet. The HTML
 * declares utf-8 and uses the document's first heading as its title. It is
 * written from the syntax tree, with none of the editor's attributes or
 * classes, and each heading is a link to itself. Its CSS is in style
 * elements in the head, in this order: the editor's CSS for documents, the
 * CSS for highlighted code, for math and for charts, each only when the
 * document has such blocks, and the document's own CSS. A code block is
 * written highlighted, a math block as the math KaTeX makes of it, and a
 * mermaid block as the chart mermaid draws, with no style element in the
 * body. An image written with a relative path keeps that path. A `<video>`
 * or `<audio>` written without `controls` is saved without them and
 * exported with them. The export carries none of the marks on images,
 * video and audio that could not load. When the HTML file exists, a box
 * asks whether to replace it: Cancel writes nothing, Replace writes it.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  activeTabLabel,
  closeApp,
  launchApp,
  projectRoot,
} from '../../test-utils.js';

const fixturesDir = path.join(projectRoot, `test`, `fixtures`);
const markdownFile = path.join(fixturesDir, `lorem.md`);
const htmlFile = path.join(fixturesDir, `lorem.html`);
const cssFile = path.join(fixturesDir, `default.css`);
const imagesFile = path.join(fixturesDir, `images.md`);
const imagesHtmlFile = path.join(fixturesDir, `images.html`);

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  await fs.rm(htmlFile, { force: true });
  ({ app, page } = await launchApp([markdownFile]));
  await page.waitForSelector(`.editor [data-node-id]`);
});

test.afterAll(async () => {
  await closeApp(app);
  await fs.rm(htmlFile, { force: true });
  await fs.rm(cssFile, { force: true });
  await fs.rm(imagesHtmlFile, { force: true });
});

/**
 * @param {string} file
 * @returns {Promise<boolean>}
 */
async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens a markdown file in a tab of its own, as File > Load does.
 * @param {string} file
 */
async function openFile(file) {
  await page.evaluate(async (filePath) => {
    const api = window.pageToBackendBridge;
    if (!api) throw new Error(`pageToBackendBridge missing`);
    const result = await api.loadFilePath(filePath);
    if (result?.success) document.dispatchEvent(new CustomEvent(`file:loaded`, { detail: result }));
  }, file);
  await expect.poll(() => activeTabLabel(app)).toBe(path.basename(file));
}

/**
 * @returns {Promise<number>} How many message boxes have been shown.
 */
async function messageBoxCount() {
  return (await app.messageBoxes()).length;
}

/**
 * The CSS of each style element in the head of an HTML document, in order.
 * @param {string} html
 * @returns {string[]}
 */
function headStyles(html) {
  const head = html.slice(0, html.indexOf(`</head>`));
  return [...head.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]);
}

/**
 * An HTML document from its body on.
 * @param {string} html
 * @returns {string}
 */
function bodyOf(html) {
  return html.slice(html.indexOf(`<body>`));
}

/** The content of an HTML file that was there before the export. */
const OLD_EXPORT = `<p>an earlier export</p>`;

/**
 * A markdown file in the test's output folder, with an HTML file of the
 * same name already next to it.
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} name - The file name without its extension.
 */
async function documentWithExport(testInfo, name) {
  const markdown = testInfo.outputPath(`${name}.md`);
  const html = testInfo.outputPath(`${name}.html`);
  const css = testInfo.outputPath(`default.css`);
  await fs.copyFile(markdownFile, markdown);
  await fs.writeFile(html, OLD_EXPORT);
  return { markdown, html, css };
}

/**
 * The box that asks whether to replace an HTML file.
 * @param {string} fileName
 */
function replaceBox(fileName) {
  return {
    type: `warning`,
    title: `Export HTML`,
    message: `${fileName} already exists. Do you want to replace it?`,
    buttons: [`Replace`, `Cancel`],
    defaultId: 0,
    cancelId: 1,
  };
}

test(`export writes the HTML next to the markdown file, and no stylesheet`, async () => {
  // Record the path handed to the OS file browser instead of opening it.
  await app.recordRevealedItems();
  const shownBefore = await messageBoxCount();

  await app.sendMenuAction(`file:exportHtml`);

  await expect.poll(() => exists(htmlFile), { timeout: 5000 }).toBe(true);
  expect(await messageBoxCount()).toBe(shownBefore);

  const html = await fs.readFile(htmlFile, `utf-8`);
  expect(html.startsWith(`<!DOCTYPE html>`)).toBe(true);
  expect(html).toContain(`<meta charset="utf-8">`);
  expect(html).toContain(`<title>Lorem Ipsum</title>`);
  expect(html).not.toContain(`<link`);
  expect(html).toMatch(/<h([1-6]) id="lorem-ipsum"><a href="#lorem-ipsum">Lorem Ipsum<\/a><\/h\1>/);
  expect(html).toContain(`Main text`);
  expect(bodyOf(html)).not.toMatch(/data-node-id|contenteditable|class="|<style/);

  const styles = headStyles(html);
  expect(styles).toHaveLength(1);
  expect(styles[0]).toContain(`--page-max-width`);
  expect(styles[0]).not.toMatch(/\.editor|\.writing-view|\.md-|data-node-id/);
  expect(styles[0]).toContain(`:root { background-color: var(--color-bg-secondary); }`);
  expect(styles[0]).toContain(`box-shadow: var(--shadow-page);`);
  expect(styles[0]).toContain(`--shadow-page:`);
  expect(styles[0]).toContain(`body:scope { margin: var(--spacing-lg) auto; }`);

  const shownItem = await app.revealedItem();
  expect(shownItem).toBe(path.toNamespacedPath(await fs.realpath(htmlFile)));
  expect(await exists(cssFile)).toBe(false);
});

test(`export keeps the relative src of images`, async () => {
  await fs.rm(imagesHtmlFile, { force: true });
  await openFile(imagesFile);

  await app.sendMenuAction(`file:exportHtml`);

  await expect.poll(() => exists(imagesHtmlFile), { timeout: 5000 }).toBe(true);
  const html = await fs.readFile(imagesHtmlFile, `utf-8`);
  const sources = [...html.matchAll(/<img [^>]*src="([^"]*)"/g)].map((match) => match[1]);
  expect(sources).toEqual([`image.png`, `image.png`]);
});

test(`saving leaves the controls of video and audio out of the markdown, and the export writes them`, async ({}, testInfo) => {
  const markdown = testInfo.outputPath(`media.md`);
  const html = testInfo.outputPath(`media.html`);
  const written = await fs.readFile(path.join(fixturesDir, `media.md`), `utf-8`);
  await fs.writeFile(markdown, written);
  await openFile(markdown);
  await expect(page.locator(`${SHOWN_DOCUMENT} .editor`).locator(`video, audio`)).toHaveCount(5);

  const before = (await fs.stat(markdown)).mtimeMs;
  await app.sendMenuAction(`file:save`);
  await expect
    .poll(async () => (await fs.stat(markdown)).mtimeMs, { timeout: 5000 })
    .not.toBe(before);
  expect(await fs.readFile(markdown, `utf-8`)).not.toContain(`controls`);

  await app.sendMenuAction(`file:exportHtml`);
  await expect.poll(() => exists(html), { timeout: 5000 }).toBe(true);
  const tags = [...(await fs.readFile(html, `utf-8`)).matchAll(/<(?:video|audio)\b[^>]*>/g)].map(
    (match) => match[0],
  );
  expect(tags).toHaveLength(5);
  for (const tag of tags) expect(tag).toMatch(/\scontrols(?=[\s=>])/);
});

test(`export leaves out the marks on images, video and audio that could not load`, async ({}, testInfo) => {
  const markdown = testInfo.outputPath(`missing-files.md`);
  const html = testInfo.outputPath(`missing-files.html`);
  await fs.copyFile(path.join(fixturesDir, `missing-files.md`), markdown);
  await openFile(markdown);
  await expect(page.locator(`${SHOWN_DOCUMENT} .editor`).locator(`[data-load-failed]`)).toHaveCount(
    5,
  );

  await app.sendMenuAction(`file:exportHtml`);
  await expect.poll(() => exists(html), { timeout: 5000 }).toBe(true);
  expect(await fs.readFile(html, `utf-8`)).not.toContain(`data-load-failed`);
});

test(`export carries the document's CSS`, async ({}, testInfo) => {
  const markdown = testInfo.outputPath(`styled.md`);
  const html = testInfo.outputPath(`styled.html`);
  await fs.writeFile(
    markdown,
    `# Styled\n\n<style>\nh1 { color: rgb(1, 2, 3); }\n</style>\n\nText`,
  );
  await openFile(markdown);

  await app.sendMenuAction(`file:exportHtml`);
  await expect.poll(() => exists(html), { timeout: 5000 }).toBe(true);
  expect(await fs.readFile(html, `utf-8`)).toMatch(
    /<style>[^<]*h1 \{ color: rgb\(1, 2, 3\); \}[^<]*<\/style>/,
  );
});

test(`export writes highlighted code, math and charts, with the CSS of each in a style element of its own`, async ({}, testInfo) => {
  const markdown = testInfo.outputPath(`blocks.md`);
  const html = testInfo.outputPath(`blocks.html`);
  const chart = (/** @type {string} */ to) => `\`\`\`mermaid\ngraph TD\nA-->${to}\n\`\`\``;
  await fs.writeFile(
    markdown,
    [
      `# Blocks`,
      `<style>\nh1 { color: rgb(1, 2, 3); }\n</style>`,
      `\`\`\`js\nconst a = 1;\n\`\`\``,
      `\\[\nx^2\n\\]`,
      chart(`B`),
      chart(`C`),
    ].join(`\n\n`),
  );
  await openFile(markdown);

  await app.sendMenuAction(`file:exportHtml`);
  await expect.poll(() => exists(html), { timeout: 30000 }).toBe(true);
  const written = await fs.readFile(html, `utf-8`);

  const body = bodyOf(written);
  expect(body).toContain(`<span class="sh-keyword">const</span>`);
  expect(body).toContain(`class="katex-display"`);
  expect(body).toMatch(/<svg [^>]*\bid="chart-1"/);
  expect(body).toMatch(/<svg [^>]*\bid="chart-2"/);
  expect(body).not.toMatch(/<style|mermaid-\d|data-node-id|graph TD/);

  const styles = headStyles(written);
  expect(styles).toHaveLength(5);
  expect(styles[0]).toContain(`--page-max-width`);
  expect(styles[1]).toContain(`.sh-keyword`);
  expect(styles[2]).toContain(`.katex`);
  expect(styles[2]).not.toContain(`url(fonts/`);
  expect(styles[3]).toContain(`:is(#chart-1, #chart-2)`);
  expect(styles[4]).toContain(`h1 { color: rgb(1, 2, 3); }`);
});

test(`export asks before replacing an existing HTML file, and Cancel writes nothing`, async ({}, testInfo) => {
  const { markdown, html, css } = await documentWithExport(testInfo, `cancelled`);
  await openFile(markdown);
  const shownBefore = await messageBoxCount();
  await app.setMessageBoxResponse(1);

  await app.sendMenuAction(`file:exportHtml`);

  await expect.poll(messageBoxCount).toBe(shownBefore + 1);
  expect((await app.messageBoxes()).at(-1)).toMatchObject(replaceBox(`cancelled.html`));
  await page.waitForTimeout(500);
  expect(await fs.readFile(html, `utf-8`)).toBe(OLD_EXPORT);
  expect(await exists(css)).toBe(false);
});

test(`export replaces an existing HTML file when told to`, async ({}, testInfo) => {
  const { markdown, html, css } = await documentWithExport(testInfo, `replaced`);
  await openFile(markdown);
  const shownBefore = await messageBoxCount();
  await app.setMessageBoxResponse(0);

  await app.sendMenuAction(`file:exportHtml`);

  await expect.poll(messageBoxCount).toBe(shownBefore + 1);
  expect((await app.messageBoxes()).at(-1)).toMatchObject(replaceBox(`replaced.html`));
  await expect
    .poll(() => fs.readFile(html, `utf-8`), { timeout: 5000 })
    .toContain(`<title>Lorem Ipsum</title>`);
  expect(await exists(css)).toBe(false);
});
