/**
 * @fileoverview Integration tests for a document's <style> blocks: their CSS
 * applies to the document, editing it in source view replaces the old
 * rules, it leaves the ToC sidebar in place, and each tab's CSS applies to
 * that tab only.
 */

import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  closeApp,
  defocusEditor,
  launchApp,
  loadContent,
  setSourceView,
  setWritingView,
} from '../../test-utils.js';

const STYLE_FIXTURE = [
  `# Styled Document`,
  ``,
  `<style>`,
  `.md-heading1 { color: rgb(255, 0, 0) !important; }`,
  `</style>`,
  ``,
  `Some body text.`,
].join(`\n`);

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

test.describe(`style element injection`, () => {
  test.beforeEach(async () => {
    await loadContent(page, STYLE_FIXTURE);
    await setWritingView(page);
    await defocusEditor(page);
    await page.waitForTimeout(200);
  });

  test(`editing the style block replaces the old rules`, async () => {
    await setSourceView(page);
    await page
      .locator(`#editor textarea`)
      .fill(STYLE_FIXTURE.replace(`rgb(255, 0, 0)`, `rgb(0, 0, 255)`));
    await setWritingView(page);
    await page.waitForTimeout(300);

    const headingColor = await page.evaluate(() => {
      const h = document.querySelector(`#editor .md-heading1`);
      return h ? getComputedStyle(h).color : undefined;
    });
    expect(headingColor).toBe(`rgb(0, 0, 255)`);

    const injected = await page.evaluate(() =>
      [...document.querySelectorAll(`[data-injected-style="true"]`)].map((s) => s.textContent),
    );
    expect(injected).toHaveLength(1);
    expect(injected[0]).not.toContain(`rgb(255, 0, 0)`);
  });

  test(`typing a new rule in source view and toggling back replaces the old rule`, async () => {
    await page.locator(`.toolbar-view-mode-toggle`).click();
    await page.locator(`#editor[data-view-mode="source"]`).waitFor();
    const textarea = page.locator(`#editor textarea`);
    await textarea.click();
    await textarea.evaluate((/** @type {HTMLTextAreaElement} */ el) => {
      const start = el.value.indexOf(`rgb(255, 0, 0)`);
      el.setSelectionRange(start, start + `rgb(255, 0, 0)`.length);
    });
    await page.keyboard.type(`rgb(0, 0, 255)`);
    await page.locator(`.toolbar-view-mode-toggle`).click();
    await page.locator(`#editor[data-view-mode="writing"]`).waitFor();
    await page.waitForTimeout(300);

    const headingColor = await page.evaluate(() => {
      const h = document.querySelector(`#editor .md-heading1`);
      return h ? getComputedStyle(h).color : undefined;
    });
    expect(headingColor).toBe(`rgb(0, 0, 255)`);

    const injected = await page.evaluate(() =>
      [...document.querySelectorAll(`[data-injected-style="true"]`)].map((s) => s.textContent),
    );
    expect(injected).toHaveLength(1);
    expect(injected[0]).not.toContain(`rgb(255, 0, 0)`);
  });

  test(`editing one of seven style blocks updates the one merged style element`, async () => {
    const blocks = [1, 2, 3, 4, 5, 6, 7].map(
      (i) => `<style>\n.md-heading1 { --s${i}: old${i}; }\n</style>`,
    );
    const markdown = [`# Styled Document`, ...blocks, `Some body text.`].join(`\n\n`);
    await loadContent(page, markdown);

    await setSourceView(page);
    await page.locator(`#editor textarea`).fill(markdown.replace(`old4`, `new4`));
    await setWritingView(page);
    await page.waitForTimeout(300);

    const values = await page.evaluate(() => {
      const h = document.querySelector(`#editor .md-heading1`);
      if (!h) return [];
      const style = getComputedStyle(h);
      return [1, 2, 3, 4, 5, 6, 7].map((i) => style.getPropertyValue(`--s${i}`).trim());
    });
    expect(values).toEqual([`old1`, `old2`, `old3`, `new4`, `old5`, `old6`, `old7`]);

    const injected = await page.evaluate(() =>
      [...document.querySelectorAll(`[data-injected-style="true"]`)].map((s) => s.textContent),
    );
    expect(injected).toHaveLength(1);
    expect(injected.join(``)).not.toContain(`old4`);
  });
});

/**
 * A document style with CSS that contains unscoped rules (e.g. `img { … }`,
 * `figure { … }`) leaves the Table of Contents sidebar in place.
 */
