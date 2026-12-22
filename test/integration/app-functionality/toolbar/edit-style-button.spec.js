/**
 * @fileoverview Integration tests for the Edit Style button and the window
 * it opens, the panel, which edits the document's style content.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  END,
  MOD,
  REDO_SETTINGS,
  clickInEditor,
  clickTab,
  clickTopRowButton,
  closeApp,
  defocusEditor,
  expectUndoAndRedo,
  launchApp,
  loadContent,
  newDocument,
  pressLetterInOtherCase,
  projectRoot,
  setSourceView,
  setWritingView,
  styleEditorPage,
  topRowButton,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

/**
 * The page of the panel that was opened last.
 * @type {import('@playwright/test').Page}
 */
let panelPage;

const LONG_DOCUMENT = [
  `# Title`,
  ...Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}`),
].join(`\n\n`);

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
});

test.afterAll(async () => {
  await closeApp(app);
});

test.beforeEach(async () => {
  if (await panelIsOpen()) await closePanel();
  await setWritingView(page);
});

/** @returns {Promise<import('../../test-utils.js').DrawnButton>} */
function editStyleButton() {
  return topRowButton(app, `edit-style`);
}

/** @returns {Promise<boolean>} */
async function panelIsOpen() {
  return (await app.windowState(`style-editor`)) !== null;
}

/**
 * Opens the panel and waits until its CSS editor has the keyboard focus.
 */
async function openPanel() {
  await clickTopRowButton(app, `edit-style`);
  panelPage = await styleEditorPage(app);
}

/**
 * Closes the panel and waits until the document's page knows it has closed.
 */
async function closePanel() {
  await page.evaluate(() => window.pageToBackendBridge.closeStyleEditor());
  await expectPanelClosed();
}

/**
 * Waits until the panel has closed, and the document's page, which is told
 * before the window is gone, knows it.
 */
async function expectPanelClosed() {
  await expect.poll(panelIsOpen).toBe(false);
  await page.evaluate(() => true);
}

/**
 * Stores the redo setting: Shift+Z, or Y.
 * @param {boolean} withShiftZ
 */
async function chooseRedoKey(withShiftZ) {
  await page.evaluate(
    (value) => window.pageToBackendBridge.setSetting(`redoWithShiftZ`, value),
    withShiftZ,
  );
}

/** The key that moves the caret to the end of the CSS in the CSS editor. */
const CSS_END = process.platform === `darwin` ? `Meta+ArrowDown` : `Control+End`;

/**
 * Gives the CSS editor the keyboard focus and moves its caret to the end of
 * the CSS.
 */
async function moveToCssEnd() {
  await cssEditor(`focus`);
  await panelPage.keyboard.press(CSS_END);
}

/**
 * The number beside the last line the panel shows.
 * @returns {Promise<string | null | undefined>}
 */
function lastLineNumber() {
  return panelPage.evaluate(() => {
    const numbers = document.querySelectorAll(`.cm-lineNumbers .cm-gutterElement`);
    return [...numbers].at(-1)?.textContent;
  });
}

/**
 * Whether the caret is drawn on the last line the panel shows.
 * @returns {Promise<boolean>}
 */
function caretIsOnLastLine() {
  return panelPage.evaluate(() => {
    const caret = document.querySelector(`.cm-cursor`);
    const line = [...document.querySelectorAll(`.cm-line`)].at(-1);
    if (!caret || !line) return false;
    const lineBox = line.getBoundingClientRect();
    const caretBox = caret.getBoundingClientRect();
    return caretBox.top >= lineBox.top - 1 && caretBox.bottom <= lineBox.bottom + 1;
  });
}

/**
 * The color of the line of the panel that holds a text, and the colors of
 * the spans in it.
 * @param {string} text
 * @returns {Promise<{ own: string, spans: string[] }>}
 */
function lineColors(text) {
  return panelPage.evaluate((wanted) => {
    const line = [...document.querySelectorAll(`.cm-line`)].find((element) =>
      element.textContent?.includes(wanted),
    );
    if (!line) throw new Error(`no line of the panel holds ${wanted}`);
    const spans = [...line.querySelectorAll(`span`)].map((span) => getComputedStyle(span).color);
    return { own: getComputedStyle(line).color, spans: [...new Set(spans)] };
  }, text);
}

/**
 * Calls a method of the CSS editor in the panel.
 * @param {string} method
 * @param {...number} args
 * @returns {Promise<any>}
 */
function cssEditor(method, ...args) {
  return panelPage.evaluate(
    ([name, values]) => /** @type {any} */ (window).cssEditor[name](...values),
    /** @type {[string, number[]]} */ ([method, args]),
  );
}

/** @returns {Promise<string>} */
function cssText() {
  return cssEditor(`value`);
}

/**
 * Whether the CSS editor has the keyboard focus.
 * @returns {Promise<boolean>}
 */
function cssEditorHasFocus() {
  return panelPage.evaluate(() => !!document.activeElement?.classList.contains(`cm-content`));
}

/** @returns {Promise<string | undefined>} */
function markdown() {
  return page.evaluate(() => window.editorAPI?.getContent());
}

/** @returns {Promise<string | undefined>} */
function headingColor() {
  return page.evaluate(() => {
    const h = /** @type {any} */ (window).__editor.container.querySelector(`h1`);
    return h ? getComputedStyle(h).color : undefined;
  });
}

/** @returns {Promise<string>} */
function documentStyle() {
  return page.evaluate(() => /** @type {any} */ (window).__editor.documentStyle());
}

test(`the Edit Style button sits to the left of the view mode toggle`, async () => {
  const toggle = (await topRowButton(app, `view-switch`)).rect;
  const button = (await editStyleButton()).rect;
  expect(button.x + button.width).toBeLessThanOrEqual(toggle.x);
  expect(Math.abs(button.y + button.height / 2 - (toggle.y + toggle.height / 2))).toBeLessThan(2);
});

test(`the Edit Style button is enabled in writing view and disabled in source view`, async () => {
  const enabled = async () => (await editStyleButton()).enabled;
  await expect.poll(enabled).toBe(true);
  await setSourceView(page);
  await expect.poll(enabled).toBe(false);
  await setWritingView(page);
  await expect.poll(enabled).toBe(true);
});

test(`the panel's window loads its CSS editor`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  const loaded = await panelPage.evaluate(() => ({
    page: document.URL.split(`/`).pop(),
    editor: typeof (/** @type {any} */ (window).cssEditor),
  }));
  expect(loaded).toEqual({ page: `style-editor.html`, editor: `object` });
});

