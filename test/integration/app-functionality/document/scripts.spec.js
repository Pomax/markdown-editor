/**
 * @fileoverview Integration tests for a document's scripts: a
 * `<script src>` runs only when it was allowed for the document, the Allow
 * Scripts dialog and the top row's Allow Scripts button show the choice for
 * each script, a choice for the document is kept when the app closes and
 * one for this time is not, a running script that is not allowed any more
 * or is taken out of the document is gone from the page, with the document
 * and its undo history as they were, the scripts setting turns all of it off, and a
 * `<script>` without a `src` is no part of a document.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  clickTopRowButton,
  closeApp,
  launchApp,
  loadContent,
  openDocumentWith,
  projectRoot,
} from '../../test-utils.js';

/** The dialog, the choice of each script it lists, and its buttons. */
const DIALOG = `dialog.scripts-dialog`;
const CHOICE = `${DIALOG} .scripts-choice`;
const APPLY = `${DIALOG} .scripts-btn--insert`;
const CANCEL = `${DIALOG} .scripts-btn--cancel`;

/** A folder of this run's own, so no choice kept by an earlier run is found. */
const RUN_FOLDER = path.join(projectRoot, `test-results`, `scripts`, `${Date.now()}`);

/**
 * Writes a folder with script files that each count how often they ran, in
 * a property of the window named after them, and returns the path of the
 * document to write beside them.
 * @param {string} name - The folder's name
 * @param {string[]} scripts - The names of the script files, without `.js`
 * @returns {string}
 */
function scriptFolder(name, scripts) {
  const folder = path.join(RUN_FOLDER, name);
  fs.mkdirSync(folder, { recursive: true });
  for (const script of scripts) {
    fs.writeFileSync(
      path.join(folder, `${script}.js`),
      `window.__ran_${script} = (window.__ran_${script} ?? 0) + 1;\n`,
    );
  }
  return path.join(folder, `${name}.md`);
}

/**
 * How often a script file of `scriptFolder` ran in the page.
 * @param {import('@playwright/test').Page} page
 * @param {string} script
 * @returns {Promise<number>}
 */
function ran(page, script) {
  return page.evaluate((name) => /** @type {any} */ (window)[`__ran_${name}`] ?? 0, script);
}

/**
 * The `src` of each script the dialog lists, with the choice it shows.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ src: string | undefined, choice: string }[]>}
 */
function listed(page) {
  return page.locator(CHOICE).evaluateAll((selects) =>
    selects.map((select) => ({
      src: /** @type {HTMLSelectElement} */ (select).dataset.src,
      choice: /** @type {HTMLSelectElement} */ (select).value,
    })),
  );
}

/**
 * Whether the page is still the one that was marked with `__sameFrom`, and
 * the document it holds: its markdown, whether it has unsaved changes, and
 * its undo and redo history, each change as `before>after`. Null while the
 * page cannot be asked.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<object | null>}
 */
function documentInPage(page) {
  return page
    .evaluate(() => {
      const manager = /** @type {any} */ (window).__editor?.undoManager;
      /** @param {{ before: string, after: string }[]} changes */
      const told = (changes) => changes.map((change) => `${change.before}>${change.after}`);
      return {
        samePage: `__sameFrom` in window,
        content: window.editorAPI?.getContent(),
        unsaved: window.editorAPI?.hasUnsavedChanges(),
        undo: told(manager?.undoStack ?? []),
        redo: told(manager?.redoStack ?? []),
      };
    })
    .catch(() => null);
}

/**
 * Whether the top row has the Allow Scripts button, and whether it can be
 * clicked.
 * @param {import('../../tauri-app.js').TauriApp} app
 * @returns {Promise<{ shown: boolean, enabled: boolean }>}
 */
async function allowScriptsButton(app) {
  /** @type {import('../../test-utils.js').DrawnButton[]} */
  const buttons = (await app.bars.state()).top.buttons;
  const button = buttons.find((b) => b.id === `allow-scripts`);
  return { shown: !!button, enabled: !!button?.enabled };
}

