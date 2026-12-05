/**
 * @fileoverview Integration test for mermaid blocks in the app: the app
 * serves mermaid from the bundle it unpacked, byte for byte the npm
 * package's, and a mermaid block the cursor is not on shows the diagram
 * mermaid draws of it, also in docs/features.md opened at startup, where
 * the page's `<base>` is the document's folder.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  clickInEditor,
  closeApp,
  launchApp,
  loadContent,
  setWritingView,
} from '../../test-utils.js';

const root = join(dirname(fileURLToPath(import.meta.url)), `..`, `..`, `..`, `..`);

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

test.describe(`Mermaid blocks in the app`, () => {
  test(`a mermaid block shows its diagram, drawn with the bundle the app unpacked`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\ngraph TD; A-->B\n\`\`\`\n\nafter`);

    const editor = page.locator(`#editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await expect(editor.locator(`.md-code-block .md-mermaid svg`)).toBeVisible();

    const served = await page.evaluate(async () => {
      const bytes = await (await fetch(`../lib/mermaid/mermaid.min.js`)).arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest(`SHA-256`, bytes));
      return [...digest].map((byte) => byte.toString(16).padStart(2, `0`)).join(``);
    });
    const bundle = readFileSync(join(root, `node_modules`, `mermaid`, `dist`, `mermaid.min.js`));
    expect(served).toBe(createHash(`sha256`).update(bundle).digest(`hex`));
  });

  test(`the mermaid example in docs/features.md, opened at startup, shows its diagram`, async () => {
    test.setTimeout(30_000);
    await closeApp(app);
    ({ app, page } = await launchApp([join(root, `docs`, `features.md`)]));
    /** @type {string[]} */
    const errors = [];
    page.on(`console`, (message) => {
      if (message.type() === `error`) errors.push(message.text());
    });
    await page.waitForFunction(() =>
      (window.editorAPI?.getContent() ?? ``).includes(`flowchart LR`),
    );
    await setWritingView(page);

    const editor = page.locator(`#editor`);
    await editor
      .locator(`[data-node-id]`, { hasText: `You should be able to show charts.` })
      .first()
      .scrollIntoViewIfNeeded();
    try {
      await expect(editor.locator(`.md-code-block .md-mermaid svg`)).toBeVisible();
    } finally {
      if (errors.length > 0) console.log(errors.join(`\n`));
    }
  });
});
