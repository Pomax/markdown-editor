/**
 * @fileoverview Browser test for the page's first draw: with the app's
 * settings in the bridge, the toolbar, the editor and the table of
 * contents are drawn with those settings from the start.
 */

import { expect, test } from '@playwright/test';
import { startServer, stopServer } from '../integration/test-http-server.js';
import { RECORD_FIRST_DRAW, VIEWPORT } from '../integration/test-utils.js';

/**
 * Stands in for the bridge, holding the settings and answering every
 * other call with a failure.
 */
const BRIDGE_WITH_SETTINGS = `
  window.pageToBackendBridge = new Proxy(
    { settings: { toolbarPosition: 'top', defaultView: 'source', tocVisible: false } },
    { get: (target, key) => (key in target ? target[key] : () => Promise.resolve({ success: false })) },
  );
`;

test(`the first draw of the page uses the settings in the bridge`, async ({ browser }) => {
  const { server, baseURL } = await startServer();
  const page = await browser.newPage({ viewport: VIEWPORT });
  try {
    await page.addInitScript(BRIDGE_WITH_SETTINGS + RECORD_FIRST_DRAW);
    await page.goto(baseURL);
    await page.waitForFunction(
      () => Object.keys(/** @type {any} */ (window).firstDraw ?? {}).length === 3,
    );
    expect(await page.evaluate(() => /** @type {any} */ (window).firstDraw)).toEqual({
      toolbar: `top`,
      view: `source`,
      toc: false,
    });
  } finally {
    await page.context().close();
    await stopServer(server);
  }
});
