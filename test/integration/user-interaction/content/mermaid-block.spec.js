/**
 * @fileoverview Integration test for mermaid blocks in the app: the app
 * serves mermaid from the bundle it unpacked, byte for byte the npm
 * package's, and a mermaid block the cursor is not on shows the diagram
 * mermaid draws of it, also in docs/features.md opened at startup, where
 * the page's `<base>` is the document's folder; an arrow key that moves the
 * cursor onto a mermaid block puts the cursor in it, at its start when
 * moving down and at its end when moving up, and it shows its source; and
 * every mermaid block of a document shows its diagram without a click,
 * whether the document is loaded before the window that draws diagrams is
 * open or once it has drawn one.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  clickInEditor,
  closeApp,
  countDrawnMermaidRenders,
  DIAGRAMS,
  drawnMermaidRenders,
  launchApp,
  loadContent,
  manyDiagrams,
  setWritingView,
  treeCursorTextAround,
  windowsBesideDocuments,
} from '../../test-utils.js';

const root = join(dirname(fileURLToPath(import.meta.url)), `..`, `..`, `..`, `..`);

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
 * Waits until the first mermaid block's diagram shows: its box is visible
 * and holds the SVG mermaid drew, in the box's shadow root.
 * @param {import('@playwright/test').Page} on
 */
async function expectDiagramDrawn(on) {
  await expect(on.locator(`.editor .md-code-block .md-mermaid`)).toBeVisible();
  await expect
    .poll(() =>
      on.evaluate(
        () =>
          !!document
            .querySelector(`.editor .md-code-block .md-mermaid`)
            ?.shadowRoot?.querySelector(`svg`),
      ),
    )
    .toBe(true);
}

/**
 * How many mermaid blocks of the editor show the SVG mermaid drew, in their
 * diagram's shadow root.
 * @param {import('@playwright/test').Page} on
 * @returns {Promise<number>}
 */
function drawnDiagrams(on) {
  return on.evaluate(
    () =>
      [...document.querySelectorAll(`.editor .md-code-block .md-mermaid`)].filter((box) =>
        box.shadowRoot?.querySelector(`svg`),
      ).length,
  );
}

