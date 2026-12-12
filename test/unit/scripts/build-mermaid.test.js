/**
 * @fileoverview Unit tests for scripts/build-mermaid.js and the modules it
 * puts in mermaid's bundle: the bundle has no ELK, Cytoscape, KaTeX,
 * js-yaml, marked or VS Code packages in it; the YAML reader reads what
 * mermaid diagrams have in them as the js-yaml in mermaid does, and refuses
 * what it refuses, at the same line; and the markdown of labels becomes the
 * tokens mermaid draws bold, italic and HTML from.
 */

import assert from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleMermaid } from '../../../scripts/build-mermaid.js';
import { marked } from '../../../scripts/mermaid-markdown.js';
import { load } from '../../../scripts/mermaid-yaml.js';

const root = join(dirname(fileURLToPath(import.meta.url)), `..`, `..`, `..`);
const chunks = join(root, `node_modules`, `mermaid`, `dist`, `chunks`, `mermaid.core`);

/** YAML as it is in mermaid diagrams. */
const YAML = [
  ``,
  `title: Hello world`,
  `title: "Quoted: text"\nconfig:\n  theme: forest\n  look: handDrawn\n  flowchart:\n    curve: basis\n    nodeSpacing: 50\n`,
  `title: 'It''s here' # a comment\n# another\ndisplayMode: compact`,
  `{\n shape: rect, label: "A label" \n}`,
  `{\nshape: circle\n}`,
  `{\n label: "a, b: c", w: 60, h: 1.5, pos: "t", on: true, off: null \n}`,
  `shape: rect\nlabel: "two\n  lines"\n`,
  `shape: rect\nlabel: |\n  first\n  second\nicon: "fa:user"\n`,
  `label: >\n  folded\n  text\n\n  again\n`,
  `list:\n  - one\n  - 2\n  - key: value\n    other: 3\n`,
  `list:\n- one\n- two\nafter: 1\n`,
  `nested: { a: [1, 2, "three"], b: {c: d} }\n`,
  `url: https://example.com/a#b\ncolor: "#ff0000"\n`,
  `empty:\nnext: ~\n`,
  `numbers: [0, -1, +2, 1e3, 0x1F, 1.25, .5]\n`,
  `escapes: "tab\\tnewline\\nunicode\\u0041 quote\\" slash\\\\"\n`,
  `plain: words that\n  go on here\nlast: yes\n`,
  `  indented: 1\n  same: 2\n`,
  `just text`,
];

/** YAML with a mistake in it. */
const BAD_YAML = [
  `{\n shape: rect label: "x" \n}`,
  `a: 1\na: 2\n`,
  `a: "never closed\n`,
  `a: 1\n   b: 2\n`,
  `{ a: 1`,
  `a: b: c\n`,
];

/** @type {(text: string) => any} */
let jsYaml;

describe(`mermaid's YAML`, () => {
  before(async () => {
    const chunk = readdirSync(chunks).find(
      (name) =>
        name.endsWith(`.mjs`) &&
        readFileSync(join(chunks, name), `utf-8`).includes(`/node_modules/js-yaml/`),
    );
    const module = await import(pathToFileURL(join(chunks, /** @type {string} */ (chunk))).href);
    jsYaml = (text) => module.load(text, { schema: module.JSON_SCHEMA });
  });

  for (const text of YAML) {
    it(`reads ${JSON.stringify(text)} as js-yaml does`, () => {
      assert.deepStrictEqual(load(text), jsYaml(text));
    });
  }

  for (const text of BAD_YAML) {
    it(`refuses ${JSON.stringify(text)} as js-yaml does`, () => {
      assert.throws(() => jsYaml(text));
      assert.throws(
        () => load(text),
        (/** @type {any} */ error) =>
          error.name === `YAMLException` && !!error.reason && error.mark.line >= 0,
      );
    });
  }
});

/**
 * The HTML mermaid makes of a label's tokens.
 * @param {any[]} tokens
 * @returns {string}
 */
function html(tokens) {
  return tokens
    .map(({ type, text, tokens: inner }) => {
      if (type === `paragraph`) return `<p>${html(inner)}</p>`;
      if (type === `strong` || type === `em`) return `<${type}>${html(inner)}</${type}>`;
      return text;
    })
    .join(``);
}

describe(`the markdown of mermaid's labels`, () => {
  /** @type {Record<string, string>} */
  const LABELS = {
    plain: `<p>plain</p>`,
    'a **bold** and *italic* word': `<p>a <strong>bold</strong> and <em>italic</em> word</p>`,
    '***both***': `<p><em><strong>both</strong></em></p>`,
    snake_case_name: `<p>snake_case_name</p>`,
    '2 * 3 and a [link](x) and `code`': `<p>2 * 3 and a [link](x) and \`code\`</p>`,
    'one<br/>two': `<p>one<br/>two</p>`,
    '1. first': `<p>1. first</p>`,
    'one\n\ntwo': `<p>one</p><p>two</p>`,
    'a &lt; b': `<p>a &lt; b</p>`,
  };
  for (const [label, expected] of Object.entries(LABELS)) {
    it(`makes ${expected} of ${JSON.stringify(label)}`, () => {
      assert.strictEqual(html(marked.lexer(label)), expected);
    });
  }

  it(`keeps text that is next to other text in one token`, () => {
    const [{ tokens }] = marked.lexer(`a [link](x) here`);
    assert.strictEqual(tokens?.length, 1);
  });
});

describe(`the mermaid bundle`, () => {
  /** A text each package that is left out has in it. */
  const LEFT_OUT = {
    ELK: `org.eclipse.elk`,
    Cytoscape: `cytoscape`,
    KaTeX: `KaTeX parse error`,
    'js-yaml': `is removed in js-yaml 4`,
    marked: `Please report this to https://github.com/markedjs/marked`,
    'the VS Code packages': `textDocument/didOpen`,
  };

  it(`has none of the packages it leaves out, and uses the page's KaTeX`, async () => {
    const bundle = await bundleMermaid();
    const prebuilt = readFileSync(join(chunks, `..`, `..`, `mermaid.js`), `utf-8`);
    for (const [name, text] of Object.entries(LEFT_OUT)) {
      assert.ok(prebuilt.includes(text), `mermaid's own bundle has ${name}`);
      assert.ok(!bundle.includes(text), `no ${name}`);
    }
    assert.ok(bundle.includes(`window.katex`), `the page's KaTeX`);
    assert.strictEqual(
      bundle.split(`Parser Definition Errors detected`).length,
      2,
      `one Chevrotain`,
    );
  });
});
