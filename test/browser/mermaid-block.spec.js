/**
 * @fileoverview Browser tests for how mermaid code blocks render in the
 * writing view. A mermaid block the cursor is not on shows the diagram
 * mermaid draws of it, and a placeholder for source mermaid cannot draw;
 * the one the cursor is on shows its source, tagged mermaid; clicking a
 * diagram puts the cursor at the start of its block; a document without a
 * mermaid block does not load mermaid; and every mermaid block of a
 * document shows its diagram without a click, whether the document is
 * loaded before mermaid is or once it is.
 */

import { expect, test } from '@playwright/test';
import {
  clickInEditor,
  countDrawnMermaidRenders,
  DIAGRAMS,
  drawnMermaidRenders,
  loadContent,
  manyDiagrams,
  openServedPage,
  setWritingView,
  treeCursorTextAround,
} from '../integration/test-utils.js';

/** @type {import('@playwright/test').Page} */
let page;

/** @type {() => Promise<void>} */
let close;

test.beforeAll(async ({ browser }) => {
  ({ page, close } = await openServedPage(browser));
});

test.afterAll(async () => {
  await close();
});

/** The source of a diagram mermaid draws. */
const GRAPH = `graph TD; A-->B`;

test.describe(`Mermaid blocks in the writing view`, () => {
  test(`a document without a mermaid block does not load mermaid`, async ({ browser }) => {
    const served = await openServedPage(browser);
    await setWritingView(served.page);
    await loadContent(served.page, `\`\`\`js\nx\n\`\`\`\n\nafter`);

    const editor = served.page.locator(`#editor`);
    await clickInEditor(served.page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await expect(editor.locator(`.md-code-block code`)).toBeVisible();

    const loaded = await served.page.evaluate(() => ({
      scripts: [...document.scripts].filter((script) => script.src.includes(`mermaid`)).length,
      mermaid: `mermaid` in window,
    }));
    await served.close();
    expect(loaded).toEqual({ scripts: 0, mermaid: false });
  });

  test(`a mermaid block the cursor is not on shows the diagram mermaid draws of it`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\n${GRAPH}\n\`\`\`\n\nafter`);

    const editor = page.locator(`#editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));

    await expect(editor.locator(`.md-code-block .md-mermaid svg`)).toBeVisible();
    await expect(editor.locator(`.md-code-block .md-mermaid`)).toHaveAttribute(
      `contenteditable`,
      `false`,
    );
    await expect(editor.locator(`.md-code-block code`)).toHaveCount(0);
  });

  test(`clicking a diagram puts the cursor at the start of its block, which shows its source tagged mermaid`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\n${GRAPH}\n\`\`\`\n\nafter`);

    const editor = page.locator(`#editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    const diagram = editor.locator(`.md-code-block .md-mermaid svg`);
    await expect(diagram).toBeVisible();

    await clickInEditor(page, diagram);

    const block = editor.locator(`.md-code-block[data-has-focus]`);
    await expect(block.locator(`[data-lang].top`)).toHaveText(`mermaid`);
    await expect(block.locator(`code.md-content`)).toHaveText(`${GRAPH}\n`);
    await expect(editor.locator(`.md-mermaid`)).toHaveCount(0);
    expect(await treeCursorTextAround(page, 1, 5)).toEqual({
      type: `code-block`,
      before: ``,
      after: GRAPH.slice(0, 5),
    });
  });

  test(`source mermaid cannot draw shows the invalid Mermaid diagram placeholder`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\nnot a diagram\n\`\`\`\n\nafter`);

    const editor = page.locator(`#editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));

    await expect(editor.locator(`.md-code-block .md-mermaid`)).toHaveText(
      `invalid Mermaid diagram`,
    );
    await expect(editor.locator(`.md-code-block .md-mermaid svg`)).toHaveCount(0);
    expect(await page.locator(`body > [id^="dmermaid-"]`).count()).toBe(0);
  });

  test(`every mermaid block of a document loaded before mermaid is shows its diagram without a click, with one render of its blocks per diagram drawn`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const served = await openServedPage(browser);
    try {
      await setWritingView(served.page);
      expect(await served.page.evaluate(() => `mermaid` in window)).toBe(false);
      await countDrawnMermaidRenders(served.page);
      await loadContent(served.page, manyDiagrams(`Before`));
      await expect(served.page.locator(`#editor .md-mermaid svg`)).toHaveCount(DIAGRAMS, {
        timeout: 15_000,
      });
      expect(await drawnMermaidRenders(served.page)).toBeLessThanOrEqual(DIAGRAMS);
    } finally {
      await served.close();
    }
  });

  test(`every mermaid block of a document loaded once mermaid is ready shows its diagram without a click, with one render of its blocks per diagram drawn`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const served = await openServedPage(browser);
    try {
      await setWritingView(served.page);
      await loadContent(served.page, `start\n\n\`\`\`mermaid\n${GRAPH}\n\`\`\``);
      await expect(served.page.locator(`#editor .md-mermaid svg`)).toHaveCount(1);
      expect(await served.page.evaluate(() => `mermaid` in window)).toBe(true);
      await countDrawnMermaidRenders(served.page);
      await loadContent(served.page, manyDiagrams(`After`));
      await expect(served.page.locator(`#editor .md-mermaid svg`)).toHaveCount(DIAGRAMS, {
        timeout: 15_000,
      });
      expect(await drawnMermaidRenders(served.page)).toBeLessThanOrEqual(DIAGRAMS);
    } finally {
      await served.close();
    }
  });
});
