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
 * The specs that fail when other specs run beside them, and the spec that
 * has every test that uses the clipboard, which nothing else may write to
 * while it runs. They run one at a time, in a run of their own after the
 * other specs' run, as scripts/test-integration.js runs them.
 */
const SOLO_SPECS = [
  `**/app/search.spec.js`,
  `**/document/view-switching.spec.js`,
  `**/content/inline-image.spec.js`,
  `**/content/mermaid-loaded-document.spec.js`,
  `**/interaction/clipboard.spec.js`,
];

/**
 * The tag of the tests that verify that the app is one instance. Their
 * apps check for a running instance, which no other test's app does, and
 * they run in a run of their own, as scripts/test-integration.js runs
 * them.
 */
const SINGLE_INSTANCE = /@single-instance/;

if (CI_RUN) {
  Object.assign(config, {
    retries: 1,
    workers: platform === `darwin` ? 2 : 3,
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
      grepInvert: SINGLE_INSTANCE,
    },
    {
      name: `firefox-solo`,
      use: { ...devices[`Desktop Firefox`] },
      testMatch: SOLO_SPECS,
      workers: 1,
    },
    {
      name: `single-instance`,
      use: { ...devices[`Desktop Firefox`] },
      grep: SINGLE_INSTANCE,
      workers: 1,
    },
  ],
  use: {
    trace: `on-first-retry`,
    screenshot: `only-on-failure`,
  },
});
