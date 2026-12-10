/**
 * @fileoverview Integration tests for switching tabs: after switching back
 * to a tab, the caret is where it was, clicking formatted text marks
 * the toolbar's buttons for that formatting as active, the content area is
 * not scrolled, a hidden tab's page stays out of view when it grows, and
 * closing the last tab shows the ToC of the empty document that replaces it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  projectRoot,
  setWritingView,
} from '../../test-utils.js';

const readmePath = path.join(projectRoot, `README.md`);
const readmeContent = fs.readFileSync(readmePath, `utf-8`);

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
  await loadContent(page, readmeContent);
});

test.afterAll(async () => {
  await closeApp(app);
});

test(`toolbar heading button activates after switching back to a tab with a heading`, async () => {
  // Tab 1: load a heading, click into it, verify heading1 is active
  await loadContent(page, `# Hello\n\nWorld`);
  await setWritingView(page);
  const headingLine = page.locator(`#editor .md-heading1`);
  await clickInEditor(page, headingLine);

  const h1Btn = page.locator(`.toolbar-button[data-button-id="heading1"]`);
  await expect(h1Btn).toHaveClass(/active/);

  // Open a new (empty) tab — heading1 should no longer be active
  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await page.waitForTimeout(300);
  await expect(h1Btn).not.toHaveClass(/active/);

  // Switch back to the first tab and click the heading again
  const firstTab = page.locator(`#tab-bar .tab-button`).first();
  await firstTab.click();
  await page.waitForTimeout(300);
  await clickInEditor(page, page.locator(`#editor .md-heading1`));
  await expect(h1Btn).toHaveClass(/active/);
});

test(`cursor position is preserved across tab switch in writing mode`, async () => {
  await loadContent(page, `Hello world, this is a test paragraph.\n\nSecond paragraph here.`);
  await setWritingView(page);

  // Click into the first line
  const firstLine = page.locator(`#editor [data-node-id]`).first();
  await clickInEditor(page, firstLine);
  await page.waitForTimeout(200);

  // Place cursor at a specific offset (after "Hello world, ")
  const cursorOffset = 13;
  await page.evaluate((offset) => {
    const editor = /** @type {any} */ (window).__editor;
    if (editor?.syntaxTree) {
      const blockNode = editor.getCurrentBlockNode();
      if (blockNode) {
        editor.syntaxTree.treeCursor = {
          nodeId: blockNode.id,
          blockNodeId: blockNode.id,
          offset,
        };
        editor.placeCursor();
      }
    }
  }, cursorOffset);
  await page.waitForTimeout(200);

  // Verify cursor is at the expected offset
  const offsetBefore = await page.evaluate(() => {
    return /** @type {any} */ (window).__editor?.syntaxTree?.treeCursor?.offset ?? -1;
  });
  expect(offsetBefore).toBe(cursorOffset);

  // Open a new tab
  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await page.waitForTimeout(300);

  // Switch back to the first tab
  const firstTab = page.locator(`#tab-bar .tab-button`).first();
  await firstTab.click();
  await page.waitForTimeout(300);

  // Verify cursor offset is preserved
  const offsetAfter = await page.evaluate(() => {
    return /** @type {any} */ (window).__editor?.syntaxTree?.treeCursor?.offset ?? -1;
  });
  expect(offsetAfter).toBe(cursorOffset);
});

test(`cursor position is preserved across tab switch with inline formatting`, async () => {
  await loadContent(page, `Some **bold** and *italic* words here.\n\nSecond paragraph.`);
  await setWritingView(page);

  // Click into the first line
  const firstLine = page.locator(`#editor [data-node-id]`).first();
  await clickInEditor(page, firstLine);
  await page.waitForTimeout(200);

  // Place cursor at raw offset 20 (inside "and" after bold)
  const cursorOffset = 20;
  await page.evaluate((offset) => {
    const editor = /** @type {any} */ (window).__editor;
    if (editor?.syntaxTree) {
      const blockNode = editor.getCurrentBlockNode();
      if (blockNode) {
        editor.syntaxTree.treeCursor = {
          nodeId: blockNode.id,
          blockNodeId: blockNode.id,
          offset,
        };
        editor.placeCursor();
      }
    }
  }, cursorOffset);
  await page.waitForTimeout(200);

  const offsetBefore = await page.evaluate(() => {
    return /** @type {any} */ (window).__editor?.syntaxTree?.treeCursor?.offset ?? -1;
  });
  expect(offsetBefore).toBe(cursorOffset);

  // Open a new tab
  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await page.waitForTimeout(300);

  // Switch back to the first tab
  const firstTab = page.locator(`#tab-bar .tab-button`).first();
  await firstTab.click();
  await page.waitForTimeout(300);

  // Verify cursor offset is preserved
  const offsetAfter = await page.evaluate(() => {
    return /** @type {any} */ (window).__editor?.syntaxTree?.treeCursor?.offset ?? -1;
  });
  expect(offsetAfter).toBe(cursorOffset);
});

