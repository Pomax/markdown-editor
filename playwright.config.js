/**
 * @fileoverview Playwright configuration for the integration specs in
 * test/integration, which run the app, and the browser specs in
 * test/browser, which run the page in Firefox.
 */

import { defineConfig, devices } from "@playwright/test";
import os from "os"; // Import the OS module

const CI_RUN = !!process.env.GITHUB_ACTIONS;
const platform = os.platform();

const config = {
  retries: 0,
  timeout: 10_000,
  workers: 4,
};

/**
 * The specs that fail when other specs run beside them. They run one at a
 * time, in a run of their own after the other specs' run, as
 * scripts/test-integration.js runs them.
 */
const SOLO_SPECS = [`**/app/search.spec.js`, `**/document/view-switching.spec.js`, `**/content/inline-image.spec.js`];

/**
 * The specs in test/integration/app-functionality/app with these names.
 * @param {...string} names - The specs' file names, without `.spec.js`.
 * @returns {string[]}
 */
const appSpecs = (...names) => names.map((name) => `**/app-functionality/app/${name}.spec.js`);

/** The app specs about the menus and the dialogs. */
const APP_MENU_SPECS = appSpecs(
  `menus`,
  `context-menu`,
  `tab-context-menu`,
  `copy-file-path`,
  `dialogs`,
);

/** The app specs about the app's windows, and starting and opening. */
const APP_WINDOW_SPECS = appSpecs(
  `document-pages`,
  `document-sharing`,
  `document-timing`,
  `document-windows`,
  `test-window`,
  `window-geometry`,
  `startup-timing`,
  `open-from-finder`,
  `webview-settings`,
  `first-draw`,
  `page-resize`,
);

/** The app specs about the tabs and the session. */
const APP_TAB_SPECS = appSpecs(
  `tab-labels`,
  `tab-reorder`,
  `tab-switching`,
  `session-save`,
  `reload`,
);

/**
 * The specs in test/integration/app-functionality/toolbar with these names.
 * @param {...string} names - The specs' file names, without `.spec.js`.
 * @returns {string[]}
 */
const toolbarSpecs = (...names) =>
  names.map((name) => `**/app-functionality/toolbar/${name}.spec.js`);

/** The toolbar specs about the buttons that format text. */
const TOOLBAR_FORMATTING_SPECS = toolbarSpecs(
  `bold-button`,
  `italic-button`,
  `strikethrough-button`,
  `subscript-button`,
  `superscript-button`,
  `link-button`,
);

/** The toolbar specs about the buttons that add or change blocks. */
const TOOLBAR_BLOCK_SPECS = toolbarSpecs(`checklist`, `list`, `table`, `image`, `media`);

/** The toolbar specs about the bar itself: where it is and what it shows as active. */
const TOOLBAR_BAR_SPECS = toolbarSpecs(`toolbar-active`, `toolbar-position`);

/**
 * The specs in test/integration/user-interaction/interaction with these names.
 * @param {...string} names - The specs' file names, without `.spec.js`.
 * @returns {string[]}
 */
const interactionSpecs = (...names) =>
  names.map((name) => `**/user-interaction/interaction/${name}.spec.js`);

/** The interaction specs about the source view, other than its hotkeys. */
const INTERACTION_SOURCE_SPECS = interactionSpecs(
  `source-cursor-position`,
  `source-caret-in-view`,
  `source-reparse`,
  `source-roundtrip`,
);

/** The interaction spec about the source view's hotkeys. */
const INTERACTION_HOTKEY_SPECS = interactionSpecs(`source-hotkeys`);

/** The interaction specs about clicking on and outside elements. */
const INTERACTION_CLICK_SPECS = interactionSpecs(
  `click-outside-defocus`,
  `image-click-edit`,
  `link-click-edit`,
  `link-single-click`,
  `linked-image-click-edit`,
);

/**
 * The groups of related specs, by name. Each group is a project of its
 * own, so that CI runs each group in a job of its own, with
 * `--project <name>`, and a failure means running only that group again.
 * The `app` group is every app spec that no other app group has, and the
 * `toolbar` and `interaction` groups likewise for their folders.
 */
const SPEC_GROUPS = {
  browser: { testMatch: `**/test/browser/*.spec.js` },
  app: {
    testMatch: `**/app-functionality/app/*.spec.js`,
    testIgnore: [...APP_MENU_SPECS, ...APP_WINDOW_SPECS, ...APP_TAB_SPECS],
  },
  'app-menus': { testMatch: APP_MENU_SPECS },
  'app-windows': { testMatch: APP_WINDOW_SPECS },
  'app-tabs': { testMatch: APP_TAB_SPECS },
  document: { testMatch: `**/app-functionality/document/*.spec.js` },
  toolbar: {
    testMatch: `**/app-functionality/toolbar/*.spec.js`,
    testIgnore: [...TOOLBAR_FORMATTING_SPECS, ...TOOLBAR_BLOCK_SPECS, ...TOOLBAR_BAR_SPECS],
  },
  'toolbar-formatting': { testMatch: TOOLBAR_FORMATTING_SPECS },
  'toolbar-blocks': { testMatch: TOOLBAR_BLOCK_SPECS },
  'toolbar-bar': { testMatch: TOOLBAR_BAR_SPECS },
  content: { testMatch: `**/user-interaction/content/*.spec.js` },
  interaction: {
    testMatch: `**/user-interaction/interaction/*.spec.js`,
    testIgnore: [
      ...INTERACTION_SOURCE_SPECS,
      ...INTERACTION_HOTKEY_SPECS,
      ...INTERACTION_CLICK_SPECS,
    ],
  },
  'interaction-source': { testMatch: INTERACTION_SOURCE_SPECS },
  'interaction-hotkeys': { testMatch: INTERACTION_HOTKEY_SPECS },
  'interaction-clicks': { testMatch: INTERACTION_CLICK_SPECS },
};

if (CI_RUN) {
  Object.assign(config, {
    retries: 1,
    workers: 1,
    timeout: 10_000,
  });
}

export default defineConfig({
  ...config,
  testDir: `./test`,
  testMatch: [`integration/**/*.spec.js`, `browser/**/*.spec.js`],
  fullyParallel: false,
  reporter: `list`,
  projects: [
    {
      name: `firefox`,
      use: { ...devices[`Desktop Firefox`] },
      testIgnore: SOLO_SPECS,
    },
    {
      name: `firefox-solo`,
      use: { ...devices[`Desktop Firefox`] },
      testMatch: SOLO_SPECS,
      workers: 1,
    },
    ...Object.entries(SPEC_GROUPS).map(([name, specs]) => ({
      name,
      use: { ...devices[`Desktop Firefox`] },
      ...specs,
    })),
  ],
  use: {
    trace: `on-first-retry`,
    screenshot: `only-on-failure`,
  },
});