test(`the panel shows the document's current CSS`, async () => {
  await loadContent(page, `# Title\n\n<style>\nh1 {\n  color: rgb(1, 2, 3);\n}\n</style>\n\nText`);
  await openPanel();
  expect(await panelIsOpen()).toBe(true);
  await expect.poll(cssText).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
});

test(`the panel opens with the caret at the start of the CSS`, async () => {
  await loadContent(page, `# Title\n\n<style>\nh1 {\n  color: rgb(1, 2, 3);\n}\n</style>\n\nText`);
  await openPanel();
  await expect.poll(cssText).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
  expect(await cssEditor(`selection`)).toEqual([0, 0]);
  expect(await cssEditorHasFocus()).toBe(true);
});

test(`the panel formats the CSS when it opens`, async () => {
  await loadContent(page, `# Title\n\n<style>\nh1{color:rgb(1, 2, 3)}\n</style>\n\nText`);
  await openPanel();
  await expect.poll(cssText).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
  expect(await documentStyle()).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
});

test(`the panel formats the CSS as it is typed`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  await panelPage.keyboard.type(`h1{`);
  await expect.poll(cssText).toBe(`h1 {`);
  await panelPage.keyboard.press(`Enter`);
  await expect.poll(cssText).toBe(`h1 {\n  `);
  await panelPage.keyboard.type(`color:red;`);
  await expect.poll(cssText).toBe(`h1 {\n  color: red;`);
  await panelPage.keyboard.press(`Enter`);
  await panelPage.keyboard.type(`}`);
  await expect.poll(cssText).toBe(`h1 {\n  color: red;\n}`);
  await expect.poll(documentStyle).toBe(`h1 {\n  color: red;\n}`);
});

