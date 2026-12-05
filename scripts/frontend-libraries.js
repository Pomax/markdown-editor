/**
 * @fileoverview The files of npm packages that the pages load, each by the
 * path the pages load it from under `lib/`, beside the `web` folder, with
 * the file in node_modules that it is.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The path each file is loaded from under `lib/`, with its file in
 * node_modules.
 * @type {Record<string, string>}
 */
const FILES = {
  'katex/katex.min.js': `katex/dist/katex.min.js`,
  'katex/katex.min.css': `katex/dist/katex.min.css`,
  'mermaid/mermaid.min.js': `mermaid/dist/mermaid.min.js`,
  'codemirror/index.js': `codemirror/dist/index.js`,
  '@codemirror/autocomplete/index.js': `@codemirror/autocomplete/dist/index.js`,
  '@codemirror/commands/index.js': `@codemirror/commands/dist/index.js`,
  '@codemirror/lang-css/index.js': `@codemirror/lang-css/dist/index.js`,
  '@codemirror/language/index.js': `@codemirror/language/dist/index.js`,
  '@codemirror/lint/index.js': `@codemirror/lint/dist/index.js`,
  '@codemirror/search/index.js': `@codemirror/search/dist/index.js`,
  '@codemirror/state/index.js': `@codemirror/state/dist/index.js`,
  '@codemirror/streamparser/index.js': `@codemirror/streamparser/dist/index.js`,
  '@codemirror/view/index.js': `@codemirror/view/dist/index.js`,
  '@lezer/common/index.js': `@lezer/common/dist/index.js`,
  '@lezer/css/index.js': `@lezer/css/dist/index.js`,
  '@lezer/highlight/index.js': `@lezer/highlight/dist/index.js`,
  '@lezer/lr/index.js': `@lezer/lr/dist/index.js`,
  '@marijn/find-cluster-break/index.js': `@marijn/find-cluster-break/src/index.js`,
  'crelt/index.js': `crelt/index.js`,
  'style-mod/index.js': `style-mod/src/style-mod.js`,
  'w3c-keyname/index.js': `w3c-keyname/index.js`,
};

/**
 * The files of FILES that the app does not embed as they are, but unpacks
 * from `build/<name>.br`, the file brotli-compressed, as it starts.
 */
export const COMPRESSED_FILES = new Set([`mermaid/mermaid.min.js`]);

/**
 * The folder of the fonts the KaTeX stylesheet loads, from beside it.
 */
const KATEX_FONTS = `katex/dist/fonts`;

/**
 * Every file the pages load from npm packages: the path it is loaded
 * from under `lib/`, and its file in node_modules.
 * @param {string} root - The project folder
 * @returns {[string, string][]}
 */
export function libraryFiles(root) {
  const modules = join(root, `node_modules`);
  /** @type {[string, string][]} */
  const files = Object.entries(FILES).map(([path, file]) => [path, join(modules, file)]);
  for (const font of readdirSync(join(modules, KATEX_FONTS))) {
    if (font.endsWith(`.woff2`))
      files.push([`katex/fonts/${font}`, join(modules, KATEX_FONTS, font)]);
  }
  return files;
}
