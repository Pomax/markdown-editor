/**
 * @fileoverview Integration tests for session-save state.
 *
 * Verifies that when the app flushes its open-files list (as it does on
 * close), the persisted data includes the correct cursor position and
 * the currently active ToC heading, and that reopening the app restores
 * both correctly. Also verifies that a restore never shows the files after
 * the active one, which load behind it, and that each restored file's tab
 * is there as the file is added.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  activeTabLabel,
  clickInEditor,
  clickTab,
  closeApp,
  drawnTabs,
  launchApp,
} from '../../test-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES_DIR = path.join(__dirname, `..`, `..`, `..`, `fixtures`);
const MANY_SECTIONS = path.join(FIXTURES_DIR, `many-sections.md`);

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

test(`flushing open files saves the current cursorPath`, async () => {
  const content = await readFile(MANY_SECTIONS, `utf-8`);

  const editor = page.locator(`.editor`);
  await clickInEditor(page, editor);

  await page.evaluate((md) => window.editorAPI?.setContent(md), content);
  await page.waitForSelector(`.editor [data-node-id]`);

  // Place the cursor on "Section 15" (a heading roughly in the middle)
  await page.evaluate(() => {
    const tree = /** @type {any} */ (window).__editor?.syntaxTree;
    if (!tree) return;
    const target = tree.children.find(
      (/** @type {any} */ n) => n.type.startsWith(`heading`) && n.content?.includes(`Section 15`),
    );
    if (target) {
      tree.treeCursor = { nodeId: target.id, offset: 4 };
      /** @type {any} */ (window).__editor?.placeCursor();
    }
  });

  // Flush and read back the persisted state
  await page.evaluate(() => /** @type {any} */ (window).__flushOpenFiles?.());

  const saved = await page.evaluate(() => {
    const tree = /** @type {any} */ (window).__editor?.syntaxTree;
    if (!tree?.treeCursor) return;
    return {
      cursorPath: tree.getPathToCursor(),
      nodeId: tree.treeCursor.nodeId,
      offset: tree.treeCursor.offset,
    };
  });

  expect(saved).toBeDefined();
  const s = /** @type {NonNullable<typeof saved>} */ (saved);
  expect(s.cursorPath).toBeDefined();
  expect(s.cursorPath.length).toBeGreaterThanOrEqual(2);
  // The last element is the character offset within the node
  expect(s.cursorPath[s.cursorPath.length - 1]).toBe(4);
});

test(`flushing open files saves the active ToC heading path`, async () => {
  const content = await readFile(MANY_SECTIONS, `utf-8`);

  const editor = page.locator(`.editor`);
  await clickInEditor(page, editor);

  await page.evaluate((md) => window.editorAPI?.setContent(md), content);
  await page.waitForSelector(`.toc-sidebar .toc-link`);

  // Scroll so that "Section 20" fills most of the viewport
  await page.evaluate((text) => {
    const container = document.querySelector(`.editor-container`);
    const lines = document.querySelectorAll(`.editor > [data-node-id]`);
    for (const line of lines) {
      if (line.textContent?.includes(text)) {
        const containerRect = container?.getBoundingClientRect();
        const lineRect = line.getBoundingClientRect();
        if (container && containerRect) {
          container.scrollTop += lineRect.top - containerRect.top;
        }
        break;
      }
    }
  }, `Section 20`);

  // Wait for the ToC to highlight a section in the Section 20 neighbourhood.
  // The initial active heading is "Section 1" (or "Many Sections") so we
  // wait until the active heading number is >= 19 to be sure the scroll
  // has taken effect and _updateActiveHeading has run.
  await page.waitForFunction(
    () => {
      const text = document.querySelector(`.toc-sidebar .toc-link.toc-active`)?.textContent ?? ``;
      const m = text.match(/^Section (\d+)$/);
      return m && Number(m[1]) >= 19;
    },
    { timeout: 5000 },
  );

  // Read the heading that is actually active after scroll
  const activeHeadingText = await page.evaluate(
    () => document.querySelector(`.toc-sidebar .toc-link.toc-active`)?.textContent ?? ``,
  );
  expect(activeHeadingText).toBeTruthy();

  // Flush open files — this is what happens on app close
  await page.evaluate(() => /** @type {any} */ (window).__flushOpenFiles?.());

  // Read back the saved ToC heading path from the renderer
  const tocHeadingPath = await page.evaluate(() => {
    const tree = /** @type {any} */ (window).__editor?.syntaxTree;
    if (!tree) return;
    const tocActive = document.querySelector(`.toc-sidebar .toc-link.toc-active`);
    if (!tocActive) return;
    const nodeId = /** @type {HTMLElement} */ (tocActive).dataset.nodeId;
    if (!nodeId) return;
    return tree.getPathToNode(nodeId);
  });

  expect(tocHeadingPath).toBeDefined();
  const thp = /** @type {NonNullable<typeof tocHeadingPath>} */ (tocHeadingPath);
  expect(thp.length).toBeGreaterThanOrEqual(1);

  // Verify the path resolves back to the same heading
  const resolvedText = await page.evaluate((p) => {
    const tree = /** @type {any} */ (window).__editor?.syntaxTree;
    if (!tree) return;
    const node = tree.getNodeAtPath(p);
    return node?.content;
  }, thp);

  expect(resolvedText).toContain(activeHeadingText);
});

