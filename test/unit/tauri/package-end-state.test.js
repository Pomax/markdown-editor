/**
 * @fileoverview Checks package.json's end state after the port: the
 * Tauri CLI and the
 * Node types are in, the libraries the pages load are development
 * packages, the scripts run the Tauri app and its tests, and
 * everything else is as it was.
 */

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), `..`, `..`, `..`);
const pkg = JSON.parse(readFileSync(join(root, `package.json`), `utf-8`));

describe(`package.json end state`, () => {
  it(`has exactly the expected development packages`, () => {
    assert.deepStrictEqual(pkg.devDependencies, {
      '@biomejs/biome': `^2.6.11`,
      '@codemirror/lang-css': `^6.3.1`,
      '@playwright/test': `^1.66.1`,
      '@tauri-apps/cli': `^2.13.1`,
      '@types/node': `^26.6.12`,
      codemirror: `^6.0.2`,
      esbuild: `^0.28.2`,
      eslint: `^10.17.0`,
      jsdom: `^31.3.0`,
      katex: `^0.19.1`,
      'lucide-static': `^1.94.0`,
      mermaid: `^12.4.1`,
      typescript: `^7.1.2`,
    });
  });

  it(`has no dependencies`, () => {
    assert.deepStrictEqual(Object.keys(pkg.dependencies ?? {}), []);
  });

  it(`has no main, build section or docs script`, () => {
    assert.strictEqual(pkg.main, undefined);
    assert.strictEqual(pkg.build, undefined);
    assert.strictEqual(pkg.scripts.docs, undefined);
  });

  it(`keeps the overrides and engines`, () => {
    assert.deepStrictEqual(pkg.overrides, {
      ajv: `^6.14.0`,
      minimatch: `^11.0.19`,
      tar: `^7.5.8`,
      yauzl: `^3.4.0`,
    });
    assert.deepStrictEqual(pkg.engines, { node: `>=26` });
  });

  it(`runs the Tauri app, its build and its tests`, () => {
    assert.strictEqual(pkg.scripts.start, `tauri dev`);
    assert.strictEqual(pkg.scripts.setup, `playwright install firefox --with-deps`);
    assert.strictEqual(pkg.scripts.build, `npm run lint && node scripts/build-executable.js`);
    assert.strictEqual(pkg.scripts[`dist:linux`], `node scripts/build-executable.js --linux`);
    assert.strictEqual(pkg.scripts[`dist:mac`], `node scripts/build-executable.js --mac`);
    assert.strictEqual(pkg.scripts[`dist:win`], `node scripts/build-executable.js --win`);
    assert.ok(pkg.scripts.lint.includes(`npm run lint:rust`), `lint runs lint:rust`);
    assert.strictEqual(
      pkg.scripts.test,
      `npm run lint && npm run test:unit && npm run test:rust && npm run test:integration && npm run test:cleanup`,
    );
    assert.strictEqual(pkg.scripts[`test:rust`], `node scripts/test-rust.js`);
    assert.strictEqual(
      pkg.scripts[`test:integration`],
      `node scripts/build-test-app.js && node scripts/test-integration.js`,
    );
    assert.strictEqual(pkg.scripts.cleanup, `rm -rf test-results`);
    assert.strictEqual(pkg.scripts[`test:cleanup`], `rm -rf test-results`);
  });

  it(`names tauri among its keywords`, () => {
    assert.deepStrictEqual(pkg.keywords, [`markdown`, `editor`, `tauri`, `wysiwyg`]);
  });
});