test(`a script runs only once it is allowed, and a script without a src is no part of the document`, async () => {
  const { app, page } = await launchApp();
  try {
    const file = scriptFolder(`once`, [`mark`]);
    await openDocumentWith(
      app,
      page,
      file,
      `# Title\n\n<script src="./mark.js"></script>\n\n<script>\nwindow.__inline = true;\n</script>\n\nText\n`,
    );
    await expect(page.locator(DIALOG)).toBeVisible();
    expect(await listed(page)).toEqual([{ src: `./mark.js`, choice: `` }]);
    expect(await ran(page, `mark`)).toBe(0);

    await page.locator(CHOICE).selectOption(`allow-once`);
    await page.locator(APPLY).click();
    await expect(page.locator(DIALOG)).toBeHidden();
    await expect.poll(() => ran(page, `mark`)).toBe(1);

    const markdown = await page.evaluate(() => window.editorAPI?.getContent());
    expect(markdown).toBe(`# Title\n\n<script src="./mark.js"></script>\n\nText\n`);
    expect(await page.evaluate(() => `__inline` in window)).toBe(false);

    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    expect(await listed(page)).toEqual([{ src: `./mark.js`, choice: `allow-once` }]);
    await page.locator(CANCEL).click();
    await expect(page.locator(DIALOG)).toBeHidden();
    expect(await ran(page, `mark`)).toBe(1);
  } finally {
    await closeApp(app);
  }
});

test(`a choice for the document is kept when the app closes, and a choice for this time is not`, async () => {
  const file = scriptFolder(`kept`, [`always`, `never`, `once`]);
  const content = [`always`, `never`, `once`]
    .map((name) => `<script src="${name}.js"></script>`)
    .join(`\n\n`);
  let { app, page } = await launchApp();
  try {
    await openDocumentWith(app, page, file, `# Title\n\n${content}\n`);
    await expect(page.locator(DIALOG)).toBeVisible();
    await page.locator(CHOICE).nth(0).selectOption(`always`);
    await page.locator(CHOICE).nth(1).selectOption(`never`);
    await page.locator(CHOICE).nth(2).selectOption(`allow-once`);
    await page.locator(APPLY).click();
    await expect.poll(() => ran(page, `always`)).toBe(1);
    await expect.poll(() => ran(page, `once`)).toBe(1);
    expect(await ran(page, `never`)).toBe(0);
  } finally {
    await closeApp(app);
  }

  ({ app, page } = await launchApp());
  try {
    await openDocumentWith(app, page, file, `# Title\n\n${content}\n`);
    await expect(page.locator(DIALOG)).toBeVisible();
    expect(await listed(page)).toEqual([
      { src: `always.js`, choice: `always` },
      { src: `never.js`, choice: `never` },
      { src: `once.js`, choice: `` },
    ]);
    await expect.poll(() => ran(page, `always`)).toBe(1);
    await page.locator(CANCEL).click();
    expect(await ran(page, `never`)).toBe(0);
    expect(await ran(page, `once`)).toBe(0);
  } finally {
    await closeApp(app);
  }
});

test(`a running script that is not allowed any more is gone from the page, and the document stays as it was`, async () => {
  const { app, page } = await launchApp();
  const changed = `# Changed\n\n<script src="mark.js"></script>\n`;
  try {
    const file = scriptFolder(`scrub`, [`mark`]);
    await openDocumentWith(app, page, file, `# Title\n\n<script src="mark.js"></script>\n`);
    await expect(page.locator(DIALOG)).toBeVisible();
    await page.locator(CHOICE).selectOption(`allow-once`);
    await page.locator(APPLY).click();
    await expect.poll(() => ran(page, `mark`)).toBe(1);

    await page.evaluate(async (content) => {
      /** @type {any} */ (window).__sameFrom = `before`;
      await window.editorAPI?.setContent(content);
      window.editorAPI?.setUnsavedChanges(true);
      const manager = /** @type {any} */ (window).__editor.undoManager;
      manager.clear();
      manager.recordChange({ type: `input`, before: `one`, after: `two`, caret: 3 });
      manager.recordChange({ type: `input`, before: `two`, after: `three`, caret: 5 });
      manager.undoStack.push({ type: `input`, before: `three`, after: `four`, timestamp: 1 });
      manager.undo();
    }, changed);

    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    await page.locator(CHOICE).selectOption(`deny-once`);
    await page.locator(APPLY).click();

    await expect
      .poll(() => documentInPage(page))
      .toEqual({
        samePage: false,
        content: changed,
        unsaved: true,
        undo: [`one>three`],
        redo: [`three>four`],
      });
    expect(await ran(page, `mark`)).toBe(0);
    await expect(page.locator(DIALOG)).toBeHidden();
  } finally {
    await page.evaluate(() => window.editorAPI?.setUnsavedChanges(false)).catch(() => {});
    await closeApp(app);
  }
});