test(`the panel formats the CSS on every edit`, async () => {
  await loadContent(page, `# Title\n\n<style>\na {\n  b: c;\n  d: e;\n}\n</style>`);
  await openPanel();
  await expect.poll(cssText).toBe(`a {\n  b: c;\n  d: e;\n}`);
  const at = (await cssText()).indexOf(`c;`) + 2;
  await cssEditor(`select`, at, at);
  await panelPage.keyboard.press(`Backspace`);
  await expect.poll(cssText).toBe(`a {\n  b: c d: e;\n}`);
});

test(`the panel's window, which stays hidden under test, takes no focus when it opens`, async () => {
  const css = `h1 {\n  color: red;\n}`;
  await loadContent(page, `# Title\n\n<style>\n${css}\n</style>\n\nText`);
  const before = (await app.styleEditorFocusEvents()).length;
  await openPanel();
  await expect.poll(cssText).toBe(css);
  expect((await app.styleEditorFocusEvents()).slice(before)).toEqual([]);
});

test(`the Edit menu's Select All, Cut, Copy and Paste act on the panel`, async () => {
  const css = `h1 {\n  color: red;\n}`;
  await loadContent(page, `# Title\n\n<style>\n${css}\n</style>\n\nText`);
  await openPanel();
  await expect.poll(cssText).toBe(css);

  await app.menu.click([`Edit`, `Select All`]);
  await expect.poll(() => cssEditor(`selection`)).toEqual([0, css.length]);
  expect(await cssEditorHasFocus()).toBe(true);

  await app.menu.click([`Edit`, `Copy`]);
  await app.menu.click([`Edit`, `Cut`]);
  await app.menu.click([`Edit`, `Paste`]);
  expect((await app.sentKeystrokes()).slice(-3)).toEqual([`Ctrl+C`, `Ctrl+X`, `Ctrl+V`]);
  expect(await cssEditorHasFocus()).toBe(true);

  const at = css.indexOf(`red`);
  await cssEditor(`select`, at, at + 3);
  await panelPage.keyboard.press(`${MOD}+x`);
  await expect.poll(cssText).toBe(`h1 {\n  color: ;\n}`);
  await panelPage.keyboard.press(`${MOD}+v`);
  await expect.poll(cssText).toBe(css);
  await expect.poll(documentStyle).toBe(css);
  expect(await markdown()).toContain(`Text`);
});

test(`typing in the panel applies to the document live`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  await panelPage.keyboard.type(`h1 { color: rgb(0, 128, 0); }`);
  expect(await panelIsOpen()).toBe(true);
  await expect.poll(headingColor).toBe(`rgb(0, 128, 0)`);
  expect(await markdown()).toBe(
    `# Title\n\n<style>\nh1 {\n  color: rgb(0, 128, 0);\n}\n</style>\n\nText\n`,
  );
});

test(`the element in view keeps its position on screen while typing changes the layout`, async () => {
  await loadContent(page, LONG_DOCUMENT);
  await defocusEditor(page);
  const before = await page.evaluate(() => {
    const editor = /** @type {any} */ (window).__editor;
    const scroller = editor.container.parentElement;
    scroller.scrollTop = scroller.scrollHeight / 2;
    const box = scroller.getBoundingClientRect();
    const centre = box.top + box.height / 2;
    let best = editor.container;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const el of editor.container.querySelectorAll(`[data-node-id]`)) {
      const rect = el.getBoundingClientRect();
      const distance = Math.abs(rect.top + rect.height / 2 - centre);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = el;
      }
    }
    return {
      id: best.dataset.nodeId,
      top: best.getBoundingClientRect().top - box.top,
      scrollTop: scroller.scrollTop,
    };
  });

  await openPanel();
  await panelPage.keyboard.type(`p { margin-top: 40px; }`);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const p = /** @type {any} */ (window).__editor.container.querySelector(`p`);
        return getComputedStyle(p).marginTop;
      }),
    )
    .toBe(`40px`);

  const after = await page.evaluate((id) => {
    const editor = /** @type {any} */ (window).__editor;
    const scroller = editor.container.parentElement;
    const el = editor.container.querySelector(`[data-node-id="${id}"]`);
    return {
      top: el.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
      scrollTop: scroller.scrollTop,
    };
  }, before.id);
  expect(after.scrollTop).toBeGreaterThan(before.scrollTop);
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
});

