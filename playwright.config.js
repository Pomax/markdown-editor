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
 * The groups of related specs, by name. Each group is a project of its
 * own, so that CI runs each group in a job of its own, with
 * `--project <name>`, and a failure means running only that group again.
 */
const SPEC_GROUPS = {
  browser: `**/test/browser/*.spec.js`,
  app: `**/app-functionality/app/*.spec.js`,
  document: `**/app-functionality/document/*.spec.js`,
  toolbar: `**/app-functionality/toolbar/*.spec.js`,
  content: `**/user-interaction/content/*.spec.js`,
  interaction: `**/user-interaction/interaction/*.spec.js`,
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
    ...Object.entries(SPEC_GROUPS).map(([name, testMatch]) => ({
      name,
      use: { ...devices[`Desktop Firefox`] },
      testMatch,
    })),
  ],
  use: {
    trace: `on-first-retry`,
    screenshot: `only-on-failure`,
  },
});
