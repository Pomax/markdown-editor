/**
 * @fileoverview Unit test for scripts/stage-frontend.js: it stages
 * src/web and src/parser into build/frontend as siblings, dropping
 * type declarations and node_modules, writes mermaid brotli-compressed
 * into build beside the staged copy and not into it, and once the build
 * is done the staged copy is deleted with the build folder, which then no
 * longer exists.
 */

import assert from 'node:assert';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import { stage, unstage } from '../../../scripts/stage-frontend.js';

const root = join(dirname(fileURLToPath(import.meta.url)), `..`, `..`, `..`);
const dest = join(root, `build`, `frontend`);

/**
 * Collects every file path under a directory.
 * @param {string} dir
 * @param {string[]} out
 * @returns {string[]}
 */
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe(`stage-frontend`, () => {
  before(() => stage());
  after(() => unstage());

  it(`copies web and parser side by side`, () => {
    assert.ok(existsSync(join(dest, `web`, `index.html`)), `web/index.html`);
    assert.ok(existsSync(join(dest, `parser`, `dfa-parser.js`)), `parser/dfa-parser.js`);
  });

  it(`omits type declarations and node_modules`, () => {
    const files = walk(dest);
    assert.ok(!files.some((f) => f.endsWith(`.d.ts`)), `no .d.ts files should be staged`);
    assert.ok(
      !files.some((f) => f.split(/[\\/]/).includes(`node_modules`)),
      `no node_modules should be staged`,
    );
  });

  it(`writes mermaid brotli-compressed into build, unpacking to the node_modules file`, () => {
    const packed = readFileSync(join(root, `build`, `mermaid.min.js.br`));
    const bundle = readFileSync(join(root, `node_modules`, `mermaid`, `dist`, `mermaid.min.js`));
    assert.ok(brotliDecompressSync(packed).equals(bundle), `the unpacked bytes are the bundle's`);
  });

  it(`writes a mermaid that has no KaTeX of its own`, () => {
    const packed = readFileSync(join(root, `build`, `mermaid.min.js.br`));
    const mermaid = brotliDecompressSync(packed).toString(`utf-8`);
    assert.ok(!mermaid.includes(`KaTeX parse error`), `no KaTeX in mermaid`);
    assert.ok(mermaid.includes(`window.katex`), `mermaid uses the page's KaTeX`);
  });

  it(`stages no mermaid into the frontend's lib folder`, () => {
    assert.ok(existsSync(join(dest, `lib`)), `build/frontend/lib`);
    assert.ok(!existsSync(join(dest, `lib`, `mermaid`)), `no build/frontend/lib/mermaid`);
  });

  it(`deletes the staged copy and the build folder once the build is done`, () => {
    unstage();
    assert.ok(!existsSync(join(root, `build`)), `build/ should be gone`);
  });
});