test.describe(`style injection does not wreck the ToC sidebar`, () => {
  const REAL_WORLD_STYLE_DOC = [
    `# Chapter One`,
    ``,
    `## Section A`,
    ``,
    `Some text.`,
    ``,
    `## Section B`,
    ``,
    `More text.`,
    ``,
    `<style>`,
    `  html body, html body {`,
    `    @media only screen and (min-width: 1000px) {`,
    `      #nav-menu {`,
    `        position: fixed;`,
    `        top: 0;`,
    `        bottom: 0;`,
    `        left: 0;`,
    `        width: 25%;`,
    `        padding: 1em 0;`,
    `        overflow: scroll;`,
    `        background: white;`,
    `        & + div {`,
    `          position: fixed;`,
    `          top: 0;`,
    `          bottom: 0;`,
    `          left: 25%;`,
    `          right: 0;`,
    `          padding: 3em;`,
    `          overflow: auto;`,
    `        }`,
    `        #nav-toc-title {`,
    `          display: none;`,
    `        }`,
    `        ul, ol {`,
    `          padding-left: 1.25em;`,
    `        }`,
    `      }`,
    `    }`,
    `  }`,
    `  html body div.markdown-body h1:has(a) {`,
    `    display:none;`,
    `  }`,
    `  html body div.markdown-body h1:not(:has(a)) {`,
    `    font-size:2.5em;`,
    `  }`,
    `  img {`,
    `    max-width: 100%;`,
    `    margin: 0;`,
    `    border: 1px solid black;`,
    `  }`,
    `  figure {`,
    `    & img {`,
    `      margin-bottom: -1.5em;`,
    `    }`,
    `    & figcaption {`,
    `      margin: 0;`,
    `      padding: 0;`,
    `      size: 80%;`,
    `      font-style: italic;`,
    `      text-align: right;`,
    `    }`,
    `  }`,
    `  div.highlight pre.highlight span {`,
    `    &.c, &.c1, &.cd, &.cm {`,
    `      color: #137100!important;`,
    `    }`,
    `    &.err {`,
    `      color: inherit;`,
    `      background: inherit;`,
    `    }`,
    `  }`,
    `</style>`,
  ].join(`\n`);

  const UNSTYLED_DOC = REAL_WORLD_STYLE_DOC.slice(0, REAL_WORLD_STYLE_DOC.indexOf(`<style>`));

  test(`ToC sidebar stays in place with the document's style applied`, async () => {
    // Capture ToC state for the document without its style block.
    await loadContent(page, UNSTYLED_DOC);
    await setWritingView(page);
    await defocusEditor(page);
    await page.waitForTimeout(200);
    const tocBefore = await page.evaluate(() => {
      const sidebar = document.querySelector(`#toc-sidebar`);
      const links = sidebar?.querySelectorAll(`.toc-link`);
      const nav = sidebar?.querySelector(`.toc-nav`);
      return {
        sidebarExists: !!sidebar,
        sidebarVisible: sidebar ? getComputedStyle(sidebar).display !== `none` : false,
        sidebarWidth: sidebar?.getBoundingClientRect().width ?? 0,
        linkCount: links?.length ?? 0,
        navHTML: nav?.innerHTML.substring(0, 500) ?? ``,
      };
    });

    // Load the document with its style block.
    await loadContent(page, REAL_WORLD_STYLE_DOC);
    await defocusEditor(page);
    await page.waitForTimeout(500);
    expect(
      await page.evaluate(() => document.querySelectorAll(`[data-injected-style="true"]`).length),
    ).toBe(1);

    // Capture ToC state with the style applied.
    const tocAfter = await page.evaluate(() => {
      const sidebar = document.querySelector(`#toc-sidebar`);
      const links = sidebar?.querySelectorAll(`.toc-link`);
      const nav = sidebar?.querySelector(`.toc-nav`);
      const title = sidebar?.querySelector(`.toc-title`);
      return {
        sidebarExists: !!sidebar,
        sidebarVisible: sidebar ? getComputedStyle(sidebar).display !== `none` : false,
        sidebarWidth: sidebar?.getBoundingClientRect().width ?? 0,
        sidebarHeight: sidebar?.getBoundingClientRect().height ?? 0,
        linkCount: links?.length ?? 0,
        navHTML: nav?.innerHTML.substring(0, 500) ?? ``,
        titleVisible: title ? getComputedStyle(title).display !== `none` : false,
        titleText: title?.textContent ?? ``,
      };
    });

    // The sidebar must still be visible.
    expect(tocAfter.sidebarExists).toBe(true);
    expect(tocAfter.sidebarVisible).toBe(true);
    expect(tocAfter.sidebarWidth).toBeGreaterThan(0);
    expect(tocAfter.sidebarHeight).toBeGreaterThan(0);

    // The ToC links must still be there (Chapter One, Section A, Section B).
    expect(tocAfter.linkCount).toBe(tocBefore.linkCount);
    expect(tocAfter.linkCount).toBeGreaterThanOrEqual(3);

    // The title must still be visible.
    expect(tocAfter.titleVisible).toBe(true);
  });
});

