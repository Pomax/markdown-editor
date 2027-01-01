/**
 * @fileoverview Each open document in a window of its own: every document
 * has its own window, and only the active document's is the visible one;
 * switching tabs swaps the visible window; a menu action reaches only the
 * active document's page; a global variable of one document's page does not
 * exist in another's; closing a tab destroys its window; a dialog that is
 * open when another tab is selected is closed before the switch; and
 * restoring the session creates a window per file and shows the active
 * file's window.
 */

import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  SHOWN_DOCUMENT,
  clickInBar,
  clickInEditor,
  clickTab,
  closeApp,
  documentPages,
  documentWindowCount,
  drawnTabs,
  launchApp,
  loadContent,
  newDocument,
  projectRoot,
  setWritingView,
  waitForShownDocument,
} from '../../test-utils.js';

const readmePath = path.join(projectRoot, `README.md`);
const loremPath = path.join(projectRoot, `test`, `fixtures`, `lorem.md`);

/**
 * @typedef {{ tabId: string, active: boolean, window?: string, visible?: boolean }} DocumentState
 */

/**
 * The open documents as the backend has them.
 * @param {import('../../tauri-app.js').TauriApp} app
 * @returns {Promise<DocumentState[]>}
 */
function documents(app) {
  return app.documentsState();
}

/**
 * Expects each document to have a window of its own, and the active
 * document's window to be the only visible one.
 * @param {import('../../tauri-app.js').TauriApp} app
 */
async function expectOneWindowEachAndOnlyTheActiveVisible(app) {
  const state = await documents(app);
  const windows = state.map((document) => document.window);
  expect(windows.every((window) => typeof window === `string`)).toBe(true);
  expect(new Set(windows).size).toBe(state.length);
  expect(state.map((document) => document.visible === true)).toEqual(
    state.map((document) => document.active),
  );
}

/**
 * The label of the window a page is in.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string | undefined>}
 */
function windowLabel(page) {
  return page.evaluate(
    () => /** @type {any} */ (window).__TAURI_INTERNALS__?.metadata?.currentWebview?.label,
  );
}

/**
 * The page of the active document, and the pages of the others.
 * @param {import('../../tauri-app.js').TauriApp} app
 * @returns {Promise<{ active: import('@playwright/test').Page, others: import('@playwright/test').Page[] }>}
 */
async function pagesByDocument(app) {
  const state = await documents(app);
  await expect.poll(async () => (await documentPages(app)).length).toBe(state.length);
  const pages = await documentPages(app);
  const activeWindow = state.find((document) => document.active)?.window;
  const labels = await Promise.all(pages.map(windowLabel));
  const active = pages[labels.indexOf(activeWindow)];
  expect(active).toBeDefined();
  return { active, others: pages.filter((page) => page !== active) };
}

test(`each open document has its own window, and only the active document's window is visible`, async () => {
  const { app } = await launchApp();
  try {
    await newDocument(app);
    await newDocument(app);
    await expect.poll(async () => (await documents(app)).length).toBe(3);
    await expectOneWindowEachAndOnlyTheActiveVisible(app);
  } finally {
    await closeApp(app);
  }
});

test(`switching tabs shows that document's window and hides the one that was visible before`, async () => {
  const { app } = await launchApp();
  try {
    await newDocument(app);
    await clickTab(app, 0);
    await expect.poll(async () => (await documents(app))[0].active).toBe(true);
    await expectOneWindowEachAndOnlyTheActiveVisible(app);
    await clickTab(app, 1);
    await expect.poll(async () => (await documents(app))[1].active).toBe(true);
    await expectOneWindowEachAndOnlyTheActiveVisible(app);
  } finally {
    await closeApp(app);
  }
});

test(`a clicked tab is the active tab in the tab bar once its document is the active one`, async () => {
  const { app } = await launchApp();
  try {
    await newDocument(app);
    const [first] = await drawnTabs(app);
    await clickInBar(app, `tabs`, first.labelRect);
    await expect.poll(async () => (await documents(app))[0].active, { intervals: [1] }).toBe(true);
    expect((await drawnTabs(app)).find((tab) => tab.active)?.id).toBe(first.id);
  } finally {
    await closeApp(app);
  }
});

