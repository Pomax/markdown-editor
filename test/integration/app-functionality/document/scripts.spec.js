/**
 * @fileoverview Integration tests for a document's scripts: a
 * `<script src>` follows the app's scripts setting until another choice
 * is made for it for the document, the Allow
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
const ADD = `${DIALOG} .scripts-btn--add`;
const REMOVE = `${DIALOG} .scripts-btn--remove`;

/** The notice that a script element was rejected. */
const REJECTED = `#script-rejected-notice`;

/** A folder of this run's own, so no choice kept by an earlier run is found. */
const RUN_FOLDER = path.join(projectRoot, `test-results`, `scripts`, `${Date.now()}`);

/**
 * Writes a folder with script files that each count how often they ran, in
 * a property of the window named after them, and returns the path of the
 * document to write beside them.
 * @param {string} name - The folder's name
 * @param {string[]} scripts - The names of the script files, without `.js`
 * @param {string} [root] - The folder to make it in, in place of this run's own
 * @returns {string}
 */
function scriptFolder(name, scripts, root = RUN_FOLDER) {
  const folder = path.join(root, name);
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
 * @returns {Promise<Record<string, any> | null>}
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

test(`a script follows the global setting until another choice is made for it, and a script without a src is no part of the document`, async () => {
  const { app, page } = await launchApp();
  try {
    const file = scriptFolder(`once`, [`mark`]);
    await openDocumentWith(
      app,
      page,
      file,
      `# Title\n\n<script src="./mark.js"></script>\n\n<script>\nwindow.__inline = true;\n</script>\n\nText\n`,
    );
    await expect.poll(() => ran(page, `mark`)).toBe(1);
    await expect(page.locator(DIALOG)).toBeHidden();
    await expect(page.locator(REJECTED)).toBeVisible();
    await expect(page.locator(REJECTED)).toContainText(
      `A script element without a src was rejected`,
    );
    await page.locator(`${REJECTED} button`).click();
    await expect(page.locator(REJECTED)).toBeHidden();

    const markdown = await page.evaluate(() => window.editorAPI?.getContent());
    expect(markdown).toBe(`# Title\n\n<script src="./mark.js" defer></script>\n\nText\n`);
    expect(await page.evaluate(() => `__inline` in window)).toBe(false);

    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    expect(await listed(page)).toEqual([{ src: `./mark.js`, choice: `global` }]);
    const choices = await page
      .locator(`${CHOICE} option`)
      .evaluateAll((options) =>
        options.map((option) => /** @type {HTMLOptionElement} */ (option).textContent),
      );
    expect(choices).toEqual([
      `Follow global settings`,
      `Never allow for this document`,
      `Don't allow this time`,
      `Allow this time`,
      `Always allow for this document`,
    ]);
    await page.locator(CANCEL).click();
    await expect(page.locator(DIALOG)).toBeHidden();
    expect(await ran(page, `mark`)).toBe(1);
  } finally {
    await closeApp(app);
  }
});

/**
 * The document of the two tests on what is kept of a script's choice when
 * the app closes, with its script files: in a folder that is the same for
 * both, also when one of them is tried again on its own.
 * @returns {{ file: string, content: string }}
 */
function keptDocument() {
  const names = [`always`, `never`, `once`];
  const scripts = names.map((name) => `<script src="${name}.js"></script>`).join(`\n\n`);
  return {
    file: scriptFolder(`kept`, names, path.join(projectRoot, `test-results`, `scripts`)),
    content: `# Title\n\n${scripts}\n`,
  };
}

test(`a choice for the document and a choice for this time apply to the scripts they are made for`, async () => {
  const { file, content } = keptDocument();
  const { app, page } = await launchApp();
  try {
    await openDocumentWith(app, page, file, content);
    await expect.poll(() => ran(page, `once`)).toBe(1);
    await page.evaluate(() => {
      /** @type {any} */ (window).__sameFrom = `before`;
    });
    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    await page.locator(CHOICE).nth(0).selectOption(`always`);
    await page.locator(CHOICE).nth(1).selectOption(`never`);
    await page.locator(CHOICE).nth(2).selectOption(`deny-once`);
    await page.locator(APPLY).click();
    // The scripts that are not allowed any more ran: the page is replaced.
    await expect.poll(async () => (await documentInPage(page))?.samePage).toBe(false);
    await expect.poll(() => ran(page, `always`)).toBe(1);
    expect(await ran(page, `never`)).toBe(0);
    expect(await ran(page, `once`)).toBe(0);
  } finally {
    await closeApp(app);
  }
});

test(`on the next launch a choice for the document is kept, and a choice for this time is back to following the global setting`, async () => {
  const { file, content } = keptDocument();
  const { app, page } = await launchApp();
  try {
    await openDocumentWith(app, page, file, content);
    await expect.poll(() => ran(page, `always`)).toBe(1);
    await expect.poll(() => ran(page, `once`)).toBe(1);
    expect(await ran(page, `never`)).toBe(0);
    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    expect(await listed(page)).toEqual([
      { src: `always.js`, choice: `always` },
      { src: `never.js`, choice: `never` },
      { src: `once.js`, choice: `global` },
    ]);
    await page.locator(CANCEL).click();
  } finally {
    await closeApp(app);
  }
});

test(`a running script that is not allowed any more is gone from the page, and the document stays as it was`, async () => {
  const { app, page } = await launchApp();
  const changed = `# Changed\n\n<script src="mark.js" defer></script>\n`;
  try {
    const file = scriptFolder(`scrub`, [`mark`]);
    await openDocumentWith(app, page, file, `# Title\n\n<script src="mark.js"></script>\n`);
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

test(`the dialog opens for a document without scripts, with an empty list and nothing to remove`, async () => {
  const { app, page } = await launchApp();
  try {
    await loadContent(page, `# Title\n\nText\n`);
    expect(await allowScriptsButton(app)).toEqual({ shown: true, enabled: true });
    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    expect(await listed(page)).toEqual([]);
    const shown = await page.evaluate(() => {
      const body = document.querySelector(`dialog.scripts-dialog .scripts-dialog-body`);
      const list = body?.querySelector(`.scripts-list`);
      return {
        text: body?.textContent?.trim(),
        empty: list ? getComputedStyle(list, `::after`).content : null,
      };
    });
    expect(shown).toEqual({ text: ``, empty: `"This document has no scripts."` });
    await expect(page.locator(REMOVE)).toBeDisabled();
    await expect(page.locator(ADD)).toBeEnabled();
    await page.locator(CANCEL).click();
    await expect(page.locator(DIALOG)).toBeHidden();
  } finally {
    await closeApp(app);
  }
});

test(`Add script and Remove script change the dialog's list only, and the document when the dialog is applied`, async () => {
  const { app, page } = await launchApp();
  const style = `<style>\np { color: red; }\n</style>`;
  const without = `# Title\n\n${style}\n\nText\n`;
  const withScript = `# Title\n\n<script src="./mark.js" defer></script>\n\n${style}\n\nText\n`;
  const markdown = () => page.evaluate(() => window.editorAPI?.getContent());
  const unsaved = () => page.evaluate(() => window.editorAPI?.hasUnsavedChanges());
  const openDialog = async () => {
    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
  };
  try {
    const file = scriptFolder(`add`, [`mark`]);
    const script = path.join(path.dirname(file), `mark.js`);
    await openDocumentWith(app, page, file, without);

    // Adding a script and cancelling leaves the document as it was.
    await app.setFileDialogResult(script);
    await openDialog();
    await page.locator(ADD).click();
    await expect.poll(() => listed(page)).toEqual([{ src: `./mark.js`, choice: `global` }]);
    // The file dialog opened in the document's own folder.
    const asked = (await app.fileDialogs()).at(-1);
    expect(asked.defaultPath).toBe(
      await page.evaluate(() =>
        /** @type {any} */ (window).__editorFilePath.replace(/[\\/][^\\/]*$/, ``),
      ),
    );
    expect(await markdown()).toBe(without);
    await page.locator(CANCEL).click();
    await expect(page.locator(DIALOG)).toBeHidden();
    expect(await markdown()).toBe(without);
    expect(await unsaved()).toBe(false);

    // Adding a script, choosing for it and applying puts it in the
    // document, under the title and above the style element, and runs it.
    await app.setFileDialogResult(script);
    await openDialog();
    expect(await listed(page)).toEqual([]);
    await page.locator(ADD).click();
    await expect.poll(() => listed(page)).toEqual([{ src: `./mark.js`, choice: `global` }]);
    await page.locator(CHOICE).selectOption(`allow-once`);
    expect(await markdown()).toBe(without);
    await page.locator(APPLY).click();
    await expect(page.locator(DIALOG)).toBeHidden();
    await expect.poll(markdown).toBe(withScript);
    await expect.poll(() => ran(page, `mark`)).toBe(1);
    expect(await unsaved()).toBe(true);

    // Removing the script and cancelling leaves it in the document, running.
    await page.evaluate(() => {
      /** @type {any} */ (window).__sameFrom = `before`;
    });
    await openDialog();
    await expect(page.locator(REMOVE)).toBeDisabled();
    await page.locator(`${DIALOG} .scripts-src`).click();
    await expect(page.locator(REMOVE)).toBeEnabled();
    await page.locator(REMOVE).click();
    expect(await listed(page)).toEqual([]);
    await expect(page.locator(REMOVE)).toBeDisabled();
    expect(await markdown()).toBe(withScript);
    await page.locator(CANCEL).click();
    expect(await markdown()).toBe(withScript);
    expect((await documentInPage(page))?.samePage).toBe(true);

    // Removing it and applying takes it out of the document, and out of
    // the page.
    await openDialog();
    expect(await listed(page)).toEqual([{ src: `./mark.js`, choice: `allow-once` }]);
    await page.locator(`${DIALOG} .scripts-src`).click();
    await page.locator(REMOVE).click();
    expect(await markdown()).toBe(withScript);
    await page.locator(APPLY).click();
    await expect
      .poll(async () => {
        const held = await documentInPage(page);
        return held && { samePage: held.samePage, content: held.content };
      })
      .toEqual({ samePage: false, content: without });
    expect(await ran(page, `mark`)).toBe(0);
  } finally {
    await page.evaluate(() => window.editorAPI?.setUnsavedChanges(false)).catch(() => {});
    await closeApp(app);
  }
});

test(`a script written anywhere in a document is kept under its title, with defer`, async () => {
  const { app, page } = await launchApp();
  try {
    await loadContent(page, `# Title\n\nText\n\n<script src="./none.js"></script>\n\nMore\n`);
    expect(await page.evaluate(() => window.editorAPI?.getContent())).toBe(
      `# Title\n\n<script src="./none.js" defer></script>\n\nText\n\nMore\n`,
    );
    expect(await page.locator(`.editor script`).count()).toBe(0);
  } finally {
    await closeApp(app);
  }
});

test(`a script named by a full path is renamed to the path from the document's folder, and runs from there`, async () => {
  const { app, page } = await launchApp();
  try {
    const file = scriptFolder(`full`, [`mark`]);
    const other = scriptFolder(`full-other`, [`far`]);
    const here = path.join(path.dirname(file), `mark.js`);
    const there = path.join(path.dirname(other), `far.js`);
    await openDocumentWith(
      app,
      page,
      file,
      `# Title\n\n<script src="${here}"></script>\n\n<script src="${there}"></script>\n`,
    );
    expect(await page.evaluate(() => window.editorAPI?.getContent())).toBe(
      `# Title\n\n<script src="./mark.js" defer></script>\n\n<script src="../full-other/far.js" defer></script>\n`,
    );
    await expect.poll(() => ran(page, `mark`)).toBe(1);
    await expect.poll(() => ran(page, `far`)).toBe(1);
    await clickTopRowButton(app, `allow-scripts`);
    await expect(page.locator(DIALOG)).toBeVisible();
    expect(await listed(page)).toEqual([
      { src: `./mark.js`, choice: `global` },
      { src: `../full-other/far.js`, choice: `global` },
    ]);
    await page.locator(CANCEL).click();
  } finally {
    await closeApp(app);
  }
});

test(`no notice shows for a document whose scripts are all kept, and the notice goes away by itself`, async () => {
  test.setTimeout(60_000);
  const { app, page } = await launchApp();
  try {
    await loadContent(page, `# Title\n\n<script src="./none.js"></script>\n\nText\n`);
    await page.waitForTimeout(500);
    await expect(page.locator(REJECTED)).toBeHidden();

    await loadContent(
      page,
      `# Title\n\n<script>\nlet a;\n</script>\n\n<script>\nlet b;\n</script>\n\nText\n`,
    );
    await expect(page.locator(REJECTED)).toBeVisible();
    await expect(page.locator(REJECTED)).toContainText(
      `2 script elements without a src were rejected`,
    );
    await expect(page.locator(REJECTED)).toBeHidden({ timeout: 12_000 });
    expect(await page.locator(`#notices > *`).count()).toBe(0);
  } finally {
    await closeApp(app);
  }
});

test(`of the notices only the one shown last shows, and a notice that is dismissed is removed from the page`, async () => {
  const { app, page } = await launchApp();
  const CHANGED = `#file-changed-notice`;
  const rejectedScript = `# Title\n\n<script>\nlet a;\n</script>\n\nText\n`;
  /** @returns {Promise<string[]>} The ids of the notices in the page, in order. */
  const notices = () =>
    page.locator(`#notices > *`).evaluateAll((elements) => elements.map((element) => element.id));
  try {
    expect(await notices()).toEqual([]);

    await loadContent(page, rejectedScript);
    await expect(page.locator(REJECTED)).toBeVisible();
    await app.sendMenuAction(`file:changed`);
    await expect(page.locator(CHANGED)).toBeVisible();
    await expect(page.locator(REJECTED)).toBeHidden();
    expect(await notices()).toEqual([`script-rejected-notice`, `file-changed-notice`]);

    await loadContent(page, `${rejectedScript}\nMore\n`);
    await expect(page.locator(REJECTED)).toBeVisible();
    await expect(page.locator(CHANGED)).toBeHidden();
    expect(await notices()).toEqual([`file-changed-notice`, `script-rejected-notice`]);

    await page.locator(`${REJECTED} button`).click();
    await expect(page.locator(CHANGED)).toBeVisible();
    expect(await notices()).toEqual([`file-changed-notice`]);

    await page.locator(`${CHANGED} button`).click();
    await expect.poll(notices).toEqual([]);
  } finally {
    await closeApp(app);
  }
});

test(`a document without a file can only be given a choice for this time`, async () => {
  const { app, page } = await launchApp();
  try {
    expect(await allowScriptsButton(app)).toEqual({ shown: true, enabled: true });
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

test(`with the scripts setting off no script runs and the top row has no Allow Scripts button, and a script that follows the setting runs and stops with it`, async () => {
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
    await expect.poll(async () => (await allowScriptsButton(app)).shown).toBe(true);
    await expect.poll(() => ran(page, `mark`)).toBe(1);
    await expect(page.locator(DIALOG)).toBeHidden();

    // Turning the setting off takes the running script out of the page.
    await page.evaluate(() => {
      /** @type {any} */ (window).__sameFrom = `before`;
    });
    await allowScripts(false);
    await expect.poll(async () => (await documentInPage(page))?.samePage).toBe(false);
    expect(await ran(page, `mark`)).toBe(0);
  } finally {
    await allowScripts(true).catch(() => {});
    await closeApp(app);
  }
});