test(`reopening the app restores cursor position and ToC heading`, async ({}, testInfo) => {
  testInfo.setTimeout(30_000);
  await closeApp(app);
  const app1 = await launchApp([MANY_SECTIONS]);
  const page1 = app1.page;

  // Wait for the file to load via the CLI path
  await page1.waitForFunction(
    () => {
      const md = window.editorAPI?.getContent() ?? ``;
      return md.includes(`Section 15`);
    },
    { timeout: 10000 },
  );
  await page1.waitForSelector(`.toc-sidebar .toc-link`);

  // Place cursor on "Section 15" at offset 4
  await page1.evaluate(() => {
    const tree = /** @type {any} */ (window).__editor?.syntaxTree;
    if (!tree) return;
    const target = tree.children.find(
      (/** @type {any} */ n) => n.type.startsWith(`heading`) && n.content?.includes(`Section 15`),
    );
    if (target) {
      tree.treeCursor = { nodeId: target.id, offset: 4 };
      /** @type {any} */ (window).__editor?.placeCursor();
    }
  });

  // Scroll so that "Section 15" content is visible (triggers ToC highlight)
  await page1.evaluate((text) => {
    const container = document.querySelector(`.editor-container`);
    const lines = document.querySelectorAll(`.editor > [data-node-id]`);
    for (const line of lines) {
      if (line.textContent?.includes(text)) {
        const containerRect = container?.getBoundingClientRect();
        const lineRect = line.getBoundingClientRect();
        if (container && containerRect) {
          container.scrollTop += lineRect.top - containerRect.top;
        }
        break;
      }
    }
  }, `Section 15`);

  // Wait for the ToC to highlight a section in the Section 15 neighbourhood.
  await page1.waitForFunction(
    () => {
      const text = document.querySelector(`.toc-sidebar .toc-link.toc-active`)?.textContent ?? ``;
      const m = text.match(/^Section (\d+)$/);
      return m && Number(m[1]) >= 14;
    },
    { timeout: 5000 },
  );

  // Read whichever heading the ToC actually highlighted after scroll
  const savedHeadingText = await page1.evaluate(
    () => document.querySelector(`.toc-sidebar .toc-link.toc-active`)?.textContent ?? ``,
  );
  expect(savedHeadingText).toBeTruthy();

  // Flush renderer state to the main process, then persist to SQLite
  await page1.evaluate(() => /** @type {any} */ (window).__flushOpenFiles?.());
  await app1.app.saveOpenFiles();

  // Read back what was persisted
  const persisted = await app1.app.settings.get(`openFiles`);

  await closeApp(app1.app);

  expect(persisted).toBeDefined();
  expect(persisted.length).toBe(1);
  expect(persisted[0].cursorPath).toBeDefined();
  expect(persisted[0].tocHeadingPath).toBeDefined();

  const app2 = await launchApp();
  const page2 = app2.page;

  // Wait for the editor API to be ready
  await page2.waitForFunction(() => !!window.editorAPI, { timeout: 10000 });

  // Manually trigger restore from the persisted data (TESTING=1 skips
  // automatic restore so we drive it explicitly).
  const openFiles = await app2.app.settings.get(`openFiles`);
  if (openFiles && openFiles.length > 0) {
    await app2.app.restoreOpenFiles(openFiles);
  }

  // Wait for the restored content to appear
  await page2.waitForFunction(
    () => {
      const md = window.editorAPI?.getContent() ?? ``;
      return md.includes(`Section 15`);
    },
    { timeout: 10000 },
  );
  // Wait for the ToC to highlight the same heading that was saved
  await page2.waitForFunction(
    (expected) =>
      document.querySelector(`.toc-sidebar .toc-link.toc-active`)?.textContent === expected,
    savedHeadingText,
    { timeout: 10000 },
  );

  // Verify cursor is on Section 15 at offset 4
  const cursor = await page2.evaluate(() => {
    const tree = /** @type {any} */ (window).__editor?.syntaxTree;
    if (!tree?.treeCursor) return;
    const node = tree.children.find((/** @type {any} */ n) => n.id === tree.treeCursor?.nodeId);
    return {
      content: node?.content,
      offset: tree.treeCursor.offset,
    };
  });

  expect(cursor).toBeDefined();
  const c = /** @type {NonNullable<typeof cursor>} */ (cursor);
  expect(c.content).toContain(`Section 15`);
  expect(c.offset).toBe(4);

  // Verify the ToC highlights the same heading that was active at save
  const tocAfter = await page2.locator(`.toc-sidebar .toc-link.toc-active`).textContent();
  expect(tocAfter).toBe(savedHeadingText);

  ({ app, page } = app2);
});

