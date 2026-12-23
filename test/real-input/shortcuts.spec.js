/**
 * @fileoverview Every shortcut of the user's key check, pressed on the
 * real keyboard through the Windows runner, in writing view and in source
 * view, fires exactly once: each test counts what the key does (tabs,
 * file dialogs, page loads, undo steps, pasted copies, code fences) where
 * a second firing would show, and checks the menu bar and the menus that
 * Alt, F10 and Alt plus a menu's letter open. The clipboard is put back
 * as it was afterwards. F12 opens DevTools in a window of its own, so its
 * test runs last.
 */

import { expect, test } from '@playwright/test';
import {
  REDO_SETTINGS,
  closeApp,
  launchApp,
  loadContent,
  tabLabels,
} from '../integration/test-utils.js';
import {
  HAS_RUNNER,
  NO_RUNNER,
  clientPoint,
  lookAtTheResult,
  menuState,
  runner,
  screenshotTheResult,
} from './runner.js';

test.skip(!HAS_RUNNER, NO_RUNNER);

/** Why the tests of the menu bar's keyboard access do not run. */
const NO_MENU_KEYS = `the menu bar has Alt, F10 and access keys on Windows only`;

/** @type {import('../integration/tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

/** @type {string | null} */
let savedClipboard = null;

/** The views every page and menu shortcut is pressed in. */
const VIEWS = [`writing`, `source`];

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { visible: true }));
  savedClipboard = await app.clipboard.readText();
});

test.afterEach(screenshotTheResult(() => app));
test.afterEach(lookAtTheResult);

test.afterAll(async () => {
  if (typeof savedClipboard === `string`) await app.clipboard.writeText(savedClipboard);
  await closeApp(app);
});

/**
 * @returns {Promise<string>} The active document's markdown: in source
 * view the textarea's text, which the syntax tree takes up only when the
 * view changes.
 */
function content() {
  return page.evaluate(() => {
    const source = [...document.querySelectorAll(`.editor textarea`)].find(
      (area) => area instanceof HTMLTextAreaElement && area.offsetParent !== null,
    );
    if (source instanceof HTMLTextAreaElement) return source.value;
    return window.editorAPI?.getContent() ?? ``;
  });
}

/**
 * @returns {Promise<string>} The clipboard's text, with the line endings
 * Windows gives it as newlines.
 */
async function clipboard() {
  return ((await app.clipboard.readText()) ?? ``).replace(/\r\n/g, `\n`);
}

/**
 * Brings the app to the front and presses key combinations on the real
 * keyboard.
 * @param {...string} combos
 */
function press(...combos) {
  runner(`focus`, app.pid);
  runner(`keys`, app.pid, ...combos);
}

/**
 * The point in the window's client area, in physical pixels as
 * `clientPoint` gives them, a little way into the source view's line that
 * starts with a text: where a person clicks to put the caret in that line.
 * @param {string} line
 * @returns {Promise<{ x: number, y: number }>}
 */
async function sourceLinePoint(line) {
  const area = page.locator(`.editor textarea:visible`);
  const box = await clientPoint(area);
  const offset = await area.evaluate((element, wanted) => {
    const textarea = /** @type {HTMLTextAreaElement} */ (element);
    const style = getComputedStyle(textarea);
    const lineHeight = parseFloat(style.lineHeight);
    const before = textarea.value.slice(0, textarea.value.indexOf(wanted));
    const row = before.split(`\n`).length - 1;
    const rect = textarea.getBoundingClientRect();
    return {
      dx: parseFloat(style.paddingLeft) + 40 - rect.width / 2,
      dy:
        parseFloat(style.paddingTop) +
        row * lineHeight +
        lineHeight / 2 -
        textarea.scrollTop -
        rect.height / 2,
      scale: window.devicePixelRatio,
    };
  }, line);
  return {
    x: Math.round(box.x + offset.dx * offset.scale),
    y: Math.round(box.y + offset.dy * offset.scale),
  };
}

/**
 * Text with the characters a regular expression gives a meaning to escaped.
 * @param {string} text
 * @returns {string}
 */