for (const setting of REDO_SETTINGS) {
  test(`with the redo setting ${setting.state}, in the panel ${setting.rule}`, async () => {
    const formatted = `h1 {\n  color: rgb(255, 0, 0);\n}`;
    await chooseRedoKey(setting.withShiftZ);
    try {
      await loadContent(page, `# Title\n\nText`);
      await openPanel();
      await panelPage.keyboard.type(`h1 { color: rgb(255, 0, 0); }`);
      await expect.poll(cssText).toBe(formatted);
      await panelPage.keyboard.press(`${MOD}+z`);
      await expect.poll(cssText).not.toBe(formatted);
      await expect.poll(documentStyle).toBe(await cssText());
      await cssEditor(`redo`);
      await expect.poll(cssText).toBe(formatted);
      await expectUndoAndRedo(panelPage, cssText, setting);
      await expect.poll(documentStyle).toBe(formatted);
    } finally {
      await chooseRedoKey(true);
    }
  });

  test(`with the redo setting ${setting.state}, the Edit menu's Undo and Redo act on the panel while it has focus`, async () => {
    const formatted = `h1 {\n  color: rgb(255, 0, 0);\n}`;
    await chooseRedoKey(setting.withShiftZ);
    try {
      await loadContent(page, `# Title\n\nText`);
      await clickInEditor(page, page.locator(`.editor p`, { hasText: `Text` }));
      await page.keyboard.press(END);
      await page.keyboard.type(` more`);
      await openPanel();
      await panelPage.keyboard.type(`h1 { color: rgb(255, 0, 0); }`);
      await expect.poll(cssText).toBe(formatted);

      await app.menu.click([`Edit`, `Undo`]);
      await expect.poll(cssText).not.toBe(formatted);
      expect(await markdown()).toContain(`Text more`);

      await app.menu.click([`Edit`, `Redo`]);
      await expect.poll(cssText).toBe(formatted);
      expect(await markdown()).toContain(`Text more`);
      await expect.poll(documentStyle).toBe(formatted);
    } finally {
      await chooseRedoKey(true);
    }
  });
}

test(`an open panel follows the redo setting from on to off and back to on`, async () => {
  const [on, off] = REDO_SETTINGS;
  const formatted = `h1 {\n  color: rgb(255, 0, 0);\n}`;
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  await panelPage.keyboard.type(`h1 { color: rgb(255, 0, 0); }`);
  await expect.poll(cssText).toBe(formatted);
  try {
    for (const setting of [on, off, on]) {
      await chooseRedoKey(setting.withShiftZ);
      await expectUndoAndRedo(panelPage, cssText, setting);
    }
  } finally {
    await chooseRedoKey(true);
  }
});

test(`the panel's letter shortcuts go by the letter, whatever its case`, async () => {
  const css = `h1 {\n  color: red;\n}`;
  await loadContent(page, `# Title\n\n<style>\n${css}\n</style>\n\nText`);
  await openPanel();
  await expect.poll(cssText).toBe(css);
  await pressLetterInOtherCase(panelPage, { letter: `A`, shift: false });
  await expect.poll(() => cssEditor(`selection`)).toEqual([0, css.length]);
  await moveToCssEnd();
  await expect.poll(() => cssEditor(`selection`)).toEqual([css.length, css.length]);
  await pressLetterInOtherCase(panelPage, { letter: `A`, shift: true });
  await panelPage.waitForTimeout(200);
  expect(await cssEditor(`selection`)).toEqual([css.length, css.length]);
});

test(`the panel's symbol shortcuts go by the symbol the layout gives the key, wherever the key is`, async () => {
  const css = `h1 {\n  color: red;\n}`;
  await loadContent(page, `# Title\n\n<style>\n${css}\n</style>\n\nText`);
  await openPanel();
  await expect.poll(cssText).toBe(css);
  await panelPage.evaluate((mac) => {
    const held = { ctrlKey: !mac, metaKey: mac };
    const init = { key: `/`, code: `Comma`, keyCode: 188, bubbles: true, cancelable: true };
    document.activeElement?.dispatchEvent(new KeyboardEvent(`keydown`, { ...init, ...held }));
  }, process.platform === `darwin`);
  await expect.poll(cssText).toBe(`/* h1 { */\n  color: red;\n}`);
});