test(`restoring shows no file after the active one, and gives each file its tab as it is added`, async ({}, testInfo) => {
  testInfo.setTimeout(30_000);
  const names = [`lorem`, `details`, `nested`, `list-items`];
  const files = names.map((name) => path.join(FIXTURES_DIR, `${name}.md`));
  const shownBefore = app.activeWindows.length;
  const tabsBefore = (await drawnTabs(app)).length;

  await app.restoreOpenFiles(files.map((filePath, index) => ({ filePath, active: index === 1 })));
  /** @type {Set<number>} */
  const tabCounts = new Set();
  await expect
    .poll(
      async () => {
        const count = (await drawnTabs(app)).length;
        tabCounts.add(count);
        return count;
      },
      { intervals: [5], timeout: 20_000 },
    )
    .toBe(tabsBefore + files.length);
  expect([...tabCounts].length).toBeGreaterThan(2);

  // The last file's page has its content while its window has not been shown.
  const windows = (await app.documentsState()).slice(-files.length).map((file) => file.window);
  const firstLine = (await readFile(files[3], `utf-8`)).trim().split(`\n`)[0];
  await expect
    .poll(
      () => app.evaluate(`window.editorAPI?.getContent() ?? ""`, windows[3]).catch(() => ``),
      { timeout: 20_000 },
    )
    .toContain(firstLine);
  expect(app.activeWindows.slice(shownBefore)).toEqual([windows[0], windows[1]]);
  expect(await activeTabLabel(app)).toBe(`details.md`);

  await clickTab(app, `list-items.md`);
  expect(app.activeWindows.at(-1)).toBe(windows[3]);
  await expect
    .poll(() => page.evaluate(() => window.editorAPI?.getContent() ?? ``))
    .toContain(firstLine);

  await clickTab(app, `details.md`);
  expect(await activeTabLabel(app)).toBe(`details.md`);
});
