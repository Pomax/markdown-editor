/**
 * @fileoverview Integration tests for the Edit Style button and the panel
 * it opens, which edits the document's style content.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  END,
  MOD,
  clickInEditor,
  closeApp,
  defocusEditor,
  launchApp,
  loadContent,
  projectRoot,
  setSource2View,
  setWritingView,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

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
  if (await panel().isVisible()) await page.locator(`.style-editor-dialog-close`).click();
  await setWritingView(page);
});

/** @returns {import('@playwright/test').Locator} */
function editStyleButton() {
  return page.locator(`.toolbar-edit-style`);
}

/** @returns {import('@playwright/test').Locator} */
function panel() {
  return page.locator(`.style-editor-dialog`);
}

/** The key that redoes in the CSS editor. */
const REDO = process.platform === `darwin` ? `Meta+Shift+z` : `Control+y`;

/** The key that moves the caret to the end of the CSS in the CSS editor. */
const CSS_END = process.platform === `darwin` ? `Meta+ArrowDown` : `Control+End`;

/**
 * Gives the CSS editor the keyboard focus and moves its caret to the end of
 * the CSS.
 */
async function moveToCssEnd() {
  await cssEditor(`focus`);
  await page.keyboard.press(CSS_END);
}

/**
 * The number beside the last line the panel shows.
 * @returns {Promise<string | null | undefined>}
 */
function lastLineNumber() {
  return page.evaluate(() => {
    const frame = /** @type {HTMLIFrameElement} */ (document.querySelector(`.style-editor-frame`));
    const numbers = frame.contentDocument?.querySelectorAll(`.cm-lineNumbers .cm-gutterElement`);
    return [...(numbers ?? [])].at(-1)?.textContent;
  });
}

/**
 * Whether the caret is drawn on the last line the panel shows.
 * @returns {Promise<boolean>}
 */
