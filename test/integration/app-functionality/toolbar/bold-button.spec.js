/**
 * @fileoverview Integration tests for the toolbar bold button.
 *
 * Covers:
 *   1. Bold first word in first paragraph, then toggle off
 *   2. Bold middle word in first paragraph (correct placement, no trailing space)
 *   3. Bold first word in second paragraph (should not affect first paragraph)
 *   4. Bold middle word in second paragraph (should apply to correct node)
 *
 * All tests use writing view, double-click a word, press the bold button,
 * then switch to source view to verify the raw markdown.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  MOD,
  closeApp,
  getSourceLineText,
  launchApp,
  loadContent,
  projectRoot,
  selectionInLine,
  setSourceView,
  setWritingView,
} from '../../test-utils.js';

const fixturePath = path.join(projectRoot, `test`, `fixtures`, `bold-button.md`);
const fixtureContent = fs.readFileSync(fixturePath, `utf-8`);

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
 * Double-click a word in the editor to select it.  Uses real mouse
 * coordinates so the full event sequence fires (mousedown →
 * selectionchange → mouseup → click → dblclick).
 *
 * @param {import('@playwright/test').Page} pg
 * @param {import('@playwright/test').Locator} lineLocator
 * @param {string} word - The word to target (used to compute the x offset)
 * @param {'first'|'middle'|'last'} which - Which occurrence to click
 */
async function dblclickWord(pg, lineLocator, word, which = `first`) {
  // Use the DOM Range API to get the exact pixel coordinates of the
  // target word.  This avoids the unreliable "fraction of box width"
  // approach — [data-node-id] is a block element that fills the full editor
  // width, so box.width has no relation to text length.
  const coords = await lineLocator.evaluate(
    (el, args) => {
      const [targetWord, occurrence] = args;
      const text = el.textContent || ``;

      let startIdx;
      if (occurrence === `first`) {
        startIdx = text.indexOf(targetWord);
      } else if (occurrence === `middle`) {
        const firstEnd = text.indexOf(targetWord) + targetWord.length;
        startIdx = text.indexOf(targetWord, firstEnd);
      } else {
        startIdx = text.lastIndexOf(targetWord);
      }
      if (startIdx === -1) return;

      // Walk text nodes to find the one containing startIdx.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let offset = 0;
      let node = walker.nextNode();
      while (node) {
        const nodeLen = node.textContent?.length ?? 0;
        if (offset + nodeLen > startIdx) {
          const localMid = startIdx - offset + Math.floor(targetWord.length / 2);
          const range = document.createRange();
          range.setStart(node, localMid);
          range.setEnd(node, Math.min(localMid + 1, nodeLen));
          const rect = range.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        offset += nodeLen;
        node = walker.nextNode();
      }
    },
    [word, which],
  );

  if (!coords) throw new Error(`dblclickWord: could not find "${word}" (${which})`);

  await pg.mouse.dblclick(coords.x, coords.y);
  // Let selectionchange fire and syncCursorFromDOM settle.
  await pg.waitForTimeout(200);
}

/**
 * Click the bold toolbar button.
 * @param {import('@playwright/test').Page} pg
 */
async function clickBoldButton(pg) {
  await pg.locator(`[data-button-id="bold"]`).click();
  // Let the render settle.
  await pg.waitForTimeout(200);
}

test.describe(`bold first word, toggle off`, () => {
  test(`bolding first word produces correct markdown`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `first`);
    await clickBoldButton(page);

    await setSourceView(page);
    const line = await getSourceLineText(page, 0);
    expect(line).toBe(`**text1** text1 text1`);
  });

  test(`toggling bold off restores plain text`, async () => {
    // Content after previous test: first line is "**text1** text1 text1"
    // Reload and apply bold, then toggle off.
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    // Apply bold to first word.
    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `first`);
    await clickBoldButton(page);

    // Now dblclick the bolded word and un-bold it.
    const firstLineAgain = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLineAgain, `text1`, `first`);
    await clickBoldButton(page);

    await setSourceView(page);
    const line = await getSourceLineText(page, 0);
    expect(line).toBe(`text1 text1 text1`);
  });
});

