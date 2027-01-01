/**
 * @fileoverview Every test that uses the clipboard: the app's, and those
 * of the page in Firefox. No other spec file has one, and this file runs
 * in the `firefox-solo` project of playwright.config.js, with nothing
 * beside it, so that nothing else writes to the clipboard while it runs.
 *
 * Verifies that pasting text in both source and writing views:
 * - Inserts the text at the cursor position
 * - Re-parses pasted markdown so structure is preserved
 * - Handles multi-line paste correctly
 * - Replaces a selection when one is active
 * - Handles CRLF line endings
 *
 * Pasting image data writes it to a `<uuid4>.png` file next to a document
 * on disk and puts the image in the document, and in a document that is
 * not on disk pastes a line of text instead.
 *
 * Also: pasting lists in the source view, copying a typed character
 * reference from the writing view, cutting the caret's line when nothing
 * is selected, cutting and pasting in the Edit Style
 * panel, Copy File Path of the tab context menu, and pasting and cutting
 * on the page in Firefox.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { startServer, stopServer } from '../../test-http-server.js';
import {
  END,
  HOME,
  MOD,
  activeTabLabel,
  clickInEditor,
  clickTopRowButton,
  closeApp,
  documentStyleOf,
  editorText,
  launchApp,
  loadContent,
  openDocument,
  openDocumentWith,
  panelCssEditor,
  panelCssEditorHasFocus,
  projectRoot,
  resetPage,
  rightClickTab,
  setSourceView,
  setWritingView,
  styleEditorPage,
  treeCursorTextAround,
  typeAndGetCursor,
  typeText,
  writingViewTextAroundCaret,
} from '../../test-utils.js';

/**
 * A 2 by 2 red image, as RGBA bytes.
 * @type {number[]}
 */
const RED_PIXELS = Array.from({ length: 4 }, () => [255, 0, 0, 255]).flat();

/**
 * The first eight bytes of every PNG file.
 * @type {Buffer}
 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The markdown a pasted image is given, capturing its UUID v4.
 * @type {RegExp}
 */
const PASTED_IMAGE =
  /!\[alt text here\]\(\.\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.png\)/;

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
 * Write text to the system clipboard via the app's clipboard API.
 * @param {string} text
 */
async function writeClipboard(text) {
  await app.clipboard.writeText(text);
}

/**
 * Get the raw markdown content from the editor via the public API.
 * @returns {Promise<string>}
 */
async function getMarkdown() {
  return page.evaluate(() => window.editorAPI?.getContent() ?? ``);
}
// Force every test in this file into one serial worker so that concurrent
// clipboard writes from other workers cannot race with ours.
test.describe.configure({ mode: `serial` });

test.describe(`Paste in source view`, () => {
  test(`multi-line paste with CRLF line endings normalizes to LF in source view`, async () => {
    await loadContent(page, `\n`);
    await setSourceView(page);

    const textarea = page.locator(`.editor textarea`);
    await textarea.click();

    await writeClipboard(`first\r\n\r\nsecond\r\n\r\nthird`);
    await page.keyboard.press(`${MOD}+v`);

    await expect(textarea).toHaveValue(/first/);

    const text = await textarea.inputValue();
    expect(text).toBe(`first\n\nsecond\n\nthird`);
  });
});

