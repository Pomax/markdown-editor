/**
 * @fileoverview Unit tests for scripts/readme-sizes.js: the release
 * workflow runs it on the folder of built executables and tags the commit
 * it pushes, it gives a byte count as megabytes with one decimal, and it
 * writes a size after each release download link it has a size for, in
 * place of any size already there, and after no other link.
 */

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { approximateSize, readmeWithSizes } from '../../../scripts/readme-sizes.js';

const workflow = readFileSync(
  new URL(`../../../.github/workflows/build.yml`, import.meta.url),
  `utf-8`,
);

describe(`readme-sizes`, () => {
  it(`is run by the release workflow on the folder of built executables`, () => {
    assert.ok(workflow.includes(`node scripts/readme-sizes.js artifacts\n`));
  });

  it(`has the release workflow create the release at the commit it chose`, () => {
    assert.ok(workflow.includes(`--target "$TARGET"`));
  });

  it(`gives a byte count as megabytes with one decimal`, () => {
    assert.strictEqual(approximateSize(2936013), `2.8MB`);
    assert.strictEqual(approximateSize(12 * 1024 * 1024), `12.0MB`);
  });

  it(`writes a size after each download link and after no other link`, () => {
    const readme = `- For Windows: [App.exe](https://example.com/releases/download/v3.0.0/App.exe)\n- For MacOS: [App.dmg](https://example.com/releases/download/v3.0.0/App.dmg) (a note)\n\n[Releases](https://example.com/releases/latest)\n`;
    assert.strictEqual(
      readmeWithSizes(readme, { 'App.exe': 2936013, 'App.dmg': 5 * 1024 * 1024 }),
      `- For Windows: [App.exe](https://example.com/releases/download/v3.0.0/App.exe) (2.8MB)\n- For MacOS: [App.dmg](https://example.com/releases/download/v3.0.0/App.dmg) (5.0MB) (a note)\n\n[Releases](https://example.com/releases/latest)\n`,
    );
  });

  it(`writes a size in place of one already there`, () => {
    const readme = `- [App.deb](https://example.com/releases/download/v3.1.0/App.deb) (2.8MB)\n`;
    assert.strictEqual(
      readmeWithSizes(readme, { 'App.deb': 4 * 1024 * 1024 }),
      `- [App.deb](https://example.com/releases/download/v3.1.0/App.deb) (4.0MB)\n`,
    );
  });

  it(`leaves a download link it has no size for as it is`, () => {
    const readme = `- [App.deb](https://example.com/releases/download/v3.1.0/App.deb) (2.8MB)\n`;
    assert.strictEqual(readmeWithSizes(readme, { 'App.exe': 1024 }), readme);
  });
});
