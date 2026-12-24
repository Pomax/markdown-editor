/**
 * @fileoverview Document windows in the hidden test app: showing one hides
 * the one that was visible before, closing the main window destroys them
 * all, and under TESTING none is put on screen while the backend still
 * reports which one is the visible one.
 */

import { expect, test } from '@playwright/test';
import { closeApp, launchApp, newDocument } from '../../test-utils.js';

/**
 * The open documents' windows, each with whether it is the visible one.
 * @param {import('../../tauri-app.js').TauriApp} app
 * @returns {Promise<{ window: string, visible: boolean }[]>}
 */
async function documentWindows(app) {
  return (await app.documentsState()).map(
    (/** @type {{ window: string, visible: boolean }} */ document) => ({
      window: document.window,
      visible: document.visible,
    }),
  );
}

test(`showing a document window hides the one that was visible before`, async () => {
  const { app } = await launchApp();
  try {
    const [first] = await documentWindows(app);
    await newDocument(app);
    await expect.poll(async () => (await documentWindows(app))[1]?.visible).toBe(true);
    const [before, second] = await documentWindows(app);
    expect(before.window).toBe(first.window);
    expect(before.visible).toBe(false);
    expect(second.window).not.toBe(first.window);
  } finally {
    await closeApp(app);
  }
});

test(`closing the main window destroys every document window`, async () => {
  const { app } = await launchApp();
  try {
    await newDocument(app);
    expect(await app.windowCount()).toBeGreaterThanOrEqual(3);
    await app.requestClose({ testing: true });
    await expect.poll(() => app.windowCount().catch(() => 0)).toBe(0);
  } finally {
    await closeApp(app);
  }
});

test(`no document window is on screen under TESTING, and the backend still reports which one is the visible one`, async () => {
  const { app } = await launchApp();
  try {
    const [first] = await documentWindows(app);
    expect(first.visible).toBe(true);
    expect((await app.windowState(first.window)).visible).toBe(false);
  } finally {
    await closeApp(app);
  }
});