test.describe(`Paste in writing view`, () => {
  test(`single-line paste inserts text at cursor`, async () => {
    await loadContent(page, `hello world`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);
    await page.keyboard.press(END);

    await writeClipboard(` appended`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const md = await getMarkdown();
    expect(md).toContain(`hello world appended`);
  });

  // A paste at the end of a code block that has fences of three backticks:
  // what is pasted, the text pasted, and how many backticks the code
  // block's fences have after the paste.
  for (const [
    pastedDescription,
    pastedText,
    outerFenceCount,
  ] of /** @type {[string, string, number][]} */ ([
    [`a code block with fences of three backticks`, `\n\`\`\`js\ninner\n\`\`\``, 4],
    [`a code block with fences of five backticks`, `\n\`\`\`\`\`\ninner\n\`\`\`\`\``, 6],
    [`text without a code block`, `\ninner \`code\``, 3],
  ])) {
    test(`pasting ${pastedDescription} into a code block with fences of three backticks leaves the outer block with fences of ${outerFenceCount}`, async () => {
      await loadContent(page, `\`\`\`\nouter\n\`\`\`\n\nafter`);
      await setWritingView(page);

      await clickInEditor(page, page.locator(`.editor .md-code-block .md-content`));
      await page.keyboard.press(END);

      await writeClipboard(pastedText);
      await page.keyboard.press(`${MOD}+v`);

      const outerFence = `\``.repeat(outerFenceCount);
      const documentAfterPaste = `${outerFence}\nouter${pastedText}\n${outerFence}\n\nafter`;
      await expect.poll(getMarkdown).toContain(documentAfterPaste);
      // The opening fence has no backtick more than expected.
      expect((await getMarkdown()).startsWith(`${outerFence}\n`)).toBe(true);

      // Parsed again from its markdown, the document is still one code
      // block with the pasted text in it, followed by the paragraph.
      await setSourceView(page);
      await setWritingView(page);
      await expect(page.locator(`.editor .md-code-block`)).toHaveCount(1);
      expect(await getMarkdown()).toContain(documentAfterPaste);
    });
  }

  test(`multi-line paste creates correct node structure`, async () => {
    await loadContent(page, `start`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);
    await page.keyboard.press(END);

    await writeClipboard(`\n\n## Sub Heading\n\nBody text`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(300);

    const md = await getMarkdown();
    expect(md).toContain(`start`);
    expect(md).toContain(`## Sub Heading`);
    expect(md).toContain(`Body text`);
  });

  test(`pasting markdown heading into paragraph creates a heading node`, async () => {
    await loadContent(page, `\n`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);

    await writeClipboard(`# This is a heading`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const nodeType = await page.evaluate(() => {
      const tree = /** @type {any} */ (window).__editor?.syntaxTree;
      if (!tree) return;
      return tree.children[0]?.type;
    });
    expect(nodeType).toBe(`heading1`);
  });

  test(`paste replaces active selection`, async () => {
    await loadContent(page, `select this text`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);
    await page.keyboard.press(`${MOD}+a`);

    await writeClipboard(`replacement`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const md = await getMarkdown();
    expect(md).toContain(`replacement`);
    expect(md).not.toContain(`select this text`);
  });

  test(`paste does not trigger a full render`, async () => {
    await loadContent(page, `alpha\n\nbeta\n\ngamma`);
    await setWritingView(page);

    const lines = page.locator(`.editor [data-node-id]`);
    await clickInEditor(page, lines.nth(1));
    await page.keyboard.press(END);

    // Instrument fullRender AFTER clicking so click-triggered renders
    // don't produce false positives.
    await page.evaluate(() => {
      const editor = /** @type {any} */ (window).__editor;
      editor.pasteTestFullRenderCount = 0;
      const origFullRender = editor.fullRender.bind(editor);
      editor.fullRender = (/** @type {any[]} */ ...args) => {
        editor.pasteTestFullRenderCount++;
        return origFullRender(...args);
      };
    });

    await writeClipboard(` extra`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(200);

    const count = await page.evaluate(
      () => /** @type {any} */ (window).__editor.pasteTestFullRenderCount,
    );
    expect(count).toBe(0);

    const md = await getMarkdown();
    expect(md).toContain(`beta extra`);
  });

  test(`multi-line paste with CRLF line endings works correctly`, async () => {
    await loadContent(page, `\n`);
    await setWritingView(page);

    const line = page.locator(`.editor [data-node-id]`).first();
    await clickInEditor(page, line);

    await writeClipboard(`first\r\n\r\nsecond\r\n\r\nthird`);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(300);

    const md = await getMarkdown();
    expect(md).toContain(`first`);
    expect(md).toContain(`second`);
    expect(md).toContain(`third`);
  });

  /**
   * The text of each paragraph, heading and list item the writing view
   * draws, in the order they are drawn in.
   * @returns {Promise<string[]>}
   */
  function drawnBlocks() {
    return page.evaluate(() =>
      [
        ...document.querySelectorAll(`.editor :is(p, li, h1, h2, h3, h4, h5, h6)[data-node-id]`),
      ].map((element) => (element.textContent ?? ``).trim()),
    );
  }

  for (const [what, pasted, blocks] of /** @type {[string, string, string[]][]} */ ([
    [`paragraphs`, `\n\none\n\ntwo\n\nthree\n\nfour`, [`one`, `two`, `three`, `four`]],
    [
      `a list item followed by paragraphs`,
      `\n\n- item\n\none\n\ntwo\n\nthree`,
      [`item`, `one`, `two`, `three`],
    ],
    [
      `paragraphs with a list item among them`,
      `\n\none\n\n- item\n\ntwo\n\nthree\n\nfour`,
      [`one`, `item`, `two`, `three`, `four`],
    ],
  ])) {
    test(`every block of pasted ${what} is drawn, in order, where it was pasted`, async () => {
      await loadContent(page, `start\n\nmiddle\n\nend`);
      await setWritingView(page);
      await clickInEditor(page, page.locator(`.editor [data-node-id]`).nth(1));
      await page.keyboard.press(END);

      await writeClipboard(pasted);
      await page.keyboard.press(`${MOD}+v`);

      await expect.poll(getMarkdown).toContain(blocks[blocks.length - 1]);
      await expect.poll(drawnBlocks).toEqual([`start`, `middle`, ...blocks, `end`]);
    });
  }

  /**
   * Two sections of a document: a heading, a paragraph, a list of six
   * items, three paragraphs, a heading and two paragraphs.
   * @type {string}
   */
  const TWO_SECTIONS = [
    `### Small`,
    `Remember when text editors were a few hundred KB, maybe a single digit number of MB for the really fancy ones? I miss those days.`,
    [
      `- MarkdownPage2 takes up 60+ MB`,
      `- MarkText takes up 200+ MB`,
      `- Typora takes up 300+ MB`,
      `- Obsidian takes up 300+ MB`,
      `- Zettlr takes up 500+ MB`,
      `- Joplin can take up 800+ MB`,
    ].join(`\n`),
    `Electron is one hell of a drug. It'd have been fine if it were a shared lib that was "install once, everything dynamically links to it", but it can't be that because V8 constantly changes, and no one bothered to write properly tooling against it to allow linking against a "minimum API version" so if you have electron v143, your electron v81 app goes "obviously I can use this". Nope: every electron app is basically an independent Chrome install. Fun times!`,
    `And look, no one who ever wanted to "just edit a markdown document" went "Sure they're big but it's an entire desktop publishing suite, which is exactly what I want to edit this near-plain-text document". So this editor is small. It takes up 4ish MB. And that's _still_ at least twice what I think an editor like this should be.`,
    `And yes, of course, if you're on Linux you may need to install the GTK Webview component which means the "total footprint" is more than a few MB, but that's at least a normal, shared library. Heck, more likely than not you already have it installed because other applications rely on it, too.`,
    `### Standalone.`,
    `If you don't want to install hundreds of megabytes just to open a bloody text file, you _definitely_ don't want to have to install that editor *as admin/superuser*, and then trust that its auto-update task—which it also installed with admin/superuser rights—won't get abused at some point.`,
    `So we're keeping this simple: it's a boring old standalone application. Download the release (or compile it yourself), put it somewhere convenient (or shortcut/symlink to it), and then just... run that. The end.`,
  ].join(`\n\n`);

  test(`two sections with a list in the first, pasted into an empty document, are drawn in the order they were pasted in`, async () => {
    await loadContent(page, `\n`);
    await setWritingView(page);
    await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());

    await writeClipboard(TWO_SECTIONS);
    await page.keyboard.press(`${MOD}+v`);

    await expect.poll(getMarkdown).toContain(`The end.`);
    const drawn = await drawnBlocks();
    expect(drawn).toHaveLength(14);
    expect(drawn[0]).toBe(`Small`);
    expect(drawn[8]).toMatch(/^Electron is one hell of a drug\./);
    expect(drawn[9]).toMatch(/^And look, /);
    expect(drawn[11]).toBe(`Standalone.`);
    expect(drawn[13]).toMatch(/The end\.$/);
    await page.evaluate(() => /** @type {any} */ (window).__editor.fullRender());
    expect(await drawnBlocks()).toEqual(drawn);
  });
});

test.describe(`Paste image data`, () => {
  test(`pasting an image into a document not on disk pastes a line of text`, async () => {
    await loadContent(page, `\n`);
    await setWritingView(page);
    await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());

    await app.clipboard.writeImage(2, 2, RED_PIXELS);
    await page.keyboard.press(`${MOD}+v`);

    await expect
      .poll(getMarkdown)
      .toContain(`you can only paste images into documents that exist on disk`);
  });

  test(`pasting an image in the writing view writes a uuid4 PNG and opens the image dialog on it`, async ({}, testInfo) => {
    const file = testInfo.outputPath(`paste-writing.md`);
    await setWritingView(page);
    await openDocumentWith(app, page, file, `text\n`);
    await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());
    await page.keyboard.press(END);

    await app.clipboard.writeImage(2, 2, RED_PIXELS);
    await page.keyboard.press(`${MOD}+v`);

    await expect.poll(getMarkdown).toMatch(PASTED_IMAGE);
    const name = `${(await getMarkdown()).match(PASTED_IMAGE)?.[1]}.png`;
    expect(fs.readFileSync(path.join(path.dirname(file), name)).subarray(0, 8)).toEqual(
      PNG_SIGNATURE,
    );
    await expect(page.locator(`.image-dialog[open]`)).toBeVisible();
    await expect(page.locator(`#image-src`)).toHaveValue(`./${name}`);
    await page.locator(`.image-btn--cancel`).click();
  });

  test(`pasting an image in the source view writes a uuid4 PNG and selects its alt text`, async ({}, testInfo) => {
    const file = testInfo.outputPath(`paste-source.md`);
    await openDocumentWith(app, page, file, `text\n`);
    await page.evaluate(() => window.editorAPI?.setViewMode(`source`));
    const textarea = page.locator(`.editor textarea`);
    await textarea.click();

    await app.clipboard.writeImage(2, 2, RED_PIXELS);
    await page.keyboard.press(`${MOD}+v`);

    await expect(textarea).toHaveValue(PASTED_IMAGE);
    const name = `${(await textarea.inputValue()).match(PASTED_IMAGE)?.[1]}.png`;
    expect(fs.readFileSync(path.join(path.dirname(file), name)).subarray(0, 8)).toEqual(
      PNG_SIGNATURE,
    );
    const selected = await textarea.evaluate((element) => {
      const area = /** @type {HTMLTextAreaElement} */ (element);
      return area.value.slice(area.selectionStart, area.selectionEnd);
    });
    expect(selected).toBe(`alt text here`);
  });
});

test.describe(`Paste of lists in source view`, () => {
  test(`pasting multi-line markdown with list items creates correct nodes`, async () => {
    // Start with an empty paragraph: the user's exact scenario
    await loadContent(page, `\n`);
    await setSourceView(page);

    // Focus the textarea
    const textarea = page.locator(`.editor textarea`);
    await textarea.click();
    await page.waitForTimeout(200);

    // Write the full multi-line content to the clipboard and paste via Ctrl+V.
    const pasteText = `test\n\n1. one\n2. two\n3. three`;
    await app.clipboard.writeText(pasteText);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(300);

    const value = await textarea.inputValue();
    expect(value).toContain(`test`);
    expect(value).toContain(`1. one`);
    expect(value).toContain(`2. two`);
    expect(value).toContain(`3. three`);
  });

  test(`pasting multi-line markdown with CRLF line endings parses correctly`, async () => {
    await loadContent(page, `\n`);
    await setSourceView(page);

    const textarea = page.locator(`.editor textarea`);
    await textarea.click();
    await page.waitForTimeout(200);

    // Use \r\n (Windows clipboard line endings)
    const pasteText = `test\r\n\r\n1. one\r\n2. two\r\n3. three`;
    await app.clipboard.writeText(pasteText);
    await page.keyboard.press(`${MOD}+v`);
    await page.waitForTimeout(300);

    const value = await textarea.inputValue();
    expect(value).toContain(`1. one`);
    expect(value).toContain(`2. two`);
    expect(value).toContain(`3. three`);
  });
});

test.describe(`Copy in the writing view`, () => {
  test(`typing "this &larr; a" shows an arrow with the caret after what was typed`, async () => {
    await typeAndGetCursor(page, `this &larr;`);
    expect(await writingViewTextAroundCaret(page, 20, 20)).toMatchObject({
      before: `this ←`,
      after: ``,
    });
    expect(await treeCursorTextAround(page, 20, 20)).toEqual({
      type: `paragraph`,
      before: `this ←`,
      after: ``,
    });

    for (const ch of ` a`) {
      await page.keyboard.press(ch);
      await page.waitForTimeout(50);
    }
    expect(await writingViewTextAroundCaret(page, 20, 20)).toMatchObject({
      before: `this ← a`,
      after: ``,
    });
    expect(await treeCursorTextAround(page, 20, 20)).toEqual({
      type: `paragraph`,
      before: `this ← a`,
      after: ``,
    });

    await page.keyboard.press(`Shift+${HOME}`);
    await page.keyboard.press(`${MOD}+c`);
    await expect.poll(() => app.clipboard.readText()).toBe(`this ← a`);

    await setSourceView(page);
    const srcText = await page.locator(`.editor textarea`).inputValue();
    expect(srcText).toContain(`this ← a`);
  });
});

test.describe(`Cut with no selection`, () => {
  test(`in the source view, cuts the line the caret is on with its line break`, async () => {
    await loadContent(page, `first\n\nsecond\n\nthird`);
    await setSourceView(page);
    const textarea = page.locator(`.editor textarea`);
    await textarea.click();
    await textarea.evaluate((el) =>
      /** @type {HTMLTextAreaElement} */ (el).setSelectionRange(9, 9),
    );

    await page.keyboard.press(`${MOD}+x`);
    await expect(textarea).toHaveValue(`first\n\n\nthird\n`);
    await expect.poll(() => app.clipboard.readText()).toBe(`second\n`);
    expect(
      await textarea.evaluate((el) => /** @type {HTMLTextAreaElement} */ (el).selectionStart),
    ).toBe(7);
  });

  test(`in the source view, cuts the last line with the line break before it`, async () => {
    await loadContent(page, `first\n\nsecond`);
    await setSourceView(page);
    const textarea = page.locator(`.editor textarea`);
    await textarea.click();
    await expect(textarea).toHaveValue(`first\n\nsecond\n`);
    await textarea.evaluate((el) =>
      /** @type {HTMLTextAreaElement} */ (el).setSelectionRange(15, 15),
    );

    await page.keyboard.press(`${MOD}+x`);
    await expect(textarea).toHaveValue(`first\n\nsecond`);
    await expect.poll(() => app.clipboard.readText()).toBe(`\n`);
  });

  for (const [name, line] of [
    [`paragraph`, `second`],
    [`heading`, `## second`],
    [`list item`, `- second`],
  ]) {
    test(`in the writing view, cuts a ${name} as its markdown line`, async () => {
      await loadContent(page, `first\n\n${line}\n\nthird`);
      await setWritingView(page);
      await clickInEditor(
        page,
        page.locator(`.editor [data-node-id]`, { hasText: `second` }).first(),
      );

      await page.keyboard.press(`${MOD}+x`);
      await expect.poll(getMarkdown).toBe(`first\n\nthird\n`);
      await expect.poll(() => app.clipboard.readText()).toBe(`${line}\n`);
    });
  }

  test(`in a code block in the writing view, cuts only the caret's code line`, async () => {
    await loadContent(page, `\`\`\`\none\ntwo\nthree\n\`\`\``);
    await setWritingView(page);
    await clickInEditor(page, page.locator(`.editor [data-node-id]`, { hasText: `two` }).first());
    await page.keyboard.press(HOME);
    const around = await treeCursorTextAround(page, 20, 20);
    expect(around?.type).toBe(`code-block`);
    const cutLine = (around?.before ?? ``).split(`\n`).length - 1;
    const lines = [`one`, `two`, `three`];

    await page.keyboard.press(`${MOD}+x`);
    await expect
      .poll(getMarkdown)
      .toBe(`\`\`\`\n${lines.filter((_, index) => index !== cutLine).join(`\n`)}\n\`\`\`\n`);
    await expect.poll(() => app.clipboard.readText()).toBe(`${lines[cutLine]}\n`);
  });
});

test.describe(`Cut and paste in the Edit Style panel`, () => {
  test.afterEach(async () => {
    await page.evaluate(() => window.pageToBackendBridge.closeStyleEditor());
    await expect.poll(() => app.windowState(`style-editor`)).toBe(null);
  });

  test(`the Edit menu's Select All, Cut, Copy and Paste act on the panel`, async () => {
    const css = `h1 {\n  color: red;\n}`;
    await setWritingView(page);
    await loadContent(page, `# Title\n\n<style>\n${css}\n</style>\n\nText`);
    await clickTopRowButton(app, `edit-style`);
    const panelPage = await styleEditorPage(app);
    const cssText = () => panelCssEditor(panelPage, `value`);
    await expect.poll(cssText).toBe(css);

    await app.menu.click([`Edit`, `Select All`]);
    await expect.poll(() => panelCssEditor(panelPage, `selection`)).toEqual([0, css.length]);
    expect(await panelCssEditorHasFocus(panelPage)).toBe(true);

    await app.menu.click([`Edit`, `Copy`]);
    await app.menu.click([`Edit`, `Cut`]);
    await app.menu.click([`Edit`, `Paste`]);
    expect((await app.sentKeystrokes()).slice(-3)).toEqual([`Ctrl+C`, `Ctrl+X`, `Ctrl+V`]);
    expect(await panelCssEditorHasFocus(panelPage)).toBe(true);

    const at = css.indexOf(`red`);
    await panelCssEditor(panelPage, `select`, at, at + 3);
    await panelPage.keyboard.press(`${MOD}+x`);
    await expect.poll(cssText).toBe(`h1 {\n  color: ;\n}`);
    await panelPage.keyboard.press(`${MOD}+v`);
    await expect.poll(cssText).toBe(css);
    await expect.poll(() => documentStyleOf(page)).toBe(css);
    expect(await getMarkdown()).toContain(`Text`);
  });
});

test.describe(`Copy File Path`, () => {
  const readmePath = path.join(projectRoot, `README.md`);
  const detailsPath = path.join(projectRoot, `test`, `fixtures`, `details.md`);

  test.beforeAll(async () => {
    await openDocument(app, page, readmePath);
    await openDocument(app, page, detailsPath);
  });

  test(`Copy File Path copies the path of the tab that was right-clicked`, async () => {
    await expect.poll(() => activeTabLabel(app)).toBe(`details.md`);
    await rightClickTab(app, `README.md`);
    expect(await app.contextMenu.click(`Copy File Path`)).toBe(true);
    await expect
      .poll(() => app.clipboard.readText())
      .toBe(path.toNamespacedPath(fs.realpathSync.native(readmePath)));

    await rightClickTab(app, `details.md`);
    expect(await app.contextMenu.click(`Copy File Path`)).toBe(true);
    await expect
      .poll(() => app.clipboard.readText())
      .toBe(path.toNamespacedPath(fs.realpathSync.native(detailsPath)));
  });
});

test.describe(`On the page in Firefox`, () => {
  /** @type {import('node:http').Server} */
  let server;

  /** @type {string} */
  let baseURL;

  test.beforeAll(async () => {
    ({ server, baseURL } = await startServer());
  });

  test.afterAll(async () => {
    await stopServer(server);
  });

  test.afterEach(async ({ page }) => {
    await resetPage(page);
  });

  test(`editor page height grows when content exceeds initial min-height`, async ({ page }) => {
    await page.goto(baseURL);

    // Wait for the editor to initialize
    await page.waitForSelector(`.editor [data-node-id]`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor);

    // Measure the initial height of the editor (should be the A4 min-height)
    const initialHeight = await editor.evaluate(
      (el) => /** @type {HTMLElement} */ (el).offsetHeight,
    );
    expect(initialHeight).toBeGreaterThan(0);

    // Paste enough lines to exceed the initial page height.
    const lineCount = 80;
    const lines = Array.from({ length: lineCount }, (_, i) => `Line ${i + 1}`).join(`\n`);
    await page.evaluate((text) => navigator.clipboard.writeText(text), lines);
    await page.keyboard.press(`${MOD}+v`);

    // The editor height should now be greater than the initial min-height
    const expandedHeight = await editor.evaluate(
      (el) => /** @type {HTMLElement} */ (el).offsetHeight,
    );
    expect(expandedHeight).toBeGreaterThan(initialHeight);
  });

  test(`pasting with a selection replaces the selected text`, async ({ page }) => {
    await page.goto(baseURL);
    await page.waitForSelector(`.editor [data-node-id]`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor);

    await typeText(page, `hello world`);

    // Select "hello"
    await page.keyboard.press(HOME);
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press(`Shift+ArrowRight`);
    }

    // Copy "hello" (sets clipboard)
    await page.keyboard.press(`${MOD}+c`);

    // Move to end and type more
    await page.keyboard.press(END);
    await typeText(page, ` test`);

    // Now select "test" at the end
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press(`Shift+ArrowLeft`);
    }

    // Paste: should replace "test" with "hello"
    await page.keyboard.press(`${MOD}+v`);

    const content = await editorText(page);
    expect(content).toBe(`hello world hello`);
  });

  test(`cut removes selected text and puts it on clipboard`, async ({ page }) => {
    await page.goto(baseURL);
    await page.waitForSelector(`.editor [data-node-id]`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor);

    await typeText(page, `hello world`);

    // Select "world"
    await page.keyboard.press(END);
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press(`Shift+ArrowLeft`);
    }

    // Cut
    await page.keyboard.press(`${MOD}+x`);

    // "world" should be gone: read via evaluate to preserve trailing space
    let content = await page.evaluate(
      () => document.querySelector(`.editor [data-node-id]`)?.textContent ?? ``,
    );
    expect(content).toBe(`hello `);

    // Paste at end: should paste "world" back
    await page.keyboard.press(END);
    await page.keyboard.press(`${MOD}+v`);

    content = await editorText(page);
    expect(content).toBe(`hello world`);
  });

  test(`cut with no selection removes the caret's line and puts it on clipboard`, async ({
    page,
  }) => {
    await page.goto(baseURL);
    await page.waitForSelector(`.editor [data-node-id]`);

    const editor = page.locator(`.editor`);
    await clickInEditor(page, editor);

    await typeText(page, `hello world`);
    await page.keyboard.press(`${MOD}+x`);
    await expect.poll(() => editorText(page)).toBe(``);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`hello world\n`);
  });
});
