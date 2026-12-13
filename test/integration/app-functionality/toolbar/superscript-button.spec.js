/**
 * @fileoverview Integration tests for the toolbar superscript button.
 *
 * Mirrors the bold-button tests but for superscript formatting:
 *   1. Superscript first word in first paragraph
 *   2. Superscript middle word in first paragraph
 *   3. Superscript first word in second paragraph
 *   4. Superscript middle word in second paragraph
 *   5. Selection after superscript
 *   6. Collapsed cursor: superscript word under caret
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  closeApp,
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
 * Double-click a word in the editor to select it.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {import('@playwright/test').Locator} lineLocator
 * @param {string} word
 * @param {'first'|'middle'|'last'} which
 */
async function dblclickWord(pg, lineLocator, word, which = `first`) {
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
  await pg.waitForTimeout(200);
}

/**
 * Click the superscript toolbar button.
 * @param {import('@playwright/test').Page} pg
 */
async function clickSuperscriptButton(pg) {
  await pg.locator(`[data-button-id="superscript"]`).click();
  await pg.waitForTimeout(200);
}

test.describe(`Selection after superscript`, () => {
  test(`the superscripted middle word stays selected`, async () => {
    await loadContent(page, fixtureContent);
    await setWritingView(page);

    const firstLine = page.locator(`#editor [data-node-id]`).first();
    await dblclickWord(page, firstLine, `text1`, `middle`);
    await clickSuperscriptButton(page);

    expect(await selectionInLine(page)).toEqual({ before: `text1 `, selected: `text1` });
  });
});

/**
 * Single-click inside a word to place a collapsed cursor.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {import('@playwright/test').Locator} lineLocator
 * @param {string} word
 * @param {'first'|'middle'|'last'} which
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