test(`the panel numbers its lines`, async () => {
  await loadContent(page, `# Title\n\n<style>\na {\n  b: c;\n}\n</style>`);
  await openPanel();
  await expect.poll(lastLineNumber).toBe(`3`);
  await moveToCssEnd();
  await panelPage.keyboard.press(`Enter`);
  await expect.poll(lastLineNumber).toBe(`5`);
});

test(`the caret is drawn on the line it is in when the panel scrolls`, async () => {
  const rules = Array.from(
    { length: 40 },
    (_, i) =>
      `.rule-${i} {\n  /* rule ${i} */\n  color: rgb(1, 2, 3) !important;\n  --long-property-${i}: "${`x`.repeat(120)}";\n}`,
  ).join(`\n\n`);
  const fixture = await fs.readFile(
    path.join(projectRoot, `test`, `fixtures`, `script.md`),
    `utf-8`,
  );
  for (const source of [`# Title\n\n<style>\n${rules}\n</style>`, fixture]) {
    if (await panelIsOpen()) await closePanel();
    await loadContent(page, source);
    await openPanel();
    await moveToCssEnd();
    await expect.poll(caretIsOnLastLine).toBe(true);
  }
});

test(`the panel highlights the CSS`, async () => {
  const formatted = `h1 {\n  color: rgb(1, 2, 3) !important;\n}`;
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  await panelPage.keyboard.type(`h1 { color: rgb(1, 2, 3) !important; }`);
  await expect.poll(cssText).toBe(formatted);
  const colors = await lineColors(`rgb`);
  expect(colors.spans.filter((color) => color !== colors.own).length).toBeGreaterThanOrEqual(2);
});

test(`typing in the panel leaves the document's undo history unchanged`, async () => {
  await loadContent(page, `# Title\n\nText`);
  const undoCount = () =>
    page.evaluate(() => /** @type {any} */ (window).__editor.undoManager.getUndoCount());
  const before = await undoCount();
  await openPanel();
  await panelPage.keyboard.type(`h1 { color: rgb(0, 0, 255); }`);
  await expect.poll(documentStyle).toBe(`h1 {\n  color: rgb(0, 0, 255);\n}`);
  expect(await undoCount()).toBe(before);
});

test(`the document can be scrolled and clicked while the panel is open`, async () => {
  await loadContent(page, LONG_DOCUMENT);
  await defocusEditor(page);
  await openPanel();

  const target = await page.locator(`.editor p`, { hasText: /^Paragraph 2$/ }).boundingBox();
  if (!target) throw new Error(`the paragraph must be visible`);
  await page.mouse.click(target.x + 5, target.y + target.height / 2);
  await expect
    .poll(() =>
      page.evaluate(() => /** @type {any} */ (window).__editor.getCurrentBlockNode()?.content),
    )
    .toBe(`Paragraph 2`);

  const scroller = page.locator(`.editor-container`);
  const start = await scroller.evaluate((el) => el.scrollTop);
  await page.keyboard.press(`PageDown`);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(start);
  expect(await panelIsOpen()).toBe(true);
});

test(`closing the panel keeps the edited CSS in the document`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  await panelPage.keyboard.type(`h1 { color: rgb(0, 0, 255); }`);
  await expect.poll(documentStyle).toBe(`h1 {\n  color: rgb(0, 0, 255);\n}`);
  await closePanel();
  await expect.poll(headingColor).toBe(`rgb(0, 0, 255)`);
  expect(await markdown()).toBe(
    `# Title\n\n<style>\nh1 {\n  color: rgb(0, 0, 255);\n}\n</style>\n\nText\n`,
  );
});

test(`clicking the Edit Style button while the panel is open closes it`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  await clickTopRowButton(app, `edit-style`);
  await expectPanelClosed();
  await openPanel();
  expect(await panelIsOpen()).toBe(true);
});

test(`switching to source view closes the panel`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  await clickTopRowButton(app, `view-switch`);
  await page.locator(`.editor[data-view-mode="source"]`).waitFor();
  await expectPanelClosed();
});

test(`source view shows the style block between the title and the rest of the document`, async () => {
  await loadContent(page, `# Title\n\nText\n\n<style>\na { b: c; }\n</style>`);
  await setSourceView(page);
  await expect(page.locator(`.editor textarea`)).toHaveValue(
    `# Title\n\n<style>\na { b: c; }\n</style>\n\nText\n`,
  );
});