function caretIsOnLastLine() {
  return page.evaluate(() => {
    const frame = /** @type {HTMLIFrameElement} */ (document.querySelector(`.style-editor-frame`));
    const caret = frame.contentDocument?.querySelector(`.cm-cursor`);
    const line = [...(frame.contentDocument?.querySelectorAll(`.cm-line`) ?? [])].at(-1);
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
  return page.evaluate((wanted) => {
    const frame = /** @type {HTMLIFrameElement} */ (document.querySelector(`.style-editor-frame`));
    const line = [...(frame.contentDocument?.querySelectorAll(`.cm-line`) ?? [])].find((element) =>
      element.textContent?.includes(wanted),
    );
    if (!line) throw new Error(`no line of the panel holds ${wanted}`);
    const spans = [...line.querySelectorAll(`span`)].map((span) => getComputedStyle(span).color);
    return { own: getComputedStyle(line).color, spans: [...new Set(spans)] };
  }, text);
}

/**
 * Calls a method of the CSS editor in the panel, once there is one.
 * @param {string} method
 * @param {...number} args
 * @returns {Promise<any>}
 */
function cssEditor(method, ...args) {
  return page.evaluate(
    ([name, values]) => {
      const frame = /** @type {HTMLIFrameElement} */ (
        document.querySelector(`.style-editor-frame`)
      );
      return /** @type {any} */ (frame.contentWindow).cssEditor?.[name](...values);
    },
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
  return page.evaluate(() => {
    const frame = /** @type {HTMLIFrameElement} */ (document.querySelector(`.style-editor-frame`));
    const inner = frame.contentDocument?.activeElement;
    return document.activeElement === frame && !!inner?.classList.contains(`cm-content`);
  });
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
  const toggle = await page.locator(`.toolbar-view-mode-toggle`).boundingBox();
  const button = await editStyleButton().boundingBox();
  if (!toggle || !button) throw new Error(`the toggle and the button must be visible`);
  expect(button.x + button.width).toBeLessThanOrEqual(toggle.x);
  expect(Math.abs(button.y + button.height / 2 - (toggle.y + toggle.height / 2))).toBeLessThan(2);
});

test(`the Edit Style button is enabled in writing view and disabled in source view`, async () => {
  await expect(editStyleButton()).toBeEnabled();
  await setSource2View(page);
  await expect(editStyleButton()).toBeDisabled();
  await setWritingView(page);
  await expect(editStyleButton()).toBeEnabled();
});

test(`the panel's frame loads its CSS editor`, async () => {
  await page.evaluate(() => {
    /** @type {string[]} */
    const failures = [];
    /** @type {any} */ (window).__frameFailures = failures;
    document.addEventListener(`securitypolicyviolation`, (event) =>
      failures.push(`${event.effectiveDirective} blocked ${event.blockedURI}`),
    );
    window.addEventListener(`unhandledrejection`, (event) => failures.push(String(event.reason)));
  });
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  const frameState = () =>
    page.evaluate(() => {
      const frame = /** @type {HTMLIFrameElement | null} */ (
        document.querySelector(`.style-editor-frame`)
      );
      return {
        failures: /** @type {any} */ (window).__frameFailures,
        page: frame?.contentDocument?.URL.split(`/`).pop(),
        editor: typeof (/** @type {any} */ (frame?.contentWindow)?.cssEditor),
      };
    });
  await expect
    .poll(frameState, { timeout: 2_000 })
    .toEqual({ failures: [], page: `style-editor.html`, editor: `object` });
});

test(`the panel shows the document's current CSS`, async () => {
  await loadContent(page, `# Title\n\n<style>\nh1 {\n  color: rgb(1, 2, 3);\n}\n</style>\n\nText`);
  await editStyleButton().click();
  await expect(panel()).toBeVisible();
  await expect.poll(cssText).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
});

test(`the panel opens with the caret at the start of the CSS`, async () => {
  await loadContent(page, `# Title\n\n<style>\nh1 {\n  color: rgb(1, 2, 3);\n}\n</style>\n\nText`);
  await editStyleButton().click();
  await expect.poll(cssText).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
  expect(await cssEditor(`selection`)).toEqual([0, 0]);
  expect(await cssEditorHasFocus()).toBe(true);
});

test(`the panel formats the CSS when it opens`, async () => {
  await loadContent(page, `# Title\n\n<style>\nh1{color:rgb(1, 2, 3)}\n</style>\n\nText`);
  await editStyleButton().click();
  await expect.poll(cssText).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
  expect(await documentStyle()).toBe(`h1 {\n  color: rgb(1, 2, 3);\n}`);
});

test(`the panel formats the CSS as it is typed`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`h1{`);
  await expect.poll(cssText).toBe(`h1 {`);
  await page.keyboard.press(`Enter`);
  await expect.poll(cssText).toBe(`h1 {\n  `);
  await page.keyboard.type(`color:red;`);
  await expect.poll(cssText).toBe(`h1 {\n  color: red;`);
  await page.keyboard.press(`Enter`);
  await page.keyboard.type(`}`);
  await expect.poll(cssText).toBe(`h1 {\n  color: red;\n}`);
  expect(await documentStyle()).toBe(`h1 {\n  color: red;\n}`);
});

test(`the panel formats the CSS on every edit`, async () => {
  await loadContent(page, `# Title\n\n<style>\na {\n  b: c;\n  d: e;\n}\n</style>`);
  await editStyleButton().click();
  await expect.poll(cssText).toBe(`a {\n  b: c;\n  d: e;\n}`);
  const at = (await cssText()).indexOf(`c;`) + 2;
  await cssEditor(`select`, at, at);
  await page.keyboard.press(`Backspace`);
  await expect.poll(cssText).toBe(`a {\n  b: c d: e;\n}`);
});