function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`);
}

/**
 * Brings the app to the front and pastes text with the real keyboard, as
 * a person with the text on the clipboard does.
 * @param {string} text
 */
async function paste(text) {
  await app.clipboard.writeText(text);
  press(`Control+V`);
}

/**
 * The element a view is typed into: the first block in writing view, the
 * textarea in source view.
 * @param {string} view
 */
function editTarget(view) {
  return view === `writing`
    ? page.locator(`.editor [data-node-id]:visible`).first()
    : page.locator(`.editor textarea:visible`);
}

/**
 * Loads a document in a view, clicks into it with the real mouse and puts
 * the caret at the end of its first line.
 * @param {string} view
 * @param {string} markdown
 */
async function start(view, markdown) {
  await loadContent(page, markdown);
  await page.evaluate((mode) => window.editorAPI?.setViewMode(mode), view);
  await page.locator(`.editor[data-view-mode="${view}"]:visible`).waitFor();
  const target = editTarget(view);
  await target.waitFor();
  runner(`focus`, app.pid);
  const point = await clientPoint(target);
  runner(`click`, app.pid, point.x, point.y);
  runner(`keys`, app.pid, `Control+Home`, `End`);
}

/**
 * The app's menu state.
 * @returns {{ active: boolean, items: string[] | null }}
 */
function menu() {
  return menuState(app);
}

/**
 * Waits a little longer than an action takes, so a second firing of a
 * key would have shown by the time a count is read again.
 */
function settle() {
  return page.waitForTimeout(500);
}

/**
 * Marks the page, so a reload shows as the marker being gone.
 */
async function setReloadMarker() {
  await page.evaluate(() => {
    /** @type {any} */ (window).__beforeReload = true;
  });
}

/**
 * @returns {Promise<boolean>} Whether the page still carries the marker;
 * true while the page is being replaced and cannot answer.
 */
function hasReloadMarker() {
  return page.evaluate(() => /** @type {any} */ (window).__beforeReload === true).catch(() => true);
}

/**
 * @returns {Promise<number>} How many tabs are open.
 */
async function tabCount() {
  return (await tabLabels(app)).length;
}

/**
 * @returns {Promise<number>} How many file dialogs have been shown.
 */
async function fileDialogCount() {
  return (await app.fileDialogs()).length;
}

/**
 * @returns {{ kind: string, title: string }[]} The app's dialogs that are
 * on screen, as a person sees them: sheets on its windows and dialog
 * windows.
 */
function dialogsOnScreen() {
  return runner(`dialogs`, app.pid);
}

/**
 * Presses a key that is to show a file dialog, and checks that a person
 * sees exactly one, which stays the only one, and that Escape closes it.
 * @param {string} combo
 */
async function seeOneFileDialog(combo) {
  const before = await fileDialogCount();
  press(combo);
  await expect.poll(() => dialogsOnScreen().length).toBe(1);
  await settle();
  expect(dialogsOnScreen()).toHaveLength(1);
  expect(await fileDialogCount()).toBe(before + 1);
  press(`Escape`);
  await expect.poll(() => dialogsOnScreen().length).toBe(0);
}

/**
 * Ticks or unticks the redo setting in Preferences and saves it.
 * @param {boolean} withShiftZ
 */
async function chooseRedoKey(withShiftZ) {
  await app.sendMenuAction(`edit:preferences`);
  const option = page.locator(`#redo-with-shift-z`);
  if (withShiftZ) await option.check();
  else await option.uncheck();
  await page.locator(`.preferences-btn--save`).click();
  await expect(page.locator(`.preferences-dialog[open]`)).toHaveCount(0);
}