/**
 * The colour of the first heading on a page.
 * @param {import('@playwright/test').Page} on
 * @returns {Promise<string | undefined>}
 */
function headingColor(on) {
  return on.evaluate(() => {
    const h = document.querySelector(`#editor .md-heading1`);
    return h ? getComputedStyle(h).color : undefined;
  });
}

test.describe(`documents opened at startup`, () => {
  test(`a document opened at startup is styled`, async ({}, testInfo) => {
    test.setTimeout(30_000);
    const file = testInfo.outputPath(`styled.md`);
    await fs.writeFile(file, STYLE_FIXTURE);

    await closeApp(app);
    const opened = await launchApp([file]);
    try {
      await opened.page.waitForSelector(`#editor .md-heading1`);
      await expect.poll(() => headingColor(opened.page)).toBe(`rgb(255, 0, 0)`);
    } finally {
      await closeApp(opened.app);
      ({ app, page } = await launchApp());
    }
  });
});

test.describe(`document style blocks apply to their own document only, and win`, () => {
  test(`a plain element rule in the document beats the app's own heading rules`, async () => {
    await loadContent(
      page,
      `# Heading\n\n<style>\nh1 { font-size: 10px; border-bottom-width: 0px; }\n</style>`,
    );
    await setWritingView(page);
    await defocusEditor(page);

    const heading = await page.evaluate(() => {
      const h = /** @type {any} */ (window).__editor.container.querySelector(`h1`);
      const style = getComputedStyle(h);
      return { fontSize: style.fontSize, borderBottomWidth: style.borderBottomWidth };
    });
    expect(heading).toEqual({ fontSize: `10px`, borderBottomWidth: `0px` });
  });

  test(`a nested rule in a style block applies to the document's elements`, async () => {
    await loadContent(
      page,
      [
        `# A universal trim solution`,
        ``,
        `<style>`,
        `  img {`,
        `    &.bordered { `,
        `      max-height: 250px;`,
        `      border: 1px solid #444;`,
        `      padding: 1em;`,
        `    }`,
        `  }`,
        `</style>`,
        ``,
        `<img class="bordered" src="image.png">`,
      ].join(`\n`),
    );
    await setWritingView(page);
    await defocusEditor(page);

    const image = await page.evaluate(() => {
      const img = /** @type {any} */ (window).__editor.container.querySelector(`img.bordered`);
      if (!img) return null;
      const style = getComputedStyle(img);
      return {
        maxHeight: style.maxHeight,
        border: `${style.borderTopWidth} ${style.borderTopStyle}`,
      };
    });
    expect(image).toEqual({ maxHeight: `250px`, border: `1px solid` });
  });

  test(`each tab's style blocks apply to that tab and not to the other`, async () => {
    await loadContent(page, `# One\n\n<style>\nimg { --tab: one; }\n</style>\n\n![a](a.png)`);
    await setWritingView(page);

    await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
    await page.waitForTimeout(300);
    await page.evaluate(() =>
      window.editorAPI?.setContent(
        `# Two\n\n<style>\nimg { --tab: two; }\n</style>\n\n![b](b.png)`,
      ),
    );
    await page.waitForFunction(() =>
      /** @type {any} */ (window).__editor.container.querySelector(`img`),
    );

    const tabValue = () =>
      page.evaluate(() => {
        const img = /** @type {any} */ (window).__editor.container.querySelector(`img`);
        return getComputedStyle(img).getPropertyValue(`--tab`).trim();
      });
    expect(await tabValue()).toBe(`two`);

    await page.locator(`#tab-bar .tab-button`).first().click();
    await page.waitForTimeout(300);
    expect(await tabValue()).toBe(`one`);
  });
});
