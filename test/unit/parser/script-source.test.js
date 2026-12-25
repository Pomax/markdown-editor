/**
 * @fileoverview Unit tests for the scripts of a document: a script is a
 * `<script>` element with a `src`, and one without is no part of the
 * document.
 */

import assert from 'node:assert';
import { describe, it } from 'node:test';
import { parser } from '../../../src/parser/dfa-parser.js';
import { documentScripts, scriptSource } from '../../../src/parser/script-source.js';

describe(`scriptSource`, () => {
  it(`should give the src of an opening tag, quoted either way or unquoted`, () => {
    assert.strictEqual(scriptSource(`<script src="a.js">`), `a.js`);
    assert.strictEqual(scriptSource(`<script type="module" src='./b/c.js' async>`), `./b/c.js`);
    assert.strictEqual(scriptSource(`<script src=d.js defer>`), `d.js`);
    assert.strictEqual(scriptSource(`<script SRC = "e.js">`), `e.js`);
  });

  it(`should give nothing for an opening tag without a src`, () => {
    assert.strictEqual(scriptSource(`<script>`), ``);
    assert.strictEqual(scriptSource(`<script src="">`), ``);
    assert.strictEqual(scriptSource(`<script src="  ">`), ``);
    assert.strictEqual(scriptSource(`<script data-src="a.js">`), ``);
  });
});

describe(`documentScripts`, () => {
  it(`should list the scripts of a document in order, with their opening tags`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\n<script type="module" src="./a.js" async></script>\n\nText\n\n<script src="https://example.com/b.js"></script>`,
    );
    assert.deepStrictEqual(documentScripts(tree), [
      { src: `./a.js`, openingTag: `<script type="module" src="./a.js" async>` },
      { src: `https://example.com/b.js`, openingTag: `<script src="https://example.com/b.js">` },
    ]);
  });

  it(`should list a src that is named twice once`, async () => {
    const tree = await parser.parseDocument(
      `<script src="a.js"></script>\n\nText\n\n<script src="a.js" defer></script>`,
    );
    assert.deepStrictEqual(documentScripts(tree), [
      { src: `a.js`, openingTag: `<script src="a.js">` },
    ]);
  });

  it(`should list a script inside an HTML block`, async () => {
    const tree = await parser.parseDocument(`<div>\n\n<script src="a.js"></script>\n\n</div>`);
    assert.deepStrictEqual(
      documentScripts(tree).map((script) => script.src),
      [`a.js`],
    );
  });

  it(`should list nothing for a document without scripts`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\nText with \`<script src="a.js">\` in code.`,
    );
    assert.deepStrictEqual(documentScripts(tree), []);
  });

  it(`should list no script without a src, which the parser leaves out`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\n<script>\nalert(1)\n</script>\n\n<div>\n\n<script>\nalert(2)\n</script>\n\n</div>`,
    );
    assert.deepStrictEqual(documentScripts(tree), []);
    assert.doesNotMatch(tree.toMarkdown(), /script|alert/);
  });
});