for (const view of VIEWS) {
  test.describe(`in ${view} view`, () => {
    for (const { state, withShiftZ, rule } of REDO_SETTINGS) {
      test(`with the redo setting ${state}, ${rule}, one edit at a time`, async () => {
        await chooseRedoKey(withShiftZ);
        const text = withShiftZ
          ? `Ctrl+Z undoes each paste, Ctrl+Shift+Z redoes:`
          : `Ctrl+Z undoes each paste, Ctrl+Y redoes:`;
        try {
          await start(view, text);
          await paste(` a`);
          await page.waitForTimeout(400);
          await paste(` b`);
          await expect.poll(content).toBe(`${text} a b\n`);
          await page.waitForTimeout(400);
          press(`Control+Z`);
          await expect.poll(content).toBe(`${text} a\n`);
          press(`Control+Z`);
          await expect.poll(content).toBe(`${text}\n`);
          press(withShiftZ ? `Control+Y` : `Control+Shift+Z`);
          await settle();
          expect(await content()).toBe(`${text}\n`);
          press(withShiftZ ? `Control+Shift+Z` : `Control+Y`);
          await expect.poll(content).toBe(`${text} a\n`);
          await settle();
          expect(await content()).toBe(`${text} a\n`);
        } finally {
          await chooseRedoKey(true);
        }
      });
    }

    test(`Ctrl+A and Ctrl+C copy the block, Ctrl+V pastes it once, Ctrl+X cuts it`, async () => {
      const text = `Ctrl+A, Ctrl+C, End, Ctrl+V, then Ctrl+A, Ctrl+X.`;
      const block = view === `writing` ? text : `${text}\n`;
      const twice = `${block}${block}`;
      const pasted = view === `writing` ? `${twice}\n` : twice;
      await start(view, text);
      press(`Control+A`, `Control+C`);
      await expect.poll(clipboard).toBe(block);
      press(`End`, `Control+V`);
      await expect.poll(content).toBe(pasted);
      await settle();
      expect(await content()).toBe(pasted);
      press(`Control+A`, `Control+X`);
      await expect.poll(content).toBe(``);
      await expect.poll(clipboard).toBe(twice);
    });

    test(`Ctrl+Shift+C makes one code block`, async () => {
      const text = `Ctrl+Shift+C turns this line into one code block.`;
      const below = `A click here moves the caret out of the code block.`;
      await start(view, `${text}\n\n${below}`);
      press(`Control+Shift+C`);
      if (view === `writing`) {
        const blocks = page.locator(`.editor pre.md-code-block:visible`);
        await expect(blocks).toHaveCount(1);
        // The caret leaves the code block with a click on the line below,
        // and the block is then drawn as a person reads it, unfocused.
        const point = await clientPoint(page.locator(`.editor p:visible`, { hasText: below }));
        runner(`click`, app.pid, point.x, point.y);
        await expect(blocks).not.toHaveAttribute(`data-has-focus`);
        await settle();
        // What a person sees: one code block, holding the line under its
        // language label, in a fixed-width font on a background of its own.
        await expect(blocks).toHaveCount(1);
        await expect(blocks).toContainText(text);
        const look = await blocks.evaluate((block, line) => {
          // The element the line's text is drawn in, and the background
          // drawn behind an element: its own, or else its nearest
          // ancestor's that is not see-through.
          const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
          let textElement = block;
          while (walker.nextNode()) {
            if (walker.currentNode.textContent?.includes(line)) {
              textElement = walker.currentNode.parentElement ?? block;
              break;
            }
          }
          /** @param {Element | null} element */
          const backgroundBehind = (element) => {
            for (let at = element; at; at = at.parentElement) {
              const color = getComputedStyle(at).backgroundColor;
              if (color !== `rgba(0, 0, 0, 0)` && color !== `transparent`) return color;
            }
            return `none`;
          };
          return {
            font: getComputedStyle(textElement).fontFamily,
            background: backgroundBehind(textElement),
            pageBackground: backgroundBehind(block.parentElement),
          };
        }, text);
        expect(look.font, JSON.stringify(look)).toMatch(/mono|courier|menlo|consolas/i);
        expect(look.background, JSON.stringify(look)).not.toBe(look.pageBackground);
      } else {
        // Source view shows the markdown: the line between two fences.
        await expect
          .poll(content)
          .toMatch(new RegExp(`(^|\\n)\`\`\`[^\\n]*\\n${escape(text)}\\n\`\`\`(\\n|$)`));
        // The caret leaves the code block with a click on the line below.
        const point = await sourceLinePoint(below);
        runner(`click`, app.pid, point.x, point.y);
        await expect
          .poll(() =>
            page.evaluate((line) => {
              const area = /** @type {HTMLTextAreaElement | null} */ (
                document.querySelector(`.editor textarea:not([hidden])`)
              );
              if (!area) return false;
              const start = area.value.indexOf(line);
              return (
                area.selectionStart === area.selectionEnd &&
                area.selectionStart >= start &&
                area.selectionStart <= start + line.length
              );
            }, below),
          )
          .toBe(true);
        await settle();
        expect((await content()).split(`\`\`\``).length - 1).toBe(2);
      }
    });

    test(`Ctrl+F opens the search bar and Escape closes it`, async () => {
      await start(view, `Ctrl+F opens the search bar, and Escape closes it.`);
      press(`Control+F`);
      await expect(page.locator(`.search-bar:visible`)).toHaveCount(1);
      press(`Escape`);
      await expect(page.locator(`.search-bar:visible`)).toHaveCount(0);
    });

    test(`Ctrl+Shift+I opens the image dialog`, async () => {
      await start(view, `Ctrl+Shift+I opens the image dialog, and Escape closes it.`);
      press(`Control+Shift+I`);
      await expect(page.locator(`.image-dialog[open]`)).toHaveCount(1);
      press(`Escape`);
      await expect(page.locator(`.image-dialog[open]`)).toHaveCount(0);
    });

    test(`Ctrl+comma opens Preferences`, async () => {
      await start(view, `Ctrl+comma opens Preferences, and Escape closes it.`);
      press(`Control+Comma`);
      await expect(page.locator(`.preferences-dialog[open]`)).toHaveCount(1);
      press(`Escape`);
      await expect(page.locator(`.preferences-dialog[open]`)).toHaveCount(0);
    });

    test(`Ctrl+N opens one tab and Ctrl+W closes one`, async () => {
      await start(view, `Ctrl+N opens one new tab, and Ctrl+W closes one tab.`);
      const before = await tabCount();
      press(`Control+N`);
      await expect.poll(tabCount).toBe(before + 1);
      await settle();
      expect(await tabCount()).toBe(before + 1);
      press(`Control+W`);
      await expect.poll(tabCount).toBe(before);
      await settle();
      expect(await tabCount()).toBe(before);
    });

    test(`Ctrl+O shows the Load dialog once`, async () => {
      await start(view, `Ctrl+O shows the Load dialog exactly once.`);
      await seeOneFileDialog(`Control+O`);
    });

    test(`Ctrl+S on a new document shows the Save As dialog once`, async () => {
      await start(view, `Ctrl+S on this new document shows the Save As dialog exactly once.`);
      await seeOneFileDialog(`Control+S`);
    });

    test(`Ctrl+Shift+S shows the Save As dialog once`, async () => {
      await start(view, `Ctrl+Shift+S shows the Save As dialog exactly once.`);
      await seeOneFileDialog(`Control+Shift+S`);
    });

    test(`Ctrl+Shift+R reloads the page once`, async () => {
      await start(view, `Ctrl+Shift+R reloads the page exactly once.`);
      await setReloadMarker();
      press(`Control+Shift+R`);
      await expect.poll(hasReloadMarker, { timeout: 10_000 }).toBe(false);
      await page.waitForFunction(() => window.editorAPI !== undefined);
      // A second reload would take this new marker away again.
      await setReloadMarker();
      await page.waitForTimeout(1000);
      expect(await hasReloadMarker()).toBe(true);
    });

    test(`Alt and F10 activate the menu bar, Escape leaves it`, async () => {
      test.skip(process.platform !== `win32`, NO_MENU_KEYS);
      await start(view, `Alt and F10 each make the menu bar active, and Escape leaves it.`);
      for (const key of [`Alt`, `F10`]) {
        press(key);
        await expect.poll(() => menu().active).toBe(true);
        expect(menu().items).toBeNull();
        press(`Escape`);
        await expect.poll(() => menu().active).toBe(false);
      }
    });

    test(`Alt plus a menu's letter opens that menu`, async () => {
      test.skip(process.platform !== `win32`, NO_MENU_KEYS);
      await start(view, `Alt+F, Alt+E, Alt+V and Alt+H each open their menu.`);
      for (const [key, first] of [
        [`Alt+F`, `New`],
        [`Alt+E`, `Undo`],
        [`Alt+V`, `Writing View`],
        [`Alt+H`, `Reload`],
      ]) {
        press(key);
        await expect.poll(() => menu().items?.[0] ?? null).toBe(first);
        press(`Escape`, `Escape`);
        await expect.poll(() => menu().active).toBe(false);
      }
    });
  });
}

test(`Ctrl+2 shows source view and Ctrl+1 writing view`, async () => {
  await start(`writing`, `Ctrl+2 shows source view, and Ctrl+1 shows writing view again.`);
  press(`Control+2`);
  await expect(page.locator(`.editor[data-view-mode="source"]:visible`)).toHaveCount(1);
  press(`Control+1`);
  await expect(page.locator(`.editor[data-view-mode="writing"]:visible`)).toHaveCount(1);
});

test(`F12 opens DevTools`, async () => {
  await start(`writing`, `F12 opens DevTools.`);
  /** @returns {Promise<number>} How tall the page shown in the document is. */
  const pageHeight = () => page.evaluate(() => window.innerHeight);
  const before = await pageHeight();
  expect(await app.isDevtoolsOpen()).toBe(false);
  press(`F12`);
  // What a person sees: DevTools docked at the bottom of the document,
  // which leaves the page above it shorter than it was.
  await expect.poll(() => app.isDevtoolsOpen()).toBe(true);
  await expect.poll(pageHeight).toBeLessThan(before);
});
