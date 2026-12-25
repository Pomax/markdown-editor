/**
 * @fileoverview Unit tests for the scripts of a document: a script is a
 * `<script>` element with a `src`, and one without is no part of the
 * document; a document's scripts are kept apart from its blocks, and
 * written under its title, before its style element.
 */

import assert from 'node:assert';
import { describe, it } from 'node:test';
import { parser } from '../../../src/parser/dfa-parser.js';
import {
  deferredScript,
  documentScripts,
  isFullPath,
  relativeScriptSource,
  rejectionNotice,
  relativeScripts,
  scriptSource,
  takeRejectedScripts,
} from '../../../src/parser/script-source.js';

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

describe(`The scripts of a parsed document`, () => {
  it(`should be kept apart from the document's blocks`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\nText\n\n<script src="a.js"></script>\n\nMore`,
    );
    assert.deepStrictEqual(
      tree.children.map((node) => node.type),
      [`heading1`, `paragraph`, `paragraph`],
    );
    assert.strictEqual(tree.scripts.length, 1);
  });

  it(`should be written under the title, wherever they were written`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\nText\n\n<script src="a.js"></script>\n\nMore\n\n<script src="b.js" defer></script>`,
    );
    assert.strictEqual(
      tree.toMarkdown(),
      `# Title\n\n<script src="a.js" defer></script>\n\n<script src="b.js" defer></script>\n\nText\n\nMore\n`,
    );
  });

  it(`should be written with defer, whether they were written with it or not`, async () => {
    const tree = await parser.parseDocument(
      [
        `<script src="a.js"></script>`,
        `<script src="b.js" defer></script>`,
        `<script type="module" src="c.js" async></script>`,
        `<script DEFER src="d.js"></script>`,
        `<script src="e.js" data-defer="no"></script>`,
      ].join(`\n\n`),
    );
    const written = [
      `<script src="a.js" defer></script>`,
      `<script src="b.js" defer></script>`,
      `<script type="module" src="c.js" async defer></script>`,
      `<script DEFER src="d.js"></script>`,
      `<script src="e.js" data-defer="no" defer></script>`,
    ];
    assert.strictEqual(tree.toMarkdown(), `${written.join(`\n\n`)}\n`);
  });

  it(`should be written between the title and the style element`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\n<style>\np { color: red; }\n</style>\n\nText\n\n<script src="a.js"></script>`,
    );
    assert.strictEqual(
      tree.toMarkdown(),
      `# Title\n\n<script src="a.js" defer></script>\n\n<style>\np { color: red; }\n</style>\n\nText\n`,
    );
  });

  it(`should be written first in a document without a title`, async () => {
    const tree = await parser.parseDocument(`Text\n\n<script src="a.js"></script>`);
    assert.strictEqual(tree.toMarkdown(), `<script src="a.js" defer></script>\n\nText\n`);
  });

  it(`should stay where they are written through a second parse`, async () => {
    const first = await parser.parseDocument(`# Title\n\nText\n\n<script src="a.js"></script>`);
    const second = await parser.parseDocument(first.toMarkdown());
    assert.strictEqual(second.toMarkdown(), first.toMarkdown());
  });

  it(`should be kept by a clone of the tree`, async () => {
    const tree = await parser.parseDocument(`# Title\n\n<script src="a.js"></script>`);
    assert.strictEqual(tree.clone().toMarkdown(), tree.toMarkdown());
  });
});

describe(`deferredScript`, () => {
  it(`should write a src as a script element with defer`, () => {
    assert.strictEqual(
      deferredScript(`./a.js`).toMarkdown(),
      `<script src="./a.js" defer></script>`,
    );
    assert.strictEqual(
      scriptSource(deferredScript(`./a.js`).attributes.openingTag ?? ``),
      `./a.js`,
    );
  });

  it(`should write a src with a double quote in single quotes`, () => {
    const node = deferredScript(`a"b.js`);
    assert.strictEqual(scriptSource(node.attributes.openingTag ?? ``), `a"b.js`);
  });
});

describe(`relativeScriptSource`, () => {
  it(`should name a file in the document's folder or below it from that folder`, () => {
    assert.strictEqual(relativeScriptSource(`/docs/a.js`, `/docs/note.md`), `./a.js`);
    assert.strictEqual(relativeScriptSource(`/docs/js/lib/a.js`, `/docs/note.md`), `./js/lib/a.js`);
    assert.strictEqual(
      relativeScriptSource(`C:\\docs\\js\\a.js`, `C:\\docs\\note.md`),
      `./js/a.js`,
    );
  });

  it(`should go up a folder for each folder between the document and the file`, () => {
    assert.strictEqual(relativeScriptSource(`/lib/a.js`, `/docs/note.md`), `../lib/a.js`);
    assert.strictEqual(relativeScriptSource(`/a.js`, `/docs/deep/note.md`), `../../a.js`);
    assert.strictEqual(
      relativeScriptSource(`C:\\lib\\a.js`, `C:\\docs\\deep\\note.md`),
      `../../lib/a.js`,
    );
    assert.strictEqual(relativeScriptSource(`/docs/note/a.js`, `/docs/note.md`), `./note/a.js`);
  });

  it(`should take a Windows drive in either case, and a path with the long-path prefix`, () => {
    assert.strictEqual(relativeScriptSource(`c:\\docs\\a.js`, `C:\\docs\\note.md`), `./a.js`);
    assert.strictEqual(
      relativeScriptSource(`\\\\?\\C:\\docs\\a.js`, `C:\\docs\\note.md`),
      `./a.js`,
    );
  });

  it(`should give nothing for a document without a file, or a file on another drive`, () => {
    assert.strictEqual(relativeScriptSource(`/docs/a.js`, undefined), null);
    assert.strictEqual(relativeScriptSource(`D:\\a.js`, `C:\\docs\\note.md`), null);
  });

  it(`should never give a full path`, () => {
    for (const [file, document] of [
      [`/docs/a.js`, `/docs/note.md`],
      [`/a.js`, `/docs/deep/note.md`],
      [`C:\\lib\\a.js`, `C:\\docs\\note.md`],
    ]) {
      assert.strictEqual(isFullPath(relativeScriptSource(file, document) ?? ``), false);
    }
  });
});

