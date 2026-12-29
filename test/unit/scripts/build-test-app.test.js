/**
 * @fileoverview Unit test for scripts/build-test-app.js: the test build is
 * current, and is not built again, when it has been built, what it built is
 * there, and no file or folder it is built from has changed since; a file
 * changed, added or removed since makes it not current. The environment
 * the test build is built in has the test target directory and the
 * compiler's warnings as errors, and scripts/test-rust.js builds the Rust
 * tests in it.
 */

import assert from 'node:assert';
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  TEST_TARGET_DIR,
  buildIsCurrent,
  testBuildEnvironment,
} from '../../../scripts/build-test-app.js';

const root = join(dirname(fileURLToPath(import.meta.url)), `..`, `..`, `..`);
const project = join(root, `test-results`, `build-test-app`);
const source = join(project, `src`);
const manifest = join(project, `manifest.toml`);
const stamp = join(project, `target`, `built`);
const binary = join(project, `target`, `app`);

/** The time, in seconds, the build was made at. */
const BUILT_AT = 2_000_000_000;

/**
 * Gives a file or folder a time it was last changed at.
 * @param {string} path
 * @param {number} seconds
 */
function changedAt(path, seconds) {
  utimesSync(path, seconds, seconds);
}

/**
 * Whether the build in the project folder is current.
 * @returns {boolean}
 */
function isCurrent() {
  return buildIsCurrent({ stamp, outputs: [binary], inputs: [source, manifest] });
}

describe(`build-test-app`, () => {
  beforeEach(() => {
    rmSync(project, { recursive: true, force: true });
    mkdirSync(join(source, `web`), { recursive: true });
    mkdirSync(join(project, `target`), { recursive: true });
    for (const file of [join(source, `main.rs`), join(source, `web`, `app.js`), manifest]) {
      writeFileSync(file, `x`);
      changedAt(file, BUILT_AT - 10);
    }
    for (const folder of [join(source, `web`), source]) changedAt(folder, BUILT_AT - 10);
    for (const file of [binary, stamp]) {
      writeFileSync(file, `x`);
      changedAt(file, BUILT_AT);
    }
  });

  after(() => {
    rmSync(project, { recursive: true, force: true });
  });

  it(`is current when nothing it is built from has changed since it was built`, () => {
    assert.strictEqual(isCurrent(), true);
  });

  it(`is not current when it has not been built`, () => {
    rmSync(stamp);
    assert.strictEqual(isCurrent(), false);
  });

  it(`is not current when what it built is gone`, () => {
    rmSync(binary);
    assert.strictEqual(isCurrent(), false);
  });

  it(`is not current when a file in a folder it is built from has changed since`, () => {
    changedAt(join(source, `web`, `app.js`), BUILT_AT + 10);
    assert.strictEqual(isCurrent(), false);
  });

  it(`is not current when a file it is built from has changed since`, () => {
    changedAt(manifest, BUILT_AT + 10);
    assert.strictEqual(isCurrent(), false);
  });

  it(`is not current when a file was added to or removed from a folder it is built from since`, () => {
    changedAt(join(source, `web`), BUILT_AT + 10);
    assert.strictEqual(isCurrent(), false);
  });
});

describe(`the test builds' environment`, () => {
  it(`has the test target directory, and the compiler's warnings as errors`, () => {
    const environment = testBuildEnvironment();
    assert.strictEqual(environment.CARGO_TARGET_DIR, TEST_TARGET_DIR);
    assert.match(environment.RUSTFLAGS ?? ``, /(^| )-D warnings$/);
  });

  it(`is the environment the Rust tests are built in`, () => {
    const script = readFileSync(join(root, `scripts`, `test-rust.js`), `utf-8`);
    assert.match(script, /env: testBuildEnvironment\(\)/);
    assert.doesNotMatch(script, /RUSTFLAGS/);
  });
});
