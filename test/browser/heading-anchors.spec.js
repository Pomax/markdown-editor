/**
 * @fileoverview Browser tests for how headings render in the writing view.
 * A heading is a link to itself, as the HTML export writes it: the heading
 * has an id made of its text, and holds one anchor that links to that id
 * and holds the heading's content. The ids follow the headings as they
 * change. The anchor is no link to edit: clicking a heading puts the caret
 * in it, typing goes where the caret is, and the pointer over it is the
 * text cursor.
 */

import { expect, test } from '@playwright/test';
import {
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

/**
 * Each heading of the document as the writing view renders it: its tag, its
 * id, what its anchor links to, how many child nodes it has beside that
 * anchor, and its text.
 * @returns {Promise<string[][]>}
 */
function renderedHeadings() {
  return page.evaluate(() =>
    [...document.querySelectorAll(`.editor :is(h1, h2, h3, h4, h5, h6)`)].map((heading) => {
      const anchor = heading.querySelector(`:scope > a`);
      return [
        heading.tagName,
        heading.id,
        anchor?.getAttribute(`href`) ?? ``,
        String(heading.childNodes.length - (anchor ? 1 : 0)),
        anchor?.textContent ?? ``,
      ];
    }),
  );
}

/**
 * The document's markdown.
 * @returns {Promise<string>}
 */
function markdown() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}

/**
 * Puts the cursor at an offset into the content of the document's first
 * heading.
 * @param {number} offset
 */
async function cursorInFirstHeading(offset) {
  await page.evaluate((at) => {
    const heading = /** @type {any} */ (window).__editor.syntaxTree.children.find(
      (/** @type {any} */ node) => node.type.startsWith(`heading`),
    );
    window.editorAPI?.placeCursorAtNode(heading.id, at);
  }, offset);
}

test.describe(`Headings in the writing view`, () => {
  test(`each heading has the id the export gives it, and holds one anchor that links to it`, async () => {
    await setWritingView(page);
    await loadContent(page, `# Title\n\n## Same\n\n## Same\n\n> ### In a *quote*\n\nafter`);
    await clickInEditor(page, page.locator(`.editor .md-paragraph`, { hasText: `after` }));

    expect(await renderedHeadings()).toEqual([
      [`H1`, `title`, `#title`, `0`, `Title`],
      [`H2`, `same`, `#same`, `0`, `Same`],
      [`H2`, `same-2`, `#same-2`, `0`, `Same`],
      [`H3`, `in-a-quote`, `#in-a-quote`, `0`, `In a quote`],
    ]);
    await expect(page.locator(`.editor h3 > a > em`)).toHaveText(`quote`);
  });

  test(`a heading's id follows its text, and so do the ids of the headings with the same text`, async () => {
    await setWritingView(page);
    await loadContent(page, `## Same\n\n## Same\n\nafter`);

    await cursorInFirstHeading(`Same`.length);
    await typeText(page, `r`);
    await expect
      .poll(async () => (await renderedHeadings()).map(([, id, href]) => [id, href]))
      .toEqual([
        [`samer`, `#samer`],
        [`same`, `#same`],
      ]);

    await page.keyboard.press(`Backspace`);
    await expect
      .poll(async () => (await renderedHeadings()).map(([, id, href]) => [id, href]))
      .toEqual([
        [`same`, `#same`],
        [`same-2`, `#same-2`],
      ]);
  });

  test(`a heading typed into a paragraph gets its id`, async () => {
    await setWritingView(page);
    await loadContent(page, `after`);
    await clickInEditor(page, page.locator(`.editor .md-paragraph`, { hasText: `after` }));
    await page.keyboard.press(`Enter`);
    await typeText(page, `## New one`);

    await expect.poll(renderedHeadings).toEqual([[`H2`, `new-one`, `#new-one`, `0`, `New one`]]);
  });

  test(`text typed right after bold text in a heading goes after the bold text`, async () => {
    await setWritingView(page);
    await loadContent(page, `## Head **bold** tail\n\nafter`);

    await cursorInFirstHeading(`Head **bold**`.length);
    await typeText(page, `X`);
    expect(await markdown()).toBe(`## Head **bold**X tail\n\nafter\n`);
  });

  test(`text typed at the end of a heading goes at its end`, async () => {
    await setWritingView(page);
    await loadContent(page, `## Head\n\nafter`);

    await cursorInFirstHeading(`Head`.length);
    await typeText(page, `ing`);
    expect(await markdown()).toBe(`## Heading\n\nafter\n`);
  });

  test(`clicking a heading puts the caret in it, and opens no link dialog`, async () => {
    await setWritingView(page);
    await loadContent(page, `## Heading\n\nafter`);
    await clickInEditor(page, page.locator(`.editor .md-paragraph`, { hasText: `after` }));

    await clickInEditor(page, page.locator(`.editor h2`));
    await typeText(page, `Z`);

    await expect(page.locator(`.link-dialog`)).not.toBeVisible();
    expect(await markdown()).toMatch(/^## [Heading]*Z[Heading]*\n\nafter\n$/);
    expect(page.url()).not.toContain(`#`);
  });

  test(`the pointer over a heading is the text cursor, and over a link the pointer`, async () => {
    await setWritingView(page);
    await loadContent(page, `## Heading\n\nA [link](https://example.com).\n\nafter`);
    await clickInEditor(page, page.locator(`.editor .md-paragraph`, { hasText: `after` }));

    await expect(page.locator(`.editor h2 > a`)).toHaveCSS(`cursor`, `text`);
    await expect(page.locator(`.editor .md-paragraph a`)).toHaveCSS(`cursor`, `pointer`);
  });

  test(`a heading named after one of the page's own elements does not get that element's styling`, async () => {
    await setWritingView(page);
    await loadContent(page, `## Notices\n\n## App\n\n## Plain\n\nafter`);
    await clickInEditor(page, page.locator(`.editor .md-paragraph`, { hasText: `after` }));

    expect((await renderedHeadings()).map(([, id]) => id)).toEqual([`notices`, `app`, `plain`]);
    const [notices, app, plain] = await page.locator(`.editor h2`).evaluateAll((headings) =>
      headings.map((heading) => {
        const style = getComputedStyle(heading);
        return [style.position, style.display, style.transform, style.overflow, style.zIndex];
      }),
    );
    expect(notices).toEqual(plain);
    expect(app).toEqual(plain);
  });
});
