/**
 * @fileoverview Integration tests for Ctrl+A select-all cycling and
 * delete/backspace removal of empty elements after selection delete.
 */

import { expect, test } from '@playwright/test';
import {
  MOD,
  clickInEditor,
  clickWritingViewBetween,
  closeApp,
  launchApp,
  loadContent,
} from '../../test-utils.js';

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
 * Presses Ctrl/Cmd+A and returns the text it selected.
 * @returns {Promise<string>}
 */
async function pressSelectAll() {
  await page.keyboard.press(`${MOD}+a`);
  return page.evaluate(() => window.getSelection()?.toString() ?? ``);
}

test.describe(`Select-All Cycling`, () => {
  test(`first Ctrl+A selects current paragraph content`, async () => {
    await loadContent(page, `Hello world\n\nSecond paragraph`);
    const editor = page.locator(`#editor`);

    // Click into the first paragraph
    const firstLine = editor.locator(`[data-node-id]`, { hasText: `Hello world` }).first();
    await clickInEditor(page, firstLine);

    // First Ctrl+A — selects the paragraph
    await page.keyboard.press(`${MOD}+a`);

    const selectedText = await page.evaluate(() => window.getSelection()?.toString());
    expect(selectedText).toBe(`Hello world`);
  });

  test(`second Ctrl+A on paragraph (no parent) selects entire document`, async () => {
    await loadContent(page, `Hello world\n\nSecond paragraph`);
    const editor = page.locator(`#editor`);

    const firstLine = editor.locator(`[data-node-id]`, { hasText: `Hello world` }).first();
    await clickInEditor(page, firstLine);

    // First Ctrl+A — selects the paragraph
    await page.keyboard.press(`${MOD}+a`);
    // Second Ctrl+A — no parent group, so selects entire document
    await page.keyboard.press(`${MOD}+a`);

    const selectedText = await page.evaluate(() => window.getSelection()?.toString());
    // Should contain content from both paragraphs
    expect(selectedText).toContain(`Hello world`);
    expect(selectedText).toContain(`Second paragraph`);
  });

  test(`first Ctrl+A on list item selects item, second selects list run`, async () => {
    await loadContent(page, `Before\n\n- apple\n- banana\n- cherry\n\nAfter`);
    const editor = page.locator(`#editor`);

    // Click into the "banana" list item
    const bananaLine = editor.locator(`[data-node-id]`, { hasText: `banana` }).first();
    await clickInEditor(page, bananaLine);

    // First Ctrl+A — selects just "banana"
    await page.keyboard.press(`${MOD}+a`);
    let selectedText = await page.evaluate(() => window.getSelection()?.toString());
    expect(selectedText).toBe(`banana`);

    // Second Ctrl+A — selects the entire list run
    await page.keyboard.press(`${MOD}+a`);
    selectedText = await page.evaluate(() => window.getSelection()?.toString());
    expect(selectedText).toContain(`apple`);
    expect(selectedText).toContain(`banana`);
    expect(selectedText).toContain(`cherry`);
  });

  test(`third Ctrl+A on list item selects entire document`, async () => {
    await loadContent(page, `Before\n\n- apple\n- banana\n- cherry\n\nAfter`);
    const editor = page.locator(`#editor`);

    const bananaLine = editor.locator(`[data-node-id]`, { hasText: `banana` }).first();
    await clickInEditor(page, bananaLine);

    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`${MOD}+a`);

    const selectedText = await page.evaluate(() => window.getSelection()?.toString());
    expect(selectedText).toContain(`Before`);
    expect(selectedText).toContain(`After`);
  });

  test(`repeated Ctrl+A on a nested list item climbs one indent level at a time`, async () => {
    await loadContent(
      page,
      `Before\n\n- apple\n  - banana\n    - cherry\n  - damson\n- elder\n\nAfter`,
    );
    await clickWritingViewBetween(page, `cher`, `ry`);

    expect(await pressSelectAll()).toBe(`cherry`);

    let selected = await pressSelectAll();
    expect(selected).toContain(`banana`);
    expect(selected).toContain(`cherry`);
    expect(selected).not.toContain(`apple`);
    expect(selected).not.toContain(`damson`);

    selected = await pressSelectAll();
    expect(selected).toContain(`apple`);
    expect(selected).toContain(`damson`);
    expect(selected).not.toContain(`elder`);

    selected = await pressSelectAll();
    expect(selected).toContain(`apple`);
    expect(selected).toContain(`elder`);
    expect(selected).not.toContain(`Before`);

    selected = await pressSelectAll();
    expect(selected).toContain(`Before`);
    expect(selected).toContain(`After`);
  });

  test(`repeated Ctrl+A in a nested quote climbs one quote at a time`, async () => {
    await loadContent(page, `Before\n\n> outer\n>\n> > deep one\n> >\n> > deep two\n\nAfter`);
    await clickWritingViewBetween(page, `deep o`, `ne`);

    expect(await pressSelectAll()).toBe(`deep one`);

    let selected = await pressSelectAll();
    expect(selected).toContain(`deep one`);
    expect(selected).toContain(`deep two`);
    expect(selected).not.toContain(`outer`);

    selected = await pressSelectAll();
    expect(selected).toContain(`outer`);
    expect(selected).toContain(`deep two`);
    expect(selected).not.toContain(`Before`);

    selected = await pressSelectAll();
    expect(selected).toContain(`Before`);
    expect(selected).toContain(`After`);
  });

  test(`first Ctrl+A in a table cell selects the cell, second selects the table`, async () => {
    await loadContent(page, `| Name | Age |\n| --- | --- |\n| Alice | 30 |\n| Bob | 25 |`);
    await clickWritingViewBetween(page, `Ali`, `ce`);

    expect(await pressSelectAll()).toBe(`Alice`);

    const selected = await pressSelectAll();
    expect(selected).toContain(`Name`);
    expect(selected).toContain(`Alice`);
    expect(selected).toContain(`Bob`);
  });

  test(`Ctrl+A in a paragraph selects the paragraph, then its section, then the document`, async () => {
    await loadContent(
      page,
      `# One\n\nintro\n\n## Two\n\nbefore\n\nmiddle\n\nafter\n\n# Three\n\nend`,
    );
    await clickWritingViewBetween(page, `mid`, `dle`);

    expect(await pressSelectAll()).toBe(`middle`);

    let selected = await pressSelectAll();
    expect(selected).toContain(`Two`);
    expect(selected).toContain(`before`);
    expect(selected).toContain(`after`);
    expect(selected).not.toContain(`intro`);
    expect(selected).not.toContain(`Three`);

    selected = await pressSelectAll();
    expect(selected).toContain(`One`);
    expect(selected).toContain(`end`);
  });

  test(`clicking resets the cycling level`, async () => {
    await loadContent(page, `Hello world\n\nSecond paragraph`);
    const editor = page.locator(`#editor`);

    const firstLine = editor.locator(`[data-node-id]`, { hasText: `Hello world` }).first();
    await clickInEditor(page, firstLine);

    // Ctrl+A then click → resets, next Ctrl+A should select node again
    await page.keyboard.press(`${MOD}+a`);
    await clickInEditor(page, firstLine);
    await page.keyboard.press(`${MOD}+a`);

    const selectedText = await page.evaluate(() => window.getSelection()?.toString());
    expect(selectedText).toBe(`Hello world`);
  });

  test(`first Ctrl+A on heading selects heading content`, async () => {
    await loadContent(page, `## My Heading\n\nSome text`);
    const editor = page.locator(`#editor`);

    const heading = editor.locator(`[data-node-id]`, { hasText: `My Heading` }).first();
    await clickInEditor(page, heading);

    await page.keyboard.press(`${MOD}+a`);

    const selectedText = await page.evaluate(() => window.getSelection()?.toString());
    expect(selectedText).toBe(`My Heading`);
  });
});

