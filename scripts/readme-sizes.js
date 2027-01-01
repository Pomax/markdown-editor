/**
 * @fileoverview Writes the approximate size of each release download into
 * README.md, after that download's link, taking the sizes from the files
 * in the given folder. The release workflow runs it on the folder that
 * holds the built executables.
 * Run with: node scripts/readme-sizes.js <folder>
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const root = join(dirname(thisFile), `..`);

/**
 * A byte count as megabytes with one decimal, such as `2.8MB`.
 * @param {number} bytes
 * @returns {string}
 */
export function approximateSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/**
 * A README.md with the size of each named file after that file's release
 * download link, in place of any size already there. A download link for
 * a file with no size given is left as it is.
 * @param {string} readme
 * @param {Record<string, number>} sizes - Byte counts by file name.
 * @returns {string}
 */
export function readmeWithSizes(readme, sizes) {
  return readme.replace(
    /(\/releases\/download\/v[^/]+\/([^)]+)\))(?: \(\d+\.\d+MB\))?/g,
    (match, link, name) =>
      Object.hasOwn(sizes, name) ? `${link} (${approximateSize(sizes[name])})` : match,
  );
}

/**
 * Writes the sizes of the files in the given folder into README.md.
 * @param {string} folder
 */
function writeSizes(folder) {
  /** @type {Record<string, number>} */
  const sizes = {};
  for (const name of readdirSync(folder)) {
    sizes[name] = statSync(join(folder, name)).size;
  }
  const readme = join(root, `README.md`);
  writeFileSync(readme, readmeWithSizes(readFileSync(readme, `utf-8`), sizes));
}

if (process.argv[1] === thisFile) {
  writeSizes(process.argv[2]);
}