test(`a menu action reaches the active document's page and no other page`, async () => {
  const { app } = await launchApp();
  try {
    await newDocument(app);
    const { active, others } = await pagesByDocument(app);
    await app.sendMenuAction(`edit:preferences`);
    await expect(active.locator(`dialog.preferences-dialog`)).toBeVisible();
    for (const other of others) {
      await expect(other.locator(`dialog.preferences-dialog`)).toHaveCount(0);
    }
  } finally {
    await closeApp(app);
  }
});

test(`a global variable set in one document's page does not exist in another document's page`, async () => {
  const { app } = await launchApp();
  try {
    await newDocument(app);
    const { active, others } = await pagesByDocument(app);
    await active.evaluate(() => {
      /** @type {any} */ (window).setInOneDocument = true;
    });
    for (const other of others) {
      expect(
        await other.evaluate(() => typeof (/** @type {any} */ (window).setInOneDocument)),
      ).toBe(`undefined`);
    }
  } finally {
    await closeApp(app);
  }
});

test(`closing a tab destroys its document's window`, async () => {
  const { app } = await launchApp();
  try {
    await newDocument(app);
    const before = await documents(app);
    const closing = before.find((document) => document.active)?.window;
    expect(typeof closing).toBe(`string`);
    const windows = await documentWindowCount(app);
    await app.menu.click([`File`, `Close`]);
    await expect.poll(async () => (await documents(app)).length).toBe(before.length - 1);
    await expect.poll(() => documentWindowCount(app)).toBe(windows - 1);
    expect((await documents(app)).map((document) => document.window)).not.toContain(closing);
  } finally {
    await closeApp(app);
  }
});

test(`closing a tab has its page take its document's presentation layer apart before its window goes away`, async () => {
  const { app, page } = await launchApp();
  try {
    await newDocument(app);
    await app.settings.set(`closedLayerTakenApart`, false);
    await page.evaluate(() => {
      const editor = /** @type {any} */ (window).__editor;
      const destroy = editor.destroy.bind(editor);
      editor.destroy = () => {
        destroy();
        window.pageToBackendBridge.setSetting(`closedLayerTakenApart`, true);
      };
    });
    const windows = await documentWindowCount(app);
    await app.menu.click([`File`, `Close`]);
    await expect.poll(() => documentWindowCount(app)).toBe(windows - 1);
    await expect.poll(() => app.settings.get(`closedLayerTakenApart`)).toBe(true);
  } finally {
    await closeApp(app);
  }
});

for (const { name, open, selector } of [
  {
    name: `the link dialog`,
    /** @param {import('../../tauri-app.js').TauriApp} app @param {import('@playwright/test').Page} page */
    open: async (app, page) => {
      await clickInEditor(page, page.locator(`${SHOWN_DOCUMENT} .editor [data-node-id]`).first());
      await page.locator(`${SHOWN_DOCUMENT} [data-button-id="link"]`).click();
    },
    selector: `dialog.link-dialog`,
  },
  {
    name: `the preferences dialog`,
    /** @param {import('../../tauri-app.js').TauriApp} app */
    open: async (app) =>
      app.menu.click([`Edit`, process.platform === `darwin` ? `Settings…` : `Preferences`]),
    selector: `dialog.preferences-dialog`,
  },
  {
    name: `the word count dialog`,
    /** @param {import('../../tauri-app.js').TauriApp} app */
    open: async (app) => app.menu.click([`Utilities`, `Word Count`]),
    selector: `dialog.word-count-dialog`,
  },
]) {
  test(`a dialog that is open when another tab is selected is closed before the switch: ${name}`, async () => {
    const { app, page } = await launchApp();
    try {
      await loadContent(page, `first`);
      await newDocument(app);
      await loadContent(page, `second`);
      await setWritingView(page);
      const { active } = await pagesByDocument(app);
      await open(app, active);
      await expect(active.locator(selector)).toBeVisible();
      await clickTab(app, 0);
      await expect.poll(async () => (await documents(app))[0].active).toBe(true);
      await expect(active.locator(selector)).toBeHidden();
    } finally {
      await closeApp(app);
    }
  });
}

test(`restoring the session creates a window per file and shows the window of the file that was active`, async () => {
  const { app } = await launchApp();
  try {
    await app.restoreOpenFiles([
      { filePath: readmePath, active: false },
      { filePath: loremPath, active: true },
    ]);
    await expect
      .poll(async () => (await documents(app)).map((document) => document.active))
      .toEqual([false, true]);
    await waitForShownDocument(app);
    await expectOneWindowEachAndOnlyTheActiveVisible(app);
  } finally {
    await closeApp(app);
  }
});