test.describe(`bold middle word, paragraph 1`, () => {
  test(`bolding middle word produces correct markdown`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `middle`);
    await clickBoldButton(page);

    await setSourceView(page);
    const line = await getSourceLineText(page, 0);
    expect(line).toBe(`text1 **text1** text1`);
  });

  test(`toggling bold off middle word restores plain text`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    // Apply bold.
    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `middle`);
    await clickBoldButton(page);

    // Toggle off.
    const firstLineAgain = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLineAgain, `text1`, `middle`);
    await clickBoldButton(page);

    await setSourceView(page);
    const line = await getSourceLineText(page, 0);
    expect(line).toBe(`text1 text1 text1`);
  });
});

test.describe(`bold first word, paragraph 2`, () => {
  test(`bolding first word of second paragraph produces correct markdown`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    // The second paragraph is the second [data-node-id] in writing view.
    const secondLine = page.locator(`#editor [data-node-id]`).nth(1);
    await dblclickWord(page, secondLine, `text2`, `first`);
    await clickBoldButton(page);

    await setSourceView(page);
    // First paragraph must be untouched.
    const line0 = await getSourceLineText(page, 0);
    expect(line0).toBe(`text1 text1 text1`);
    // Second paragraph should have bold on first word.
    const line1 = await getSourceLineText(page, 2);
    expect(line1).toBe(`**text2** text2 text2`);
  });
});

test.describe(`bold middle word, paragraph 2`, () => {
  test(`bolding middle word of second paragraph produces correct markdown`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    const secondLine = page.locator(`#editor [data-node-id]`).nth(1);
    await dblclickWord(page, secondLine, `text2`, `middle`);
    await clickBoldButton(page);

    await setSourceView(page);
    // First paragraph must be untouched.
    const line0 = await getSourceLineText(page, 0);
    expect(line0).toBe(`text1 text1 text1`);
    // Second paragraph should have bold on middle word.
    const line1 = await getSourceLineText(page, 2);
    expect(line1).toBe(`text2 **text2** text2`);
  });
});

for (const [name, partly, bold, plain] of [
  [`one block`, `**B**ug fix\n`, `**Bug fix**\n`, `Bug fix\n`],
  [`partly bold italic text`, `***B***ug fix\n`, `***B*ug fix**\n`, `*B*ug fix\n`],
  [
    `several blocks`,
    `# **T**itle\n\n- **one**\n- two\n\n\`\`\`js\nlet a;\n\`\`\`\n\nlast\n`,
    `# **Title**\n\n- **one**\n- **two**\n\n\`\`\`js\nlet a;\n\`\`\`\n\n**last**\n`,
    `# Title\n\n- one\n- two\n\n\`\`\`js\nlet a;\n\`\`\`\n\nlast\n`,
  ],
]) {
  test(`a partly bold selection of ${name} becomes bold, and then plain, with one undo for each`, async () => {
    const getMarkdown = () => page.evaluate(() => window.editorAPI?.getContent());
    const boldButton = page.locator(`[data-button-id="bold"]`);
    const selectEverything = async () => {
      await page.locator(`#editor`).focus();
      await page.evaluate(() => {
        const editor = /** @type {HTMLElement} */ (document.querySelector(`#editor`));
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, (node) =>
          node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
        );
        const first = /** @type {Text} */ (walker.nextNode());
        let last = first;
        while (walker.nextNode()) last = /** @type {Text} */ (walker.currentNode);
        window.getSelection()?.setBaseAndExtent(first, 0, last, last.length);
      });
      await page.waitForTimeout(200);
    };
    const getSelectedText = () => page.evaluate(() => `${window.getSelection()}`);
    await loadContent(page, partly);
    await setWritingView(page);

    await selectEverything();
    const selected = await getSelectedText();
    await expect(boldButton).not.toHaveClass(/active/);
    await clickBoldButton(page);
    expect(await getMarkdown()).toBe(bold);
    expect(await getSelectedText()).toBe(selected);

    await expect(boldButton).toHaveClass(/active/);
    // Changes less than 300 ms apart are undone together.
    await page.waitForTimeout(300);
    await clickBoldButton(page);
    expect(await getMarkdown()).toBe(plain);
    expect(await getSelectedText()).toBe(selected);

    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(getMarkdown).toBe(bold);
    await page.keyboard.press(`${MOD}+z`);
    await expect.poll(getMarkdown).toBe(partly);
  });
}

