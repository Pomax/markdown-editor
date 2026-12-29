/**
 * @fileoverview Builds the debug test binary with the test-hooks feature.
 *
 * Uses @tauri-apps/cli's Node API so no .cmd shim is spawned, and a cargo
 * target directory of its own (target/test, inside Cargo's target/, which
 * the lint and ignore rules already skip) so dev and test builds do not
 * recompile over each other. The compiler's warnings are errors. The Rust
 * tests (test-rust.js) are built in the same directory with the same
 * compiler flags. What the build leaves behind is deleted once
 * it is done. The same build builds the crate's input runners, which have
 * the test-hooks feature too. Nothing is built when the build is current:
 * when no file or folder it is built from has changed since it was last
 * made.
 */

import { existsSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { run } from '@tauri-apps/cli';
import { removeUnusedCommands } from './build-executable.js';
import { removeBuildLeftovers } from './build-leftovers.js';

const thisFile = fileURLToPath(import.meta.url);
const root = join(dirname(thisFile), `..`);

/**
 * Directory the test binary is built into.
 * @type {string}
 */
export const TEST_TARGET_DIR = join(root, `target`, `test`);

/**
 * The compiler flags the test builds are built with: the ones the
 * environment has, and the compiler's warnings as errors.
 * @type {string}
 */
const TEST_RUSTFLAGS = `${process.env.RUSTFLAGS ?? ``} -D warnings`.trim();

/**
 * The environment the test build and the Rust tests are built in: the
 * current one, with the test target directory and the test builds'
 * compiler flags. Cargo compiles a crate both depend on once for both when
 * both build it in the same directory with the same flags.
 * @returns {NodeJS.ProcessEnv}
 */
export function testBuildEnvironment() {
  return { ...process.env, CARGO_TARGET_DIR: TEST_TARGET_DIR, RUSTFLAGS: TEST_RUSTFLAGS };
}

/**
 * The built test executable's path for the current platform.
 * @type {string}
 */
export const TEST_APP_BINARY = join(
  TEST_TARGET_DIR,
  `debug`,
  process.platform === `win32` ? `markdown-editor.exe` : `markdown-editor`,
);

/**
 * The X11 runner's path: the crate's `x11-runner` binary, which the same
 * build builds, and through which the Linux tests send real input.
 * @type {string}
 */
export const X11_RUNNER_BINARY = join(TEST_TARGET_DIR, `debug`, `x11-runner`);

/**
 * The name of the binary of the runner that sends real input on the
 * platform the script runs on.
 * @type {string}
 */
const INPUT_RUNNER_NAME =
  process.platform === `darwin`
    ? `mac-runner`
    : process.platform === `linux`
      ? `x11-runner`
      : `win-runner`;

/**
 * The path of the platform's input runner, which the same build builds.
 * @type {string}
 */
export const INPUT_RUNNER_BINARY = join(
  TEST_TARGET_DIR,
  `debug`,
  process.platform === `win32` ? `${INPUT_RUNNER_NAME}.exe` : INPUT_RUNNER_NAME,
);

/**
 * The file whose time of last change is when the test build was last made.
 * @type {string}
 */
const BUILD_STAMP = join(TEST_TARGET_DIR, `built`);

/**
 * The files and folders the test build is built from: the source, the
 * scripts that build it, and the files that say what it depends on.
 * @type {string[]}
 */
const BUILD_INPUTS = [
  `src`,
  `scripts`,
  `Cargo.toml`,
  `Cargo.lock`,
  `tauri.conf.json`,
  `package.json`,
  `package-lock.json`,
].map((name) => join(root, name));

/**
 * Whether a file, or a folder or anything in it, was changed after a time.
 * A folder's own time of last change is when a file was last added to it
 * or removed from it.
 * @param {string} path
 * @param {number} time - Milliseconds since the epoch.
 * @returns {boolean}
 */
function changedSince(path, time) {
  const stats = statSync(path);
  if (stats.mtimeMs > time) return true;
  if (!stats.isDirectory()) return false;
  return readdirSync(path).some((name) => changedSince(join(path, name), time));
}

/**
 * Whether a build is current: it has been made, as its stamp file says,
 * what it built is there, and nothing it is built from has changed since.
 * @param {{ stamp: string, outputs: string[], inputs: string[] }} build
 * @returns {boolean}
 */
export function buildIsCurrent({ stamp, outputs, inputs }) {
  if (![stamp, ...outputs].every((path) => existsSync(path))) return false;
  const builtAt = statSync(stamp).mtimeMs;
  return !inputs.some((path) => changedSince(path, builtAt));
}

/**
 * Builds the debug test binary, and the input runners with it, into its
 * own target directory, unless the build is current.
 * @returns {Promise<void>}
 */
export async function buildTestApp() {
  const build = {
    stamp: BUILD_STAMP,
    outputs: [TEST_APP_BINARY, INPUT_RUNNER_BINARY],
    inputs: BUILD_INPUTS,
  };
  if (buildIsCurrent(build)) {
    console.log(`The test build is current: nothing it is built from has changed.`);
    return;
  }
  const started = new Date();
  Object.assign(process.env, testBuildEnvironment());
  try {
    await run(
      [`build`, `--debug`, `--no-bundle`, `--features`, `test-hooks`, ...removeUnusedCommands()],
      `build-test-app`,
    );
  } finally {
    removeBuildLeftovers();
  }
  writeFileSync(BUILD_STAMP, ``);
  utimesSync(BUILD_STAMP, started, started);
}

if (process.argv[1] === thisFile) {
  await buildTestApp();
}