test(`a running script whose element is taken out of the document is gone from the page`, async () => {
  const { app, page } = await launchApp();
  const changed = `# Title\n\nNo script any more.\n`;
  try {
    const file = scriptFolder(`removed`, [`mark`]);
    await openDocumentWith(app, page, file, `# Title\n\n<script src="mark.js"></script>\n`);
    await expect(page.locator(DIALOG)).toBeVisible();
    await page.locator(CHOICE).selectOption(`always`);
    await page.locator(APPLY).click();
    await expect.poll(() => ran(page, `mark`)).toBe(1);

    await page.evaluate(async (content) => {
      /** @type {any} */ (window).__sameFrom = `before`;
      await window.editorAPI?.setContent(content);
      window.editorAPI?.setUnsavedChanges(true);
      /** @type {any} */ (window).__editor.undoManager.clear();
    }, changed);

    await expect
      .poll(() => documentInPage(page))
      .toEqual({
        samePage: false,
        content: changed,
        unsaved: true,
        undo: [],
        redo: [],
      });
    expect(await ran(page, `mark`)).toBe(0);
  } finally {
    await page.evaluate(() => window.editorAPI?.setUnsavedChanges(false)).catch(() => {});
    await closeApp(app);
  }
});

test(`a document without a file can only be given a choice for this time`, async () => {
  const { app, page } = await launchApp();
  try {
    expect(await allowScriptsButton(app)).toEqual({ shown: true, enabled: false });
    await loadContent(page, `# Title\n\n<script src="./none.js"></script>\n`);
    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    const disabled = await page
      .locator(`${CHOICE} option`)
      .evaluateAll((options) =>
        options
          .filter((option) => /** @type {HTMLOptionElement} */ (option).disabled)
          .map((option) => /** @type {HTMLOptionElement} */ (option).value),
      );
    expect(disabled).toEqual([`never`, `always`]);
    await page.locator(CANCEL).click();
  } finally {
    await closeApp(app);
  }
});

test(`with the scripts setting off no script runs, nothing is asked, and the top row has no Allow Scripts button`, async () => {
  const { app, page } = await launchApp();
  /** @param {boolean} allowed */
  const allowScripts = (allowed) =>
    page.evaluate(async (value) => {
      await window.pageToBackendBridge.setSetting(`allowScripts`, value);
      document.dispatchEvent(new CustomEvent(`settings:changed`));
    }, allowed);
  try {
    await allowScripts(false);
    await expect.poll(async () => (await allowScriptsButton(app)).shown).toBe(false);

    const file = scriptFolder(`off`, [`mark`]);
    await openDocumentWith(app, page, file, `# Title\n\n<script src="mark.js"></script>\n`);
    await page.waitForTimeout(500);
    await expect(page.locator(DIALOG)).toBeHidden();
    expect(await ran(page, `mark`)).toBe(0);

    await allowScripts(true);
    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    await page.locator(CHOICE).selectOption(`allow-once`);
    await page.locator(APPLY).click();
    await expect.poll(() => ran(page, `mark`)).toBe(1);
  } finally {
    await allowScripts(true).catch(() => {});
    await closeApp(app);
  }
});