describe(`relativeScripts`, () => {
  it(`should rewrite a full path to the path from the document's folder`, async () => {
    const tree = await parser.parseDocument(
      [
        `# Title`,
        `<script src="/docs/js/a.js"></script>`,
        `<script type="module" src='/lib/b.js' async></script>`,
        `<script src="./c.js"></script>`,
        `<script src="https://example.com/d.js"></script>`,
      ].join(`\n\n`),
    );
    assert.strictEqual(relativeScripts(tree, `/docs/note.md`), true);
    assert.deepStrictEqual(
      documentScripts(tree).map((script) => script.openingTag),
      [
        `<script src="./js/a.js" defer>`,
        `<script type="module" src="../lib/b.js" async defer>`,
        `<script src="./c.js" defer>`,
        `<script src="https://example.com/d.js" defer>`,
      ],
    );
    assert.strictEqual(relativeScripts(tree, `/docs/note.md`), false);
  });

  it(`should take a script on another drive than the document out of the document`, async () => {
    const tree = await parser.parseDocument(
      [
        `# Title`,
        `<script src="D:\\lib\\a.js"></script>`,
        `<script src="C:\\docs\\js\\b.js"></script>`,
        `Text`,
      ].join(`\n\n`),
    );
    assert.strictEqual(relativeScripts(tree, `C:\\docs\\note.md`), true);
    assert.strictEqual(
      tree.toMarkdown(),
      `# Title\n\n<script src="./js/b.js" defer></script>\n\nText\n`,
    );
  });

  it(`should leave every script as it is for a document without a file`, async () => {
    const tree = await parser.parseDocument(`<script src="/docs/a.js"></script>`);
    assert.strictEqual(relativeScripts(tree, undefined), false);
    assert.strictEqual(documentScripts(tree)[0].src, `/docs/a.js`);
  });
});

describe(`Rejected script elements`, () => {
  it(`should be noted, each by why, until they are taken`, async () => {
    takeRejectedScripts();
    const tree = await parser.parseDocument(
      [
        `# Title`,
        `<script>\nalert(1)\n</script>`,
        `<script src="a.js"></script>`,
        `<script src="D:\\lib\\b.js"></script>`,
        `<div>\n\n<script>\nalert(2)\n</script>\n\n</div>`,
      ].join(`\n\n`),
    );
    assert.deepStrictEqual(takeRejectedScripts(), [`no-src`, `no-src`]);
    relativeScripts(tree, `C:\\docs\\note.md`);
    assert.deepStrictEqual(takeRejectedScripts(), [`other-drive`]);
    assert.deepStrictEqual(takeRejectedScripts(), []);
  });

  it(`should not be noted for a document whose scripts are all kept`, async () => {
    takeRejectedScripts();
    const tree = await parser.parseDocument(`# Title\n\n<script src="/docs/a.js"></script>`);
    relativeScripts(tree, `/docs/note.md`);
    assert.deepStrictEqual(takeRejectedScripts(), []);
  });

  it(`should be told of by how many there were and why`, () => {
    assert.strictEqual(rejectionNotice([`no-src`]), `A script element without a src was rejected`);
    assert.strictEqual(
      rejectionNotice([`other-drive`]),
      `A script element on another drive than the document was rejected`,
    );
    assert.strictEqual(
      rejectionNotice([`no-src`, `no-src`]),
      `2 script elements without a src were rejected`,
    );
    assert.strictEqual(
      rejectionNotice([`no-src`, `other-drive`, `no-src`]),
      `3 script elements without a src or on another drive than the document were rejected`,
    );
  });
});

describe(`isFullPath`, () => {
  it(`should know the full path of a local file`, () => {
    for (const src of [`/docs/a.js`, `C:\\docs\\a.js`, `c:/docs/a.js`, `\\\\server\\share\\a.js`]) {
      assert.strictEqual(isFullPath(src), true, src);
    }
  });

  it(`should not take a relative path or a URL for one`, () => {
    for (const src of [
      `a.js`,
      `./a.js`,
      `../lib/a.js`,
      `https://example.com/a.js`,
      `//example.com/a.js`,
    ]) {
      assert.strictEqual(isFullPath(src), false, src);
    }
  });
});

describe(`documentScripts`, () => {
  it(`should list the scripts of a document in order, with their opening tags`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\n<script type="module" src="./a.js" async></script>\n\nText\n\n<script src="https://example.com/b.js"></script>`,
    );
    assert.deepStrictEqual(documentScripts(tree), [
      { src: `./a.js`, openingTag: `<script type="module" src="./a.js" async defer>` },
      {
        src: `https://example.com/b.js`,
        openingTag: `<script src="https://example.com/b.js" defer>`,
      },
    ]);
  });

  it(`should list a src that is named twice once`, async () => {
    const tree = await parser.parseDocument(
      `<script src="a.js"></script>\n\nText\n\n<script src="a.js" defer></script>`,
    );
    assert.deepStrictEqual(documentScripts(tree), [
      { src: `a.js`, openingTag: `<script src="a.js" defer>` },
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
