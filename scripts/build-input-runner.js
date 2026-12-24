/**
 * @fileoverview Builds the input runner for the real-input tests of the
 * platform it runs on, the crate's `win-runner` binary on Windows, its
 * `mac-runner` binary on macOS and its `x11-runner` binary on Linux, into
 * the test build's target directory
 * with the test build's features, so it shares that build's compiled
 * dependencies and neither build undoes the other. What the build leaves
 * behind is deleted once it is done.
 */

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { removeBuildLeftovers } from './build-leftovers.js';
import { TEST_TARGET_DIR } from './build-test-app.js';

const thisFile = fileURLToPath(import.meta.url);
const root = join(dirname(thisFile), `..`);

/**
 * The name of the platform's runner binary.
 * @type {string}
 */
const RUNNER_NAME =
  process.platform === `darwin`
    ? `mac-runner`
    : process.platform === `linux`
      ? `x11-runner`
      : `win-runner`;

/**
 * The built runner's path.
 * @type {string}
 */
export const INPUT_RUNNER_BINARY = join(
  TEST_TARGET_DIR,
  `debug`,
  process.platform === `win32` ? `${RUNNER_NAME}.exe` : RUNNER_NAME,
);

/**
 * Builds the runner.
 */
export function buildInputRunner() {
  const manifest = join(root, `Cargo.toml`);
  const result = spawnSync(
    `cargo`,
    [`build`, `--manifest-path`, manifest, `--bin`, RUNNER_NAME, `--features`, `test-hooks`],
    { stdio: `inherit`, env: { ...process.env, CARGO_TARGET_DIR: TEST_TARGET_DIR } },
  );
  removeBuildLeftovers();
  if (result.status !== 0) {
    throw new Error(`building ${RUNNER_NAME} failed`);
  }
}

/**
 * The System Settings panes of the macOS permissions the runner needs, by
 * the name the runner's `permissions` answer gives each.
 * @type {Record<string, string>}
 */
const PERMISSION_PANES = {
  accessibility: `x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility`,
  screenRecording: `x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture`,
};

/**
 * Waits until the user says to start, in a dialog the system puts on
 * screen in front of every window, which needs no terminal in view. Ends
 * the run when the user cancels it.
 */
function startWhenTold() {
  const dialog = spawnSync(`osascript`, [
    `-e`,
    `display dialog "Both permissions are given. The real-input tests take the mouse and the keyboard once they start." with title "Real-input tests" buttons {"Cancel", "Start"} default button "Start" cancel button "Cancel"`,
  ]);
  if (dialog.status !== 0) {
    console.log(`The real-input tests were not started.`);
    process.exit(1);
  }
}

/**
 * On Linux, has the desktop ask, when it has not allowed it before, for
 * the keyboard, the pointer and the screen the runner sends input and
 * takes pictures through. Ends the run when the desktop does not allow it.
 */
function waitForDesktop() {
  const asked = spawnSync(INPUT_RUNNER_BINARY, [`portal`], {
    stdio: [`ignore`, `ignore`, `inherit`],
  });
  if (asked.status !== 0) {
    console.log(`The real-input tests were not started.`);
    process.exit(1);
  }
}

/**
 * On macOS, has the system ask for the Accessibility and Screen Recording
 * permissions the runner lacks, opens the System Settings pane of each one
 * still missing, one at a time, and waits, however long it takes, until the
 * terminal has both, and then until the user says to start in a dialog on
 * screen, so no test starts
 * before the user is done with the permissions and has the app in view.
 * Each check runs the runner anew, as the system tells a process of a
 * permission given after it started only when it starts again.
 */
export function waitForPermissions() {
  if (process.platform === `linux`) {
    waitForDesktop();
    return;
  }
  if (process.platform !== `darwin`) return;
  let asked = false;
  /** @type {string | undefined} */
  let shown;
  for (;;) {
    const result = spawnSync(INPUT_RUNNER_BINARY, [`permissions`, asked ? `check` : `ask`], {
      encoding: `utf-8`,
    });
    const answer = JSON.parse(result.stdout);
    const missing = Object.keys(PERMISSION_PANES).find((name) => !answer[name]);
    if (!missing) {
      startWhenTold();
      return;
    }
    if (missing !== shown) {
      console.log(
        `Waiting for this terminal to have the ${missing === `accessibility` ? `Accessibility` : `Screen Recording`} permission: switch it on in the System Settings pane that is open. The tests start once it has both.`,
      );
      spawnSync(`open`, [PERMISSION_PANES[missing]]);
      shown = missing;
    }
    asked = true;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
}

if (process.argv[1] === thisFile) {
  buildInputRunner();
  waitForPermissions();
}
