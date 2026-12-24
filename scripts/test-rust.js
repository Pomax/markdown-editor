/**
 * @fileoverview Runs the Rust tests (`cargo test`, with any arguments
 * given, such as a test name filter): the app's, and then, on Windows and
 * Linux, those of the runner that sends that platform's input, which is
 * built only with the test-hooks feature. Both are built with the
 * compiler's warnings as errors, and a run that fails ends the script: the
 * run after it does not start. Then deletes what the builds left behind,
 * and exits with the status of the run that failed.
 */

import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { removeBuildLeftovers } from './build-leftovers.js';

/** The runner that sends input on this platform, which macOS has none of. */
const RUNNER =
  process.platform === `win32`
    ? `win-runner`
    : process.platform === `linux`
      ? `x11-runner`
      : undefined;

/**
 * The environment the Rust tests are built in: the compiler's warnings are
 * errors there, so no test runs on code that warns.
 * @type {NodeJS.ProcessEnv}
 */
const ENVIRONMENT = {
  ...process.env,
  RUSTFLAGS: `${process.env.RUSTFLAGS ?? ``} -D warnings`.trim(),
};

const args = process.argv.slice(2);
let status = 0;
for (const run of [
  [`test`, ...args],
  ...(RUNNER ? [[`test`, `--features`, `test-hooks`, `--bin`, RUNNER, ...args]] : []),
]) {
  const result = spawnSync(`cargo`, run, { stdio: `inherit`, env: ENVIRONMENT });
  status = result.status ?? 1;
  if (status !== 0) break;
}
removeBuildLeftovers();
process.exit(status);