test(`the Edit menu's Select All, Cut, Copy and Paste act on the panel`, async () => {
  const css = `h1 {\n  color: red;\n}`;
  await loadContent(page, `# Title\n\n<style>\n${css}\n</style>\n\nText`);
  await editStyleButton().click();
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
  await page.keyboard.press(`${MOD}+x`);
  await expect.poll(cssText).toBe(`h1 {\n  color: ;\n}`);
  await page.keyboard.press(`${MOD}+v`);
  await expect.poll(cssText).toBe(css);
  expect(await documentStyle()).toBe(css);
  expect(await markdown()).toContain(`Text`);
});

test(`typing in the panel applies to the document live`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`h1 { color: rgb(0, 128, 0); }`);
  await expect(panel()).toBeVisible();
  expect(await headingColor()).toBe(`rgb(0, 128, 0)`);
  expect(await markdown()).toBe(
    `# Title\n\n<style>\nh1 {\n  color: rgb(0, 128, 0);\n}\n</style>\n\nText`,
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

  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`p { margin-top: 40px; }`);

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

test(`undo and redo work inside the panel`, async () => {
  const formatted = `h1 {\n  color: rgb(255, 0, 0);\n}`;
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`h1 { color: rgb(255, 0, 0); }`);
  await expect.poll(cssText).toBe(formatted);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(cssText).not.toBe(formatted);
  expect(await documentStyle()).toBe(await cssText());
  await page.keyboard.press(REDO);
  await expect.poll(cssText).toBe(formatted);
  expect(await documentStyle()).toBe(formatted);
});

test(`the Edit menu's Undo and Redo act on the panel while it has focus`, async () => {
  const formatted = `h1 {\n  color: rgb(255, 0, 0);\n}`;
  await loadContent(page, `# Title\n\nText`);
  await clickInEditor(page, page.locator(`#editor p`, { hasText: `Text` }));
  await page.keyboard.press(END);
  await page.keyboard.type(` more`);
  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`h1 { color: rgb(255, 0, 0); }`);
  await expect.poll(cssText).toBe(formatted);

  await app.sendMenuAction(`edit:undo`);
  await expect.poll(cssText).not.toBe(formatted);
  expect(await markdown()).toContain(`Text more`);

  await app.sendMenuAction(`edit:redo`);
  await expect.poll(cssText).toBe(formatted);
  expect(await markdown()).toContain(`Text more`);
  expect(await documentStyle()).toBe(formatted);
});

test(`the panel numbers its lines`, async () => {
  await loadContent(page, `# Title\n\n<style>\na {\n  b: c;\n}\n</style>`);
  await editStyleButton().click();
  await expect.poll(lastLineNumber).toBe(`3`);
  await moveToCssEnd();
  await page.keyboard.press(`Enter`);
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
    if (await panel().isVisible()) await page.locator(`.style-editor-dialog-close`).click();
    await loadContent(page, source);
    await editStyleButton().click();
    await expect.poll(cssEditorHasFocus).toBe(true);
    await moveToCssEnd();
    await expect.poll(caretIsOnLastLine).toBe(true);
  }
});

test(`the panel highlights the CSS`, async () => {
  const formatted = `h1 {\n  color: rgb(1, 2, 3) !important;\n}`;
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`h1 { color: rgb(1, 2, 3) !important; }`);
  await expect.poll(cssText).toBe(formatted);
  const colors = await lineColors(`rgb`);
  expect(colors.spans.filter((color) => color !== colors.own).length).toBeGreaterThanOrEqual(2);
});

test(`typing in the panel leaves the document's undo history unchanged`, async () => {
  await loadContent(page, `# Title\n\nText`);
  const undoCount = () =>
    page.evaluate(() => /** @type {any} */ (window).__editor.undoManager.getUndoCount());
  const before = await undoCount();
  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`h1 { color: rgb(0, 0, 255); }`);
  await expect.poll(documentStyle).toBe(`h1 {\n  color: rgb(0, 0, 255);\n}`);
  expect(await undoCount()).toBe(before);
});