test(`cursor position from real click is preserved across tab switch`, async () => {
  await loadContent(
    page,
    `Hello world, this is a longer test paragraph for click testing.\n\nAnother paragraph.`,
  );
  await setWritingView(page);

  // Click into the first line using real mouse coordinates,
  // slightly right of the left edge so we're definitely on text
  const firstLine = page.locator(`#editor [data-node-id]`).first();
  const box = await firstLine.boundingBox();
  if (!box) throw new Error(`first line not visible`);
  await page.mouse.move(box.x + 80, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.up();
  await page.waitForTimeout(300);

  // Read the cursor offset set by the real click
  const offsetBefore = await page.evaluate(() => {
    return /** @type {any} */ (window).__editor?.syntaxTree?.treeCursor?.offset ?? -1;
  });
  expect(offsetBefore).toBeGreaterThan(0);

  // Open a new tab
  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await page.waitForTimeout(300);

  // Switch back to the first tab
  const firstTab = page.locator(`#tab-bar .tab-button`).first();
  await firstTab.click();
  await page.waitForTimeout(300);

  // Verify cursor offset is preserved
  const offsetAfter = await page.evaluate(() => {
    return /** @type {any} */ (window).__editor?.syntaxTree?.treeCursor?.offset ?? -1;
  });
  expect(offsetAfter).toBe(offsetBefore);
});

test(`toolbar bold+italic buttons activate after switching back to a tab with formatted text`, async () => {
  // Tab 1: load bold and italic text in a paragraph
  await loadContent(page, `Some **bold** and *italic* words`);
  await setWritingView(page);

  const boldBtn = page.locator(`.toolbar-button[data-button-id="bold"]`);
  const italicBtn = page.locator(`.toolbar-button[data-button-id="italic"]`);

  // Click into the bold text, verify bold is active
  const line = page.locator(`#editor [data-node-id]`).first();
  await clickInEditor(page, line);
  const boldEl = line.locator(`strong`).first();
  await clickInEditor(page, boldEl);
  await expect(boldBtn).toHaveClass(/active/);

  // Open a new tab — bold should no longer be active
  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await page.waitForTimeout(300);
  await expect(boldBtn).not.toHaveClass(/active/);

  // Switch back to the first tab, click the italic text
  const firstTab = page.locator(`#tab-bar .tab-button`).first();
  await firstTab.click();
  await page.waitForTimeout(300);
  const lineAgain = page.locator(`#editor [data-node-id]`).first();
  await clickInEditor(page, lineAgain);
  const italicEl = lineAgain.locator(`em`).first();
  await clickInEditor(page, italicEl);
  await expect(italicBtn).toHaveClass(/active/);
  await expect(boldBtn).not.toHaveClass(/active/);
});

test(`the content area is not scrolled after switching tabs`, async () => {
  await loadContent(page, readmeContent);
  await setWritingView(page);
  const tabs = page.locator(`#tab-bar .tab-button`);
  const count = await tabs.count();

  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await expect(tabs).toHaveCount(count + 1);
  await page.evaluate(() => window.editorAPI?.setContent(`# Short\n\nText`));
  await expect(page.locator(`#toc-sidebar .toc-active`)).toHaveCount(1);

  await tabs.first().click();
  await page.waitForTimeout(300);
  await tabs.last().click();
  await page.waitForTimeout(300);

  const scrolled = await page.evaluate(() => ({
    app: document.getElementById(`app`)?.scrollTop,
    wrapper: document.getElementById(`content-wrapper`)?.scrollTop,
  }));
  await tabs.first().click();
  await page.waitForTimeout(300);
  expect(scrolled).toEqual({ app: 0, wrapper: 0 });
});

test(`a hidden tab's page stays out of view after it grows`, async () => {
  await loadContent(page, `# Hidden\n\nText`);
  await setWritingView(page);
  const hidden = await page.locator(`.editor:not(.tab-hidden)`).elementHandle();
  if (!hidden) throw new Error(`no visible page`);

  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await expect.poll(() => hidden.evaluate((el) => el.classList.contains(`tab-hidden`))).toBe(true);

  await hidden.evaluate((el) => {
    const block = document.createElement(`div`);
    block.style.height = `5000px`;
    el.append(block);
  });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));

  const overlap = await hidden.evaluate((el) => {
    const pageBox = el.getBoundingClientRect();
    const view = /** @type {HTMLElement} */ (el.parentElement).getBoundingClientRect();
    const w = Math.min(pageBox.right, view.right) - Math.max(pageBox.left, view.left);
    const h = Math.min(pageBox.bottom, view.bottom) - Math.max(pageBox.top, view.top);
    return Math.max(0, w) * Math.max(0, h);
  });
  expect(overlap).toBe(0);
});

test(`closing the last tab shows the ToC of the new empty document`, async () => {
  const tabs = page.locator(`#tab-bar .tab-button`);
  const tocLinks = page.locator(`#toc-sidebar .toc-link`);
  for (let count = await tabs.count(); count > 1; count--) {
    await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:close`)));
    await expect(tabs).toHaveCount(count - 1);
  }
  await page.evaluate(() => window.editorAPI?.setContent(`# Alpha\n\n## Beta\n\nText`));
  await expect(tocLinks).toHaveCount(2);

  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:close`)));
  await expect
    .poll(() => page.evaluate(() => window.editorAPI?.getContent() ?? ``))
    .not.toContain(`Alpha`);
  await expect(tocLinks).toHaveCount(0);
});