test.describe(`Selection after bold`, () => {
  test(`the bolded middle word stays selected`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    // Double-click middle word and bold it.
    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `middle`);
    await clickBoldButton(page);

    expect(await selectionInLine(page)).toEqual({ before: `text1 `, selected: `text1` });
  });

  test(`the bolded first word stays selected`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `first`);
    await clickBoldButton(page);

    expect(await selectionInLine(page)).toEqual({ before: ``, selected: `text1` });
  });

  test(`bold works on the word at the cursor after the Edit menu undoes it`, async () => {
    const getMarkdown = () => page.evaluate(() => window.editorAPI?.getContent());
    await loadContent(page, `text1 text1 text1`);
    await setWritingView(page);

    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `middle`);
    await clickBoldButton(page);
    await app.sendMenuAction(`edit:undo`);
    await expect.poll(getMarkdown).toBe(`text1 text1 text1\n`);
    await page.waitForTimeout(300);

    await clickBoldButton(page);
    expect(await getMarkdown()).toBe(`text1 **text1** text1\n`);
  });
});

/**
 * Single-click inside a word to place a collapsed cursor.
 * Uses the DOM Range API to get exact pixel coordinates.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {import('@playwright/test').Locator} lineLocator
 * @param {string} word - The word to click inside
 * @param {'first'|'middle'|'last'} which - Which occurrence
 */
async function clickInsideWord(pg, lineLocator, word, which = `first`) {
  const coords = await lineLocator.evaluate(
    (el, args) => {
      const [targetWord, occurrence] = args;
      const text = el.textContent || ``;

      let startIdx;
      if (occurrence === `first`) {
        startIdx = text.indexOf(targetWord);
      } else if (occurrence === `middle`) {
        const firstEnd = text.indexOf(targetWord) + targetWord.length;
        startIdx = text.indexOf(targetWord, firstEnd);
      } else {
        startIdx = text.lastIndexOf(targetWord);
      }
      if (startIdx === -1) return;

      // Place the click roughly in the middle of the word.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let offset = 0;
      let node = walker.nextNode();
      while (node) {
        const nodeLen = node.textContent?.length ?? 0;
        if (offset + nodeLen > startIdx) {
          const localMid = startIdx - offset + Math.floor(targetWord.length / 2);
          const range = document.createRange();
          range.setStart(node, localMid);
          range.setEnd(node, Math.min(localMid + 1, nodeLen));
          const rect = range.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        offset += nodeLen;
        node = walker.nextNode();
      }
    },
    [word, which],
  );

  if (!coords) throw new Error(`clickInsideWord: could not find "${word}" (${which})`);

  await pg.mouse.click(coords.x, coords.y);
  await pg.waitForTimeout(200);
}

test.describe(`Collapsed cursor — bold word under caret`, () => {
  test(`clicking bold with cursor on a plain word bolds that word`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    // Place a collapsed cursor inside the middle "text1".
    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await clickInsideWord(page, firstLine, `text1`, `middle`);
    await clickBoldButton(page);

    // Switch to source view and verify.
    await setSourceView(page);
    const line = await getSourceLineText(page, 0);
    expect(line).toBe(`text1 **text1** text1`);
  });

  test(`clicking bold with cursor inside bold text removes bold`, async () => {
    // Start with the middle word already bold.
    const boldContent = `text1 **text1** text1\n\ntext2 text2 text2\n`;
    await loadContent(page, boldContent);
    await setWritingView(page);

    // In writing view the bold word renders without ** markers.
    // The rendered line shows "text1 text1 text1" with the middle
    // word in a <strong> tag.  Click inside that bold word.
    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await clickInsideWord(page, firstLine, `text1`, `middle`);
    await clickBoldButton(page);

    // Switch to source view and verify bold markers removed.
    await setSourceView(page);
    const line = await getSourceLineText(page, 0);
    expect(line).toBe(`text1 text1 text1`);
  });
});
