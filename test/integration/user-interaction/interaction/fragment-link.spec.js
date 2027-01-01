/**
 * @fileoverview Integration tests for links to a fragment, `#` and an id,
 * in the writing view.
 *
 * Ctrl-clicking such a link, or Cmd-clicking it on macOS, shows what has
 * that id in the document: a heading, whose id is made of its text, gets
 * the cursor and is scrolled to the top of the view, and an element written
 * in HTML with that id is scrolled into view. A link to an id nothing has
 * does nothing. A heading whose id is that of one of the page's own
 * elements does not take that element's place.
 */

import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  closeApp,
  launchApp,
  loadContent,
  modifierClick,
  setWritingView,
} from '../../test-utils.js';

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

/** Paragraphs that fill more than the view. */
const FILLER = Array.from({ length: 60 }, (_, i) => `filler ${i + 1}`).join(`\n\n`);

/**
 * The elements a selector finds in the document that is shown.
 * @param {string} selector
 * @returns {import('@playwright/test').Locator}
 */
function shown(selector) {
  return page.locator(`${SHOWN_DOCUMENT} .editor ${selector}`);
}

/**
 * Loads a document in the writing view, scrolled to its top.
 * @param {string} content
 */
async function loadAtTop(content) {
  await setWritingView(page);
  await loadContent(page, content);
  await page.locator(`${SHOWN_DOCUMENT} .editor`).evaluate((editor) => {
    /** @type {HTMLElement} */ (editor.parentElement).scrollTop = 0;
  });
}

/**
 * How far the top of the first element a selector finds is below the top of
 * the view of the document's scroll container, in whole pixels, and whether
 * the element starts inside that view.
 * @param {string} selector
 * @returns {Promise<{ fromTop: number, inView: boolean }>}
 */
function placeInView(selector) {
  return shown(selector)
    .first()
    .evaluate((element) => {
      const scroller = /** @type {HTMLElement} */ (element.closest(`.editor`)?.parentElement);
      const view = scroller.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return {
        fromTop: Math.round(box.top - view.top),
        inView: box.top >= view.top - 1 && box.top < view.bottom,
      };
    });
}

/**
 * The content of the block the cursor is in.
 * @returns {Promise<string | undefined>}
 */
function cursorBlockContent() {
  return page.evaluate(() => {
    const editor = /** @type {any} */ (window).__editor;
    const id = editor.getBlockNodeId();
    return id ? editor.syntaxTree.findNodeById(id)?.content : undefined;
  });
}

test.describe(`Ctrl-click, or Cmd-click on macOS, on a link to a fragment`, () => {
  test(`to a heading's id puts the cursor in that heading and scrolls it to the top of the view`, async () => {
    await loadAtTop(`[Jump](#the-target)\n\n${FILLER}\n\n## The target\n\n${FILLER}`);
    expect((await placeInView(`h2`)).inView).toBe(false);

    await modifierClick(shown(`.md-paragraph a`));

    await expect.poll(cursorBlockContent).toBe(`The target`);
    await expect
      .poll(async () => Math.abs((await placeInView(`h2`)).fromTop))
      .toBeLessThanOrEqual(1);
    await expect(page.locator(`.link-dialog`)).not.toBeVisible();
  });

  test(`to the second of two headings with the same text shows the second`, async () => {
    await loadAtTop(`[Jump](#same-2)\n\n## Same\n\n${FILLER}\n\n### Same\n\n${FILLER}`);
    expect((await placeInView(`h3`)).inView).toBe(false);

    await modifierClick(shown(`.md-paragraph a`));

    await expect
      .poll(async () => Math.abs((await placeInView(`h3`)).fromTop))
      .toBeLessThanOrEqual(1);
  });

  test(`to the id of an element written in HTML scrolls that element into view`, async () => {
    await loadAtTop(`[Jump](#spot)\n\n${FILLER}\n\n<div id="spot">\n\nhere\n\n</div>\n\n${FILLER}`);
    expect((await placeInView(`#spot`)).inView).toBe(false);

    await modifierClick(shown(`.md-paragraph a`));

    await expect.poll(async () => (await placeInView(`#spot`)).inView).toBe(true);
    await expect(page.locator(`.link-dialog`)).not.toBeVisible();
  });

  test(`to an id nothing in the document has does nothing`, async () => {
    await loadAtTop(`[Jump](#nowhere)\n\n${FILLER}\n\n## The target`);
    const before = await cursorBlockContent();

    await modifierClick(shown(`.md-paragraph a`));
    await page.waitForTimeout(300);

    expect(await cursorBlockContent()).toBe(before);
    expect((await placeInView(`h2`)).inView).toBe(false);
    await expect(page.locator(`.link-dialog`)).not.toBeVisible();
  });
});

test(`a heading titled Notices does not take the place of the page's notices`, async () => {
  await setWritingView(page);
  await loadContent(page, `## Notices\n\n<script>\nalert(1)\n</script>\n\ntext`);

  await expect(shown(`h2`)).toHaveAttribute(`id`, `notices`);
  await expect(
    page.locator(`${SHOWN_DOCUMENT} .document-area > #notices > #script-rejected-notice`),
  ).toBeVisible();
  await expect(shown(`h2 div`)).toHaveCount(0);
});
