/**
 * @fileoverview Bundles mermaid from its modules into
 * mermaid/dist/mermaid.min.js, the file the app embeds, in place of the
 * bundle mermaid comes with. Left out are ELK and Cytoscape, with the
 * mindmap and architecture diagrams that need Cytoscape, so dagre lays out
 * every diagram. The page's KaTeX renders math, the app's own parser reads
 * the markdown of labels, and small modules beside this one stand in for
 * js-yaml and the language server packages of VS Code. npm runs it after
 * every install. When it cannot make the bundle it leaves the file as it
 * is, with a warning, so an install never fails on it; in CI, which runs it
 * by name, it fails.
 * Run with: npm run postinstall
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const scripts = dirname(thisFile);
const root = join(scripts, `..`);
const dist = join(root, `node_modules`, `mermaid`, `dist`);

/** The packages the bundle has something else for, and what that is. */
const REPLACED = {
  katex: `export default window.katex;`,
  marked: `export { marked } from './mermaid-markdown.js';`,
};

/**
 * A module with the first match of a pattern in it replaced, which has to
 * be there.
 * @param {string} module
 * @param {RegExp} pattern
 * @param {(match: string, name: string) => string} replacement
 * @returns {string}
 */
function swap(module, pattern, replacement) {
  if (!pattern.test(module)) throw new Error(`no ${pattern} in mermaid`);
  return module.replace(pattern, replacement);
}

/**
 * A module of mermaid or its parser without what the bundle leaves out.
 * @param {string} module
 * @returns {string}
 */
function trim(module) {
  if (module.includes(`/node_modules/js-yaml/`)) {
    return `export { JSON_SCHEMA, load } from './mermaid-yaml.js';`;
  }
  let trimmed = module;
  if (module.includes(`var registerDefaultLayoutLoaders =`)) {
    trimmed = swap(
      trimmed,
      /\.\.\.true \? \[(?=\s*\{\s*name: "cose-bilkent")/,
      () => `...false ? [`,
    );
  }
  if (module.includes(`architectureDetector_default);`)) {
    trimmed = swap(
      trimmed,
      /if \(true\) \{(?=\s*registerLazyLoadedDiagrams\([^)]*architectureDetector_default\))/,
      () => `if (false) {`,
    );
  }
  if (module.includes(`/node_modules/vscode-languageserver-protocol/`)) {
    trimmed = swap(
      trimmed,
      /\/\/ \S*\/node_modules\/vscode-jsonrpc\/[\s\S]*?\nvar (\w+) = __commonJS\(\{\s*"[^"]*\/vscode-languageserver-protocol\/lib\/common\/api\.js"[\s\S]*?(?=\/\/ \S*\/node_modules\/langium\/)/,
      (_, name) => `import * as languageServer from './mermaid-language-server.js';
var { Position, Range } = languageServer;
var ${name} = () => languageServer;
var init_main = () => {};
`,
    );
    trimmed = swap(
      trimmed,
      /\/\/ \S*\/node_modules\/vscode-languageserver-textdocument\/[\s\S]*?\nvar (TextDocument\w*);[\s\S]*?(?=\/\/ \S*\/node_modules\/vscode-uri\/)/,
      (_, name) => `var ${name} = languageServer.TextDocument;\n`,
    );
    trimmed = swap(
      trimmed,
      /\/\/ \S*\/node_modules\/vscode-uri\/[\s\S]*?(?=var \{ URI:)/,
      () => `var LIB = languageServer;\n`,
    );
    trimmed += `
export class CstParser extends Parser {
  constructor(tokens, config = DEFAULT_PARSER_CONFIG) {
    super(tokens, { ...config, outputCst: true });
  }
}
export { createToken, EOF, Lexer, tokenMatcher };
`;
  }
  return trimmed;
}

/**
 * The path of the module mermaid's parser is in. It has Chevrotain in it,
 * which the use case diagram imports as a package of its own.
 * @returns {string}
 */
function parserModule() {
  const dir = join(
    root,
    `node_modules`,
    `@mermaid-js`,
    `parser`,
    `dist`,
    `chunks`,
    `mermaid-parser.core`,
  );
  const module = readdirSync(dir)
    .filter((name) => name.endsWith(`.mjs`))
    .map((name) => join(dir, name))
    .find((path) => readFileSync(path, `utf-8`).includes(`/node_modules/chevrotain/`));
  if (!module) throw new Error(`no Chevrotain in mermaid's parser`);
  return module;
}

/**
 * Bundles mermaid.
 * @returns {Promise<string>}
 */
export async function bundleMermaid() {
  const { build } = await import(`esbuild`);
  const result = await build({
    stdin: {
      contents: `import mermaid from 'mermaid';\nwindow.mermaid = mermaid;`,
      resolveDir: root,
    },
    bundle: true,
    format: `iife`,
    legalComments: `none`,
    logLevel: `silent`,
    minify: true,
    target: `es2022`,
    write: false,
    plugins: [
      {
        name: `trim-mermaid`,
        setup({ onLoad, onResolve }) {
          onResolve({ filter: /^(katex|marked)$/ }, ({ path }) => ({
            path,
            namespace: `replaced`,
          }));
          onResolve({ filter: /^chevrotain$/ }, () => ({ path: parserModule() }));
          onResolve({ filter: /^\.\/mermaid-[a-z-]+\.js$/ }, ({ path }) => ({
            path: join(scripts, path),
          }));
          onLoad({ filter: /.*/, namespace: `replaced` }, ({ path }) => ({
            contents: REPLACED[/** @type {keyof typeof REPLACED} */ (path)],
            resolveDir: scripts,
          }));
          onLoad({ filter: /[\\/]@?mermaid(-js)?[\\/].*\.mjs$/ }, ({ path }) => ({
            contents: trim(readFileSync(path, `utf-8`)),
            resolveDir: dirname(path),
          }));
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}

if (process.argv[1] === thisFile && existsSync(dist)) {
  try {
    const bundle = await bundleMermaid();
    writeFileSync(join(dist, `mermaid.min.js`), bundle);
    console.log(`Bundled mermaid: ${Buffer.byteLength(bundle)} bytes`);
  } catch (error) {
    console.warn(`Mermaid keeps the bundle it has: ${error}`);
    if (process.env.CI) process.exitCode = 1;
  }
}
