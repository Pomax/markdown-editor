/**
 * @fileoverview Stages the frontend for a Tauri build.
 *
 * Copies src/web and src/parsers/old into build/frontend as siblings,
 * matching the layout the page's relative imports expect, and drops type
 * declarations and node_modules so they never reach the embedded assets.
 * The files the pages load from npm packages go into build/frontend/lib,
 * each by name, as frontend-libraries.js lists them, except the ones it
 * lists as compressed, which go into build as `<name>.br`, brotli-compressed.
 * The build/frontend directory is cleared first. Tauri runs this before
 * each build; once the build has embedded the staged copy, the build
 * scripts delete it, and the build folder with it, through `unstage`.
 */

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';
import { COMPRESSED_FILES, libraryFiles } from './frontend-libraries.js';

const thisFile = fileURLToPath(import.meta.url);
const root = join(dirname(thisFile), `..`);
const buildDir = join(root, `build`);
const dest = join(buildDir, `frontend`);

/**
 * Whether a source path should be copied: everything except type
 * declarations and anything inside a node_modules directory.
 *
 * @param {string} src - Absolute source path offered by cpSync.
 * @returns {boolean}
 */
function include(src) {
  if (src.endsWith(`.d.ts`)) return false;
  if (src.split(/[\\/]/).includes(`node_modules`)) return false;
  return true;
}

/**
 * A file's bytes brotli-compressed at the highest quality, with the
 * largest window, as text.
 * @param {string} file
 * @returns {Buffer}
 */
function compress(file) {
  const bytes = readFileSync(file);
  return brotliCompressSync(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  });
}

/**
 * Clears build/frontend and copies src/web, src/parsers/old and the files
 * the pages load from npm packages into it, and writes the compressed ones
 * into build.
 */
export function stage() {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  cpSync(join(root, `src`, `web`), join(dest, `web`), { recursive: true, filter: include });
  cpSync(join(root, `src`, `parsers`, `old`), join(dest, `parsers`, `old`), {
    recursive: true,
    filter: include,
  });
  for (const [path, file] of libraryFiles(root)) {
    if (COMPRESSED_FILES.has(path)) {
      writeFileSync(join(buildDir, `${basename(path)}.br`), compress(file));
      continue;
    }
    const target = join(dest, `lib`, path);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(file, target);
  }
}

/**
 * Deletes the staged copy and the build folder that holds it.
 */
export function unstage() {
  rmSync(buildDir, { recursive: true, force: true });
}

if (process.argv[1] === thisFile) {
  stage();
}
