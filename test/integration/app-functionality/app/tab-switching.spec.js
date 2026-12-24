/**
 * @fileoverview Integration tests for switching tabs: after switching back
 * to a tab, the caret is where it was, clicking formatted text marks
 * the toolbar's buttons for that formatting as active, the content area is
 * not scrolled, closing the last tab shows the ToC of the empty document
 * that replaces it, and closing a background tab with unsaved changes shows
 * that tab before asking about them.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  activeTabLabel,
  clickInEditor,
  clickTab,
  clickTopRowButton,
  closeApp,
  drawnTabs,
  launchApp,
  loadContent,
  newDocument,
  projectRoot,
  setWritingView,
  tabLabels,
  waitForShownDocument,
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
  const headingLine = page.locator(`.editor .md-heading1`);
  await clickInEditor(page, headingLine);

  const h1Btn = () => page.locator(`${SHOWN_DOCUMENT} .toolbar-button[data-button-id="heading1"]`);
  await expect(h1Btn()).toHaveClass(/active/);

  // Open a new (empty) tab — heading1 should no longer be active
  await newDocument(app);
  await page.waitForTimeout(300);
  await expect(h1Btn()).not.toHaveClass(/active/);

  // Switch back to the first tab and click the heading again
  await clickTab(app, 0);
  await page.waitForTimeout(300);
  await clickInEditor(page, page.locator(`.editor .md-heading1`));
  await expect(h1Btn()).toHaveClass(/active/);
});

test(`cursor position is preserved across tab switch in writing mode`, async () => {
  await loadContent(page, `Hello world, this is a test paragraph.\n\nSecond paragraph here.`);
  await setWritingView(page);

  // Click into the first line
  const firstLine = page.locator(`.editor [data-node-id]`).first();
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
  await newDocument(app);
  await page.waitForTimeout(300);

  // Switch back to the first tab
  await clickTab(app, 0);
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
  const firstLine = page.locator(`.editor [data-node-id]`).first();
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
  await newDocument(app);
  await page.waitForTimeout(300);

  // Switch back to the first tab
  await clickTab(app, 0);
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
  const firstLine = page.locator(`.editor [data-node-id]`).first();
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
  await newDocument(app);
  await page.waitForTimeout(300);

  // Switch back to the first tab
  await clickTab(app, 0);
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

  const boldBtn = () => page.locator(`${SHOWN_DOCUMENT} .toolbar-button[data-button-id="bold"]`);
  const italicBtn = () =>
    page.locator(`${SHOWN_DOCUMENT} .toolbar-button[data-button-id="italic"]`);

  // Click into the bold text, verify bold is active
  const line = page.locator(`.editor [data-node-id]`).first();
  await clickInEditor(page, line);
  const boldEl = line.locator(`strong`).first();
  await clickInEditor(page, boldEl);
  await expect(boldBtn()).toHaveClass(/active/);

  // Open a new tab — bold should no longer be active
  await newDocument(app);
  await page.waitForTimeout(300);
  await expect(boldBtn()).not.toHaveClass(/active/);

  // Switch back to the first tab, click the italic text
  await clickTab(app, 0);
  await page.waitForTimeout(300);
  const lineAgain = page.locator(`.editor [data-node-id]`).first();
  await clickInEditor(page, lineAgain);
  const italicEl = lineAgain.locator(`em`).first();
  await clickInEditor(page, italicEl);
  await expect(italicBtn()).toHaveClass(/active/);
  await expect(boldBtn()).not.toHaveClass(/active/);
});

test(`the content area is not scrolled after switching tabs`, async () => {
  await loadContent(page, readmeContent);
  await setWritingView(page);
  const count = (await tabLabels(app)).length;

  await newDocument(app);
  await expect.poll(async () => (await tabLabels(app)).length).toBe(count + 1);
  await page.evaluate(() => window.editorAPI?.setContent(`# Short\n\nText`));
  await expect(page.locator(`${SHOWN_DOCUMENT} .toc-sidebar .toc-active`)).toHaveCount(1);

  await clickTab(app, 0);
  await page.waitForTimeout(300);
  await clickTab(app, -1);
  await page.waitForTimeout(300);

  const scrolled = await page.evaluate(
    (shown) => ({
      app: document.getElementById(`app`)?.scrollTop,
      wrapper: document.querySelector(shown)?.scrollTop,
    }),
    SHOWN_DOCUMENT,
  );
  await clickTab(app, 0);
  await page.waitForTimeout(300);
  expect(scrolled).toEqual({ app: 0, wrapper: 0 });
});

test(`closing the last tab shows the ToC of the new empty document`, async () => {
  const tabCount = async () => (await tabLabels(app)).length;
  const tocLinks = () => page.locator(`${SHOWN_DOCUMENT} .toc-sidebar .toc-link`);
  for (let count = await tabCount(); count > 1; count--) {
    await app.menu.click([`File`, `Close`]);
    await expect.poll(tabCount).toBe(count - 1);
  }
  await waitForShownDocument(app);
  await page.evaluate(() => window.editorAPI?.setContent(`# Alpha\n\n## Beta\n\nText`));
  await expect(tocLinks()).toHaveCount(2);

  const closed = app.activeWindow;
  await app.menu.click([`File`, `Close`]);
  await expect.poll(() => app.activeWindow).not.toBe(closed);
  await waitForShownDocument(app);
  await expect
    .poll(() => page.evaluate(() => window.editorAPI?.getContent() ?? ``))
    .not.toContain(`Alpha`);
  await expect(tocLinks()).toHaveCount(0);
});

test(`closing a background tab with unsaved changes shows that tab before asking`, async () => {
  await closeApp(app);
  ({ app, page } = await launchApp([readmePath]));
  await expect.poll(() => tabLabels(app)).toEqual([`README.md`]);
  await clickTopRowButton(app, `file-new`);
  await expect.poll(() => activeTabLabel(app)).toBe(`Untitled`);
  await waitForShownDocument(app);
  await page.evaluate(async () => {
    await window.editorAPI?.setContent(`Not saved.`);
    window.editorAPI?.setUnsavedChanges(true);
  });
  await clickTab(app, `README.md`);
  await expect.poll(() => activeTabLabel(app)).toBe(`README.md`);

  const boxes = (await app.messageBoxes()).length;
  await app.setMessageBoxResponse(2);
  const untitled = (await drawnTabs(app)).find((tab) => tab.label === `Untitled`);
  if (!untitled) throw new Error(`the tab bar has no Untitled tab`);
  const at = {
    x: untitled.closeRect.x + untitled.closeRect.width / 2,
    y: untitled.closeRect.y + untitled.closeRect.height / 2,
  };
  await app.bars.pointer(`tabs`, `move`, at);
  await app.bars.pointer(`tabs`, `down`, at);
  await app.bars.pointer(`tabs`, `up`, at);

  await expect.poll(async () => (await app.messageBoxes()).length).toBe(boxes + 1);
  expect((await app.messageBoxes()).at(-1).title).toBe(`Unsaved Changes`);
  await expect.poll(() => activeTabLabel(app)).toBe(`Untitled`);
  await waitForShownDocument(app);
  expect(await tabLabels(app)).toEqual([`README.md`, `Untitled`]);
  expect(await page.evaluate(() => window.editorAPI?.getContent())).toBe(`Not saved.\n`);
});