test.describe(`Mermaid blocks in the app`, () => {
  test(`a mermaid block shows its diagram, drawn with the bundle the app unpacked`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\ngraph TD; A-->B\n\`\`\`\n\nafter`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await expectDiagramDrawn(page);

    const served = await page.evaluate(async () => {
      const bytes = await (await fetch(`../lib/mermaid/mermaid.min.js`)).arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest(`SHA-256`, bytes));
      return [...digest].map((byte) => byte.toString(16).padStart(2, `0`)).join(``);
    });
    const bundle = readFileSync(join(root, `node_modules`, `mermaid`, `dist`, `mermaid.min.js`));
    expect(served).toBe(createHash(`sha256`).update(bundle).digest(`hex`));
  });

  test(`math in a mermaid label is drawn with the app's KaTeX`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\ngraph TD; A["$$x^2$$"]-->B\n\`\`\`\n\nafter`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await expectDiagramDrawn(page);

    const math = await page.evaluate(
      () =>
        document
          .querySelector(`.editor .md-code-block .md-mermaid`)
          ?.shadowRoot?.querySelector(`svg math msup`)?.textContent,
    );
    expect(math).toBe(`x2`);
  });

  /**
   * Loads a document of a paragraph, a mermaid block and a paragraph, waits
   * for the diagram, puts the caret in the paragraph holding `start`,
   * presses `key`, and expects the cursor in the mermaid block with
   * `before` just before it and `after` just after it, and the block
   * showing its source.
   * @param {string} start
   * @param {string} key
   * @param {string} before
   * @param {string} after
   */
  async function expectArrowIntoMermaid(start, key, before, after) {
    await setWritingView(page);
    await loadContent(page, `before\n\n\`\`\`mermaid\ngraph TD; A-->B\n\`\`\`\n\nafter`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await expectDiagramDrawn(page);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: start }));

    await page.keyboard.press(key);

    await expect
      .poll(() => treeCursorTextAround(page, before.length, after.length))
      .toEqual({ type: `code-block`, before, after });
    await expect(editor.locator(`.md-code-block .md-mermaid`)).toHaveCount(0);
  }

  test(`Down on the line above a mermaid block puts the cursor at the block's start, and shows its source`, async () => {
    await expectArrowIntoMermaid(`before`, `ArrowDown`, ``, `gra`);
  });

  test(`Up on the line below a mermaid block puts the cursor at the block's end, and shows its source`, async () => {
    await expectArrowIntoMermaid(`after`, `ArrowUp`, `->B`, ``);
  });

  test(`the mermaid example in docs/features.md, opened at startup, shows its diagram`, async () => {
    test.setTimeout(30_000);
    await closeApp(app);
    ({ app, page } = await launchApp([join(root, `docs`, `features.md`)]));
    await page.waitForFunction(() =>
      (window.editorAPI?.getContent() ?? ``).includes(`flowchart LR`),
    );
    await setWritingView(page);

    const editor = page.locator(`.editor`);
    await editor
      .locator(`[data-node-id]`, { hasText: `You should be able to show charts.` })
      .first()
      .scrollIntoViewIfNeeded();
    await expectDiagramDrawn(page);
  });

  test(`every mermaid block of a document loaded before the window that draws diagrams is open shows its diagram without a click, with one render of its blocks per diagram drawn`, async () => {
    test.setTimeout(60_000);
    await closeApp(app);
    ({ app, page } = await launchApp());
    await setWritingView(page);
    expect(await windowsBesideDocuments(app)).toBe(1);
    await countDrawnMermaidRenders(page);
    await loadContent(page, manyDiagrams(`Before`));
    await expect.poll(() => drawnDiagrams(page), { timeout: 30_000 }).toBe(DIAGRAMS);
    expect(await drawnMermaidRenders(page)).toBeLessThanOrEqual(DIAGRAMS);
  });

  test(`every mermaid block of a document loaded once the window that draws diagrams has drawn one shows its diagram without a click, with one render of its blocks per diagram drawn`, async () => {
    test.setTimeout(60_000);
    await setWritingView(page);
    await loadContent(page, `start\n\n\`\`\`mermaid\ngraph TD; Ready-->Drawn\n\`\`\``);
    await expect.poll(() => drawnDiagrams(page)).toBe(1);
    expect(await windowsBesideDocuments(app)).toBe(2);
    await countDrawnMermaidRenders(page);
    await loadContent(page, manyDiagrams(`After`));
    await expect.poll(() => drawnDiagrams(page), { timeout: 30_000 }).toBe(DIAGRAMS);
    expect(await drawnMermaidRenders(page)).toBeLessThanOrEqual(DIAGRAMS);
  });

  test(`two diagrams asked for at once before the window that draws diagrams is open are both drawn`, async () => {
    test.setTimeout(30_000);
    await closeApp(app);
    ({ app, page } = await launchApp());
    await page.waitForFunction(() => !!window.pageToBackendBridge?.drawMermaid);
    expect(await windowsBesideDocuments(app)).toBe(1);

    const drawn = await page.evaluate(() => {
      const draw = (/** @type {string} */ source) =>
        Promise.race([
          /** @type {any} */ (window).pageToBackendBridge.drawMermaid(source),
          new Promise((resolve) =>
            setTimeout(() => resolve({ error: `no answer in 15 seconds` }), 15_000),
          ),
        ]);
      return Promise.all([draw(`graph TD; First-->Drawn`), draw(`graph TD; Second-->Drawn`)]);
    });

    expect(drawn.map((/** @type {any} */ result) => result.error ?? typeof result.svg)).toEqual([
      `string`,
      `string`,
    ]);
  });
});