test.describe(`Delete Empty Elements`, () => {
  test(`Ctrl+A then Backspace on single paragraph removes it, leaves empty doc`, async () => {
    await loadContent(page, `Only paragraph`);
    const editor = page.locator(`#editor`);

    const line = editor.locator(`[data-node-id]`).first();
    await clickInEditor(page, line);

    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`Backspace`);

    // Document should have a single empty paragraph (not a lingering empty heading etc.)
    const content = await page.evaluate(() => window.editorAPI?.getContent());
    expect(content?.trim()).toBe(``);

    // Should still have one editable line in the DOM
    const lineCount = await editor.locator(`[data-node-id]`).count();
    expect(lineCount).toBe(1);
  });

  test(`Ctrl+A then Delete on heading removes it, cursor moves to adjacent node`, async () => {
    await loadContent(page, `## Heading\n\nNext paragraph`);
    const editor = page.locator(`#editor`);

    const heading = editor.locator(`[data-node-id]`, { hasText: `Heading` }).first();
    await clickInEditor(page, heading);

    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`Delete`);

    const content = await page.evaluate(() => window.editorAPI?.getContent());
    // The heading should be gone, only the paragraph remains
    expect(content).not.toContain(`## Heading`);
    expect(content).not.toContain(`Heading`);
    expect(content?.trim()).toContain(`Next paragraph`);
  });

  test(`Ctrl+A then Backspace on list item removes it from list`, async () => {
    await loadContent(page, `- first\n- second\n- third`);
    const editor = page.locator(`#editor`);

    const secondItem = editor.locator(`[data-node-id]`, { hasText: `second` }).first();
    await clickInEditor(page, secondItem);

    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`Backspace`);

    const content = await page.evaluate(() => window.editorAPI?.getContent());
    expect(content).not.toContain(`second`);
    expect(content).toContain(`first`);
    expect(content).toContain(`third`);
  });

  test(`Ctrl+A then Backspace on blockquote removes it`, async () => {
    await loadContent(page, `Before\n\n> Quoted text\n\nAfter`);
    const editor = page.locator(`#editor`);

    const quote = editor.locator(`[data-node-id]`, { hasText: `Quoted text` }).first();
    await clickInEditor(page, quote);

    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`Backspace`);

    const content = await page.evaluate(() => window.editorAPI?.getContent());
    expect(content).not.toContain(`Quoted text`);
    expect(content).toContain(`Before`);
    expect(content).toContain(`After`);
  });

  test(`select-all document then delete leaves single empty paragraph`, async () => {
    await loadContent(page, `## Heading\n\nParagraph\n\n- item`);
    const editor = page.locator(`#editor`);

    const heading = editor.locator(`[data-node-id]`, { hasText: `Heading` }).first();
    await clickInEditor(page, heading);

    // Cycle to document-level select-all
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`Delete`);

    const content = await page.evaluate(() => window.editorAPI?.getContent());
    expect(content?.trim()).toBe(``);

    // Document should still have one line element
    const lineCount = await editor.locator(`[data-node-id]`).count();
    expect(lineCount).toBe(1);
  });
});
