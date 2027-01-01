/**
 * @fileoverview Browser tests for a table of contents written in a
 * document, in the writing view. Each way of writing one makes a block
 * that shows a list of links to the document's headings while the cursor is
 * not on it, and the text it is written as while the cursor is on it. The
 * list is numbered, follows the headings as they change, leaves out a
 * heading with a `{:.no_toc}` line under it, goes as deep as the Inline ToC
 * depth setting says, and starts with the document's title only with the
 * Show document title setting on. Typing one of the ways makes the block, and editing its
 * text into something else makes it a paragraph again. Ctrl-clicking a
 * link, or Cmd-clicking it on macOS, puts the cursor in the heading it
 * links to. With the Enable inline table of contents setting off, what is
 * written is shown as the text it is.
 */

import { expect, test } from '@playwright/test';
import {
  MOD,
  clickInEditor,
  loadContent,
  openServedPage,
  setWritingView,
  typeText,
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

/** The ways a table of contents is written. */
const SOURCES = [`[TOC]`, `[[_TOC_]]`, `{{ .TableOfContents }}`, `* TOC\n{:toc}`, `1. TOC\n{:toc}`];

/**
 * The document's markdown.
 * @returns {Promise<string>}
 */
function markdown() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}

/**
 * The text of each link the table of contents blocks show.
 * @returns {Promise<string[]>}
 */
function listed() {
  return page.locator(`.editor .md-toc nav a`).allTextContents();
}

/**
 * Loads a document in the writing view and puts the cursor in its
 * paragraph "after", so that it is on no other block.
 * @param {string} content - Markdown with a paragraph "after" in it.
 */
async function loadWithCursorAfter(content) {
  await setWritingView(page);
  await loadContent(page, content);
  await clickInEditor(page, page.locator(`.editor .md-paragraph`, { hasText: `after` }));
}

/**
 * Puts the cursor at the end of the document's first block of a type.
 * @param {string} type
 */
async function cursorAtEndOf(type) {
  await page.evaluate((nodeType) => {
    const node = /** @type {any} */ (window).__editor.syntaxTree.children.find(
      (/** @type {any} */ child) => child.type === nodeType,
    );
    window.editorAPI?.placeCursorAtNode(node.id, node.content.length);
  }, type);
}

/**
 * Applies settings as saving the Preferences dialog does.
 * @param {Record<string, unknown>} changed
 */
async function applySettings(changed) {
  await page.evaluate((settings) => {
    Object.assign(/** @type {any} */ (window).__editor.settings, settings);
    document.dispatchEvent(new CustomEvent(`settings:changed`));
  }, changed);
}

