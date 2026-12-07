/**
 * @fileoverview Checks that a file macOS hands the app to open, as Finder
 * does when a file is double-clicked, opens in the editor, whether the app
 * is running or starting.
 */

import path from 'node:path';
import process from 'node:process';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp, projectRoot } from '../../test-utils.js';

const loremPath = path.join(projectRoot, `test`, `fixtures`, `lorem.md`);

test(`a file macOS hands the app to open, as Finder does on a double-click, opens in the editor`, async () => {
  test.skip(process.platform !== `darwin`, `Finder is macOS only`);

  const { app } = await launchApp();
  try {
    expect(await app.input(`openDocuments`, [loremPath])).toBe(true);
    await expect
      .poll(async () => (await app.windowState()).title)
      .toBe(`lorem.md - Markdown Editor`);
  } finally {
    await closeApp(app);
  }
});

test(`a file macOS hands the app to open as it starts, as Finder does on a double-click, opens in the editor`, async () => {
  test.skip(process.platform !== `darwin`, `Finder is macOS only`);

  const started = await launchApp([`--open-document=${loremPath}`]);
  try {
    await expect
      .poll(async () => (await started.app.windowState()).title)
      .toBe(`lorem.md - Markdown Editor`);
  } finally {
    await closeApp(started.app);
  }
});
