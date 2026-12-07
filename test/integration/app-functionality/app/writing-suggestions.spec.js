/**
 * @fileoverview Checks that macOS inline predictions are turned off for
 * the app.
 */

import process from 'node:process';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp } from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

test.beforeAll(async () => {
  ({ app } = await launchApp());
});

test.afterAll(async () => {
  await closeApp(app);
});

test(`macOS inline predictions are turned off for the app`, async () => {
  test.skip(process.platform !== `darwin`, `inline predictions are macOS only`);

  expect(await app.input(`inlinePredictions`, [])).toBe(false);
});
