/**
 * @fileoverview Integration test for the app's first draw: with settings
 * saved, a load of the app's page draws the toolbar, the editor and the
 * table of contents with those settings from the start.
 */

import { rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp, projectRoot, RECORD_FIRST_DRAW } from '../../test-utils.js';

test(`a load of the app's page draws with the saved settings from the start`, async () => {
  test.setTimeout(30_000);
  rmSync(path.join(projectRoot, `test-results`, `settings`, path.basename(test.info().file)), {
    recursive: true,
    force: true,
  });
  const first = await launchApp();
  await first.app.settings.set(`toolbarPosition`, `top`);
  await first.app.settings.set(`defaultView`, `source`);
  await first.app.settings.set(`tocVisible`, false);
  await closeApp(first.app);

  const { app, page } = await launchApp();
  try {
    await page.addInitScript(RECORD_FIRST_DRAW);
    await page.reload();
    await page.waitForFunction(
      () => Object.keys(/** @type {any} */ (window).firstDraw ?? {}).length === 3,
    );
    expect(await page.evaluate(() => /** @type {any} */ (window).firstDraw)).toEqual({
      toolbar: `top`,
      view: `source`,
      toc: false,
    });
  } finally {
    await closeApp(app);
  }
});