test.describe(`A table of contents written in a document`, () => {
  for (const source of SOURCES) {
    test(`${JSON.stringify(source)} shows a list of links to the headings`, async () => {
      await loadWithCursorAfter(`${source}\n\n## One\n\n### Two\n\nafter`);

      const editor = page.locator(`.editor`);
      const links = editor.locator(`.md-toc nav a`);
      await expect(links).toHaveText([`One`, `Two`]);
      expect(await links.evaluateAll((all) => all.map((a) => a.getAttribute(`href`)))).toEqual([
        `#one`,
        `#two`,
      ]);
      await expect(editor.locator(`.md-toc nav > ol > li > ol > li`)).toHaveText(`Two`);
      await expect(editor.locator(`.md-toc`)).not.toContainText(source.split(`\n`)[0]);
      expect(await markdown()).toBe(`${source}\n\n## One\n\n### Two\n\nafter\n`);
    });

    test(`${JSON.stringify(source)} shows the text it is written as while the cursor is on it`, async () => {
      await loadWithCursorAfter(`${source}\n\n## One\n\nafter`);

      const editor = page.locator(`.editor`);
      await clickInEditor(page, editor.locator(`.md-toc nav`));

      const focused = editor.locator(`.md-toc[data-has-focus]`);
      await expect(focused).toHaveCount(1);
      expect(await focused.evaluate((el) => el.textContent)).toBe(source);
      await expect(editor.locator(`.md-toc nav`)).toHaveCount(0);

      await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
      await expect(editor.locator(`.md-toc nav a`)).toHaveText([`One`]);
    });
  }

  test(`the list follows a heading as it is edited, changes level, is added and is removed`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n## Old\n\nafter`);
    const editor = page.locator(`.editor`);

    await clickInEditor(page, editor.locator(`h2[data-node-id]`));
    await typeText(page, `X`);
    const heading = (await editor.locator(`h2[data-node-id]`).textContent()) ?? ``;
    expect(heading).toContain(`X`);
    await expect.poll(listed).toEqual([heading]);

    /** @param {string} type */
    const changeHeadingTo = (type) =>
      page.evaluate((to) => /** @type {any} */ (window).__editor.changeElementType(to), type);
    await changeHeadingTo(`heading4`);
    await expect.poll(listed).toEqual([]);
    await changeHeadingTo(`heading2`);
    await expect.poll(listed).toEqual([heading]);

    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await page.keyboard.press(`Enter`);
    await typeText(page, `## New`);
    await expect.poll(listed).toEqual([heading, `New`]);

    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(listed).not.toContain(`New`);
  });

  test(`a heading with a {:.no_toc} line under it is left out`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n## Skipped\n{:.no_toc}\n\n## Listed\n\nafter`);

    await expect.poll(listed).toEqual([`Listed`]);
    await expect(page.locator(`.editor h2[data-node-id]`)).toHaveText([`Skipped`, `Listed`]);
    expect(await markdown()).toBe(`[TOC]\n\n## Skipped\n{:.no_toc}\n\n## Listed\n\nafter\n`);
  });

  test(`typing [TOC] in a paragraph makes a table of contents block`, async () => {
    await loadWithCursorAfter(`## Heading\n\nafter`);
    const editor = page.locator(`.editor`);

    await page.keyboard.press(`Enter`);
    await typeText(page, `[TOC]`);
    await expect(editor.locator(`.md-toc[data-has-focus]`)).toHaveText(`[TOC]`);
    expect(await markdown()).toBe(`## Heading\n\nafter\n\n[TOC]\n`);

    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await expect.poll(listed).toEqual([`Heading`]);
  });

  test(`typing {:toc} under a list item that is a list of its own makes the two a table of contents block`, async () => {
    await loadWithCursorAfter(`## Heading\n\n- TOC\n\nafter`);
    const editor = page.locator(`.editor`);

    await cursorAtEndOf(`paragraph`);
    for (let i = 0; i < `after`.length; i++) await page.keyboard.press(`Backspace`);
    await typeText(page, `{:toc}`);

    expect(await markdown()).toBe(`## Heading\n\n- TOC\n{:toc}\n`);
    const focused = editor.locator(`.md-toc[data-has-focus]`);
    expect(await focused.evaluate((el) => el.textContent)).toBe(`- TOC\n{:toc}`);
    await expect(editor.locator(`li`)).toHaveCount(0);

    await clickInEditor(page, editor.locator(`h2`));
    await expect.poll(listed).toEqual([`Heading`]);
  });

  test(`typing {:.no_toc} under a heading takes that heading out of the list`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n## Skipped\n\nafter\n\n## Listed`);
    await expect.poll(listed).toEqual([`Skipped`, `Listed`]);

    await cursorAtEndOf(`paragraph`);
    for (let i = 0; i < `after`.length; i++) await page.keyboard.press(`Backspace`);
    await typeText(page, `{:.no_toc}`);

    expect(await markdown()).toBe(`[TOC]\n\n## Skipped\n{:.no_toc}\n\n## Listed\n`);
    await expect.poll(listed).toEqual([`Listed`]);
  });

  test(`editing a block's text into something else makes it a paragraph, and back makes it the block again`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n## Heading\n\nafter`);
    const editor = page.locator(`.editor`);

    await cursorAtEndOf(`toc`);
    await typeText(page, `x`);
    await expect(editor.locator(`.md-toc`)).toHaveCount(0);
    await expect(editor.locator(`.md-paragraph`).first()).toHaveText(`[TOC]x`);

    await page.keyboard.press(`Backspace`);
    await expect(editor.locator(`.md-toc[data-has-focus]`)).toHaveText(`[TOC]`);
  });

  test(`an edit that breaks a block written on two lines keeps both lines`, async () => {
    await loadWithCursorAfter(`- TOC\n{:toc}\n\n## Heading\n\nafter`);
    const editor = page.locator(`.editor`);

    await cursorAtEndOf(`toc`);
    await page.keyboard.press(`Backspace`);
    expect(await markdown()).toBe(`- TOC\n{:toc\n\n## Heading\n\nafter\n`);
    await expect(editor.locator(`.md-toc`)).toHaveCount(0);
    await expect(editor.locator(`li`)).toHaveText(`TOC`);

    await typeText(page, `}`);
    expect(await markdown()).toBe(`- TOC\n{:toc}\n\n## Heading\n\nafter\n`);
    await expect(editor.locator(`.md-toc[data-has-focus]`)).toHaveCount(1);
  });

  test(`Enter at the start of a block puts an empty paragraph above it`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n## Heading\n\nafter`);

    await page.evaluate(() => {
      const [toc] = /** @type {any} */ (window).__editor.syntaxTree.children;
      window.editorAPI?.placeCursorAtNode(toc.id, 0);
    });
    await page.keyboard.press(`Enter`);

    expect(await markdown()).toBe(`\n\n[TOC]\n\n## Heading\n\nafter\n`);
    await expect(page.locator(`.editor .md-toc`)).toHaveCount(1);
  });

  test(`clicking a link with Ctrl, or Cmd on macOS, puts the cursor in the heading it links to`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n## First\n\n## Second\n\nafter`);
    const editor = page.locator(`.editor`);
    const second = editor.locator(`h2`, { hasText: `Second` });

    await page.keyboard.down(MOD);
    await clickInEditor(page, editor.locator(`.md-toc nav a`, { hasText: `Second` }));
    await page.keyboard.up(MOD);

    await expect
      .poll(() => page.evaluate(() => /** @type {any} */ (window).__editorCursorNodeId))
      .toBe(await second.getAttribute(`data-node-id`));
    await expect(editor.locator(`.md-toc nav a`)).toHaveText([`First`, `Second`]);
    expect(page.url()).not.toContain(`#`);
  });

  test(`the list goes as deep as the Inline ToC depth setting says`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n# One\n\n## Two\n\n### Three\n\n#### Four\n\nafter`);
    await expect.poll(listed).toEqual([`Two`, `Three`]);

    try {
      await applySettings({ inlineTocDepth: 2 });
      await expect.poll(listed).toEqual([`Two`]);
      await applySettings({ inlineTocDepth: 6 });
      await expect.poll(listed).toEqual([`Two`, `Three`, `Four`]);
    } finally {
      await applySettings({ inlineTocDepth: 3 });
    }
    await expect.poll(listed).toEqual([`Two`, `Three`]);
  });

  test(`the list starts with the document's title only with Show document title on`, async () => {
    await loadWithCursorAfter(`[TOC]\n\n# Title\n\n## Two\n\n# Other\n\nafter`);
    await expect.poll(listed).toEqual([`Two`, `Other`]);

    try {
      await applySettings({ inlineTocTitle: true });
      await expect.poll(listed).toEqual([`Title`, `Two`, `Other`]);
    } finally {
      await applySettings({ inlineTocTitle: false });
    }
    await expect.poll(listed).toEqual([`Two`, `Other`]);
  });

  test(`the list is under a level 2 heading with the text of the settings, which is no heading of the document`, async () => {
    const content = `[TOC]\n\n## One\n\n### Two\n\nafter`;
    await loadWithCursorAfter(content);
    const editor = page.locator(`.editor`);
    const heading = editor.locator(`.md-toc nav > h2`);

    await expect(heading).toHaveText(`Table of contents`);
    await expect(editor.locator(`.md-toc nav > h2 + ol`)).toHaveCount(1);
    await expect.poll(listed).toEqual([`One`, `Two`]);
    await expect(page.locator(`.toc-sidebar .toc-link`)).toHaveText([`One`, `Two`]);
    expect(await markdown()).toBe(`${content}\n`);

    await page.evaluate(() => document.body.classList.add(`with-section-numbering`));
    try {
      expect(
        await heading.evaluate((h2) => {
          const before = getComputedStyle(h2, `::before`);
          return [before.content, before.counterIncrement, getComputedStyle(h2).counterReset];
        }),
      ).toEqual([`none`, `none`, `none`]);
    } finally {
      await page.evaluate(() => document.body.classList.remove(`with-section-numbering`));
    }

    try {
      await applySettings({ inlineTocHeadingText: `Contents <here>` });
      await expect(heading).toHaveText(`Contents <here>`);
      await applySettings({ inlineTocHeading: false });
      await expect(heading).toHaveCount(0);
      await expect.poll(listed).toEqual([`One`, `Two`]);
    } finally {
      await applySettings({ inlineTocHeading: true, inlineTocHeadingText: `Table of contents` });
    }
    await expect(heading).toHaveText(`Table of contents`);
    expect(await markdown()).toBe(`${content}\n`);
  });

  test(`with Enable inline table of contents off, what is written is shown as the text it is`, async () => {
    const content = `[TOC]\n\n- TOC\n{:toc}\n\n## Skipped\n{:.no_toc}\n\nafter`;
    await loadWithCursorAfter(content);
    const editor = page.locator(`.editor`);
    await expect(editor.locator(`.md-toc`)).toHaveCount(2);

    try {
      await applySettings({ inlineToc: false });
      await expect(editor.locator(`.md-toc`)).toHaveCount(0);
      await expect(editor.locator(`.md-paragraph`)).toHaveText([
        `[TOC]`,
        `{:toc}`,
        `{:.no_toc}`,
        `after`,
      ]);
      await expect(editor.locator(`li`)).toHaveText(`TOC`);
      expect(await markdown()).toBe(`${content}\n`);
    } finally {
      await applySettings({ inlineToc: true });
    }
    await expect(editor.locator(`.md-toc`)).toHaveCount(2);
    expect(await markdown()).toBe(`${content}\n`);
  });
});