test(`a style block pasted in writing view is merged into the style node in document order`, async () => {
  await loadContent(page, `# Title\n\n<style>\na { b: 1; }\n</style>\n\nText`);
  await clickInEditor(page, page.locator(`.editor p`, { hasText: `Text` }));
  await page.keyboard.press(END);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData(`text/plain`, `\n\n<style>\nc { d: 2; }\n</style>`);
    const paste = new InputEvent(`beforeinput`, {
      inputType: `insertFromPaste`,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(paste, `dataTransfer`, { value: data });
    /** @type {any} */ (window).__editor.container.dispatchEvent(paste);
  });
  await expect
    .poll(markdown)
    .toBe(`# Title\n\n<style>\na { b: 1; }\nc { d: 2; }\n</style>\n\nText\n`);
});

test(`switching tabs points the panel at the new tab's style content`, async () => {
  await loadContent(page, `# One\n\n<style>\nh1 { --tab: one; }\n</style>`);
  await newDocument(app);
  await page.evaluate(() =>
    window.editorAPI?.setContent(`# Two\n\n<style>\nh1 { --tab: two; }\n</style>`),
  );
  await openPanel();
  await expect.poll(cssText).toBe(`h1 {\n  --tab: two;\n}`);

  await clickTab(app, 0);
  await expect.poll(cssText).toBe(`h1 {\n  --tab: one;\n}`);
  await moveToCssEnd();
  await panelPage.keyboard.type(` h1 { --edited: yes; }`);
  await expect.poll(documentStyle).toBe(`h1 {\n  --tab: one;\n}\n\nh1 {\n  --edited: yes;\n}`);
});

test(`an edit typed in the Edit Style window just before a tab switch reaches the document it was typed for`, async () => {
  await newDocument(app);
  await loadContent(page, `# One\n\n<style>\nh1 { --tab: one; }\n</style>`);
  await newDocument(app);
  await loadContent(page, `# Two\n\n<style>\nh1 { --tab: two; }\n</style>`);
  await openPanel();
  await expect.poll(cssText).toBe(`h1 {\n  --tab: two;\n}`);
  const invoke = (/** @type {string} */ command, /** @type {object} */ args) =>
    panelPage.evaluate(
      ([name, values]) => /** @type {any} */ (window).__TAURI_INTERNALS__.invoke(name, values),
      /** @type {[string, object]} */ ([command, args]),
    );
  const { id } = await invoke(`style_editor_ready`, {});

  await clickTab(app, -2);
  await expect.poll(cssText).toBe(`h1 {\n  --tab: one;\n}`);
  await invoke(`style_editor_changed`, { css: `h1 {\n  --tab: two, edited;\n}`, id });

  await clickTab(app, -1);
  await expect.poll(documentStyle).toBe(`h1 {\n  --tab: two, edited;\n}`);
  await clickTab(app, -2);
  await expect.poll(documentStyle).toBe(`h1 {\n  --tab: one;\n}`);
});

test(`the Edit Style window closes when a document in source view is shown`, async () => {
  await newDocument(app);
  await loadContent(page, `# Source\n\nText`);
  await setSourceView(page);
  await newDocument(app);
  await setWritingView(page);
  await loadContent(page, `# Writing\n\nText`);
  await openPanel();
  await clickTab(app, -2);
  await expectPanelClosed();
});

test(`typing in the panel does not wait for the document`, async () => {
  const formatted = `h1 {\n  color: rgb(0, 128, 0);\n}`;
  await loadContent(page, `# Title\n\nText`);
  await openPanel();
  let blocked = true;
  const unblocked = page
    .evaluate(() => {
      const end = performance.now() + 2000;
      while (performance.now() < end);
    })
    .then(() => {
      blocked = false;
    });
  await panelPage.keyboard.type(`h1 { color: rgb(0, 128, 0); }`);
  await expect.poll(cssText, { intervals: [10] }).toBe(formatted);
  expect(blocked).toBe(true);
  await unblocked;
  await expect.poll(headingColor).toBe(`rgb(0, 128, 0)`);
});