test(`the document can be scrolled and clicked while the panel is open`, async () => {
  await loadContent(page, LONG_DOCUMENT);
  await defocusEditor(page);
  await editStyleButton().click();
  await expect(panel()).toBeVisible();

  const target = await page.locator(`#editor p`, { hasText: /^Paragraph 2$/ }).boundingBox();
  if (!target) throw new Error(`the paragraph must be visible`);
  await page.mouse.click(target.x + 5, target.y + target.height / 2);
  await expect
    .poll(() =>
      page.evaluate(() => /** @type {any} */ (window).__editor.getCurrentBlockNode()?.content),
    )
    .toBe(`Paragraph 2`);

  const scroller = page.locator(`#editor-container`);
  const start = await scroller.evaluate((el) => el.scrollTop);
  await page.keyboard.press(`PageDown`);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(start);
  await expect(panel()).toBeVisible();
});

test(`closing the panel keeps the edited CSS in the document`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  await expect.poll(cssEditorHasFocus).toBe(true);
  await page.keyboard.type(`h1 { color: rgb(0, 0, 255); }`);
  await expect.poll(documentStyle).toBe(`h1 {\n  color: rgb(0, 0, 255);\n}`);
  await page.locator(`.style-editor-dialog-close`).click();
  await expect(panel()).toBeHidden();
  expect(await headingColor()).toBe(`rgb(0, 0, 255)`);
  expect(await markdown()).toBe(
    `# Title\n\n<style>\nh1 {\n  color: rgb(0, 0, 255);\n}\n</style>\n\nText`,
  );
});

test(`clicking the Edit Style button while the panel is open closes it`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  await expect(panel()).toBeVisible();
  await editStyleButton().click();
  await expect(panel()).toBeHidden();
});

test(`switching to source view closes the panel`, async () => {
  await loadContent(page, `# Title\n\nText`);
  await editStyleButton().click();
  await expect(panel()).toBeVisible();
  await page.locator(`.toolbar-view-mode-toggle`).click();
  await page.locator(`#editor[data-view-mode="source2"]`).waitFor();
  await expect(panel()).toBeHidden();
});

test(`source view shows the style block between the title and the rest of the document`, async () => {
  await loadContent(page, `# Title\n\nText\n\n<style>\na { b: c; }\n</style>`);
  await setSource2View(page);
  await expect(page.locator(`#editor textarea`)).toHaveValue(
    `# Title\n\n<style>\na { b: c; }\n</style>\n\nText`,
  );
});

test(`a style block pasted in writing view is merged into the style node in document order`, async () => {
  await loadContent(page, `# Title\n\n<style>\na { b: 1; }\n</style>\n\nText`);
  await clickInEditor(page, page.locator(`#editor p`, { hasText: `Text` }));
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
    .toBe(`# Title\n\n<style>\na { b: 1; }\nc { d: 2; }\n</style>\n\nText`);
});

test(`switching tabs points the panel at the new tab's style content`, async () => {
  await loadContent(page, `# One\n\n<style>\nh1 { --tab: one; }\n</style>`);
  await page.evaluate(() => document.dispatchEvent(new CustomEvent(`file:new`)));
  await page.waitForTimeout(300);
  await page.evaluate(() =>
    window.editorAPI?.setContent(`# Two\n\n<style>\nh1 { --tab: two; }\n</style>`),
  );
  await editStyleButton().click();
  await expect.poll(cssText).toBe(`h1 {\n  --tab: two;\n}`);

  await page.locator(`#tab-bar .tab-button`).first().click();
  await expect.poll(cssText).toBe(`h1 {\n  --tab: one;\n}`);
  await moveToCssEnd();
  await page.keyboard.type(` h1 { --edited: yes; }`);
  await expect.poll(documentStyle).toBe(`h1 {\n  --tab: one;\n}\n\nh1 {\n  --edited: yes;\n}`);
});
