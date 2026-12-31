/**
 * @fileoverview Unit tests for the DFA-based markdown parser.
 *
 * These tests verify that DFAParser produces the correct SyntaxTree
 * output for all supported markdown constructs.
 */

import assert from 'node:assert';
import { beforeEach, describe, it } from 'node:test';
import { collectStyles, parser } from '../../../src/parser/dfa-parser.js';
import { tokenize } from '../../../src/parser/dfa-tokenizer.js';

describe(`Links in headings of a parsed document`, () => {
  it(`should keep only the text of a link in a heading`, async () => {
    const tree = await parser.parseDocument(`## This is a [level 2](http://example.com) heading`);
    assert.strictEqual(tree.children[0].type, `heading2`);
    assert.strictEqual(tree.children[0].content, `This is a level 2 heading`);
    assert.strictEqual(tree.toMarkdown(), `## This is a level 2 heading\n`);
  });

  it(`should keep the formatting of the link's text`, async () => {
    const tree = await parser.parseDocument(`# A [**bold** link](http://example.com)`);
    assert.strictEqual(tree.toMarkdown(), `# A **bold** link\n`);
  });

  it(`should keep only the text of a link in a heading inside a quote`, async () => {
    const tree = await parser.parseDocument(`> ### A [link](http://example.com)`);
    assert.strictEqual(tree.toMarkdown(), `> ### A link\n`);
  });

  it(`should leave a link outside a heading as written`, async () => {
    const tree = await parser.parseDocument(`A [link](http://example.com)`);
    assert.strictEqual(tree.toMarkdown(), `A [link](http://example.com)\n`);
  });
});

describe(`DFA Tokenizer`, () => {
  it(`should tokenize an empty string to just EOF`, () => {
    const tokens = tokenize(``);
    assert.strictEqual(tokens.length, 1);
    assert.strictEqual(tokens[0].type, `EOF`);
  });

  it(`should tokenize plain text into a single TEXT token`, () => {
    const tokens = tokenize(`hello`);
    assert.strictEqual(tokens.length, 2); // TEXT + EOF
    assert.strictEqual(tokens[0].type, `TEXT`);
    assert.strictEqual(tokens[0].value, `hello`);
  });

  it(`should produce individual tokens for special characters`, () => {
    const tokens = tokenize(`# `);
    assert.strictEqual(tokens[0].type, `HASH`);
    assert.strictEqual(tokens[1].type, `SPACE`);
  });

  it(`should tokenize newlines as NEWLINE tokens`, () => {
    const tokens = tokenize(`a\nb`);
    assert.strictEqual(tokens.length, 4); // TEXT NEWLINE TEXT EOF
    assert.strictEqual(tokens[0].type, `TEXT`);
    assert.strictEqual(tokens[0].value, `a`);
    assert.strictEqual(tokens[1].type, `NEWLINE`);
    assert.strictEqual(tokens[2].type, `TEXT`);
    assert.strictEqual(tokens[2].value, `b`);
  });

  it(`should tokenize digits as DIGIT tokens`, () => {
    const tokens = tokenize(`1`);
    assert.strictEqual(tokens[0].type, `DIGIT`);
    assert.strictEqual(tokens[0].value, `1`);
  });

  it(`should tokenize a heading line into its component tokens`, () => {
    const tokens = tokenize(`## Hello`);
    const types = tokens.map((t) => t.type);
    assert.deepStrictEqual(types, [`HASH`, `HASH`, `SPACE`, `TEXT`, `EOF`]);
  });

  it(`should tokenize backtick fences`, () => {
    const tokens = tokenize(`\`\`\`js\ncode\n\`\`\``);
    assert.strictEqual(tokens[0].type, `BACKTICK`);
    assert.strictEqual(tokens[1].type, `BACKTICK`);
    assert.strictEqual(tokens[2].type, `BACKTICK`);
    assert.strictEqual(tokens[3].type, `TEXT`);
    assert.strictEqual(tokens[3].value, `js`);
  });

  it(`should tokenize HTML angle brackets`, () => {
    const tokens = tokenize(`<div>`);
    assert.strictEqual(tokens[0].type, `LT`);
    assert.strictEqual(tokens[1].type, `TEXT`);
    assert.strictEqual(tokens[1].value, `div`);
    assert.strictEqual(tokens[2].type, `GT`);
  });

  it(`should tokenize pipes for tables`, () => {
    const tokens = tokenize(`| a | b |`);
    assert.strictEqual(tokens[0].type, `PIPE`);
  });
});

describe(`DFAParser`, () => {
  describe(`parse`, () => {
    it(`should return an empty tree for empty input`, async () => {
      const tree = await parser.parse(``);
      assert.strictEqual(tree.children.length, 0);
    });

    it(`should parse a simple paragraph`, async () => {
      const tree = await parser.parse(`Hello, world!`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      assert.strictEqual(tree.children[0].content, `Hello, world!`);
    });

    it(`should parse multiple paragraphs`, async () => {
      const tree = await parser.parse(`First paragraph\n\nSecond paragraph`);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      assert.strictEqual(tree.children[0].content, `First paragraph`);
      assert.strictEqual(tree.children[1].type, `paragraph`);
      assert.strictEqual(tree.children[1].content, `Second paragraph`);
    });
  });

  describe(`headings`, () => {
    it(`should parse heading level 1`, async () => {
      const tree = await parser.parse(`# Heading 1`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `heading1`);
      assert.strictEqual(tree.children[0].content, `Heading 1`);
    });

    it(`should parse heading level 2`, async () => {
      const tree = await parser.parse(`## Heading 2`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `heading2`);
      assert.strictEqual(tree.children[0].content, `Heading 2`);
    });

    it(`should parse heading level 3`, async () => {
      const tree = await parser.parse(`### Heading 3`);
      assert.strictEqual(tree.children[0].type, `heading3`);
    });

    it(`should parse heading level 4`, async () => {
      const tree = await parser.parse(`#### Heading 4`);
      assert.strictEqual(tree.children[0].type, `heading4`);
    });

    it(`should parse heading level 5`, async () => {
      const tree = await parser.parse(`##### Heading 5`);
      assert.strictEqual(tree.children[0].type, `heading5`);
    });

    it(`should parse heading level 6`, async () => {
      const tree = await parser.parse(`###### Heading 6`);
      assert.strictEqual(tree.children[0].type, `heading6`);
    });

    it(`should parse multiple headings`, async () => {
      const tree = await parser.parse(`# First\n## Second\n### Third`);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `heading1`);
      assert.strictEqual(tree.children[1].type, `heading2`);
      assert.strictEqual(tree.children[2].type, `heading3`);
    });

    it(`should preserve heading content with inline formatting`, async () => {
      const tree = await parser.parse(`## Hello **world**`);
      assert.strictEqual(tree.children[0].content, `Hello **world**`);
    });
  });

  describe(`blockquotes`, () => {
    it(`should parse a blockquote`, async () => {
      const tree = await parser.parse(`> This is a quote`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `blockquote`);
      assert.strictEqual(tree.children[0].children.length, 1);
      assert.strictEqual(tree.children[0].children[0].type, `paragraph`);
      assert.strictEqual(tree.children[0].children[0].content, `This is a quote`);
    });

    it(`should parse multi-line blockquotes`, async () => {
      const tree = await parser.parse(`> Line 1\n> Line 2`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `blockquote`);
      assert.strictEqual(tree.children[0].children.length, 1);
      assert.strictEqual(tree.children[0].children[0].type, `paragraph`);
      assert.strictEqual(tree.children[0].children[0].content, `Line 1\nLine 2`);
    });

    it(`should parse a quote inside a quote`, async () => {
      const tree = await parser.parse(`> > text`);
      assert.strictEqual(tree.children.length, 1);
      const outer = tree.children[0];
      assert.strictEqual(outer.type, `blockquote`);
      assert.strictEqual(outer.children.length, 1);
      const inner = outer.children[0];
      assert.strictEqual(inner.type, `blockquote`);
      assert.strictEqual(inner.children.length, 1);
      assert.strictEqual(inner.children[0].type, `paragraph`);
      assert.strictEqual(inner.children[0].content, `text`);
    });

    it(`should nest one quote level per > marker`, async () => {
      const tree = await parser.parse(`> > > > text`);
      assert.strictEqual(tree.children.length, 1);
      let node = tree.children[0];
      for (let level = 0; level < 4; level++) {
        assert.strictEqual(node.type, `blockquote`);
        assert.strictEqual(node.children.length, 1);
        node = node.children[0];
      }
      assert.strictEqual(node.type, `paragraph`);
      assert.strictEqual(node.content, `text`);
    });

    it(`should parse a nested quote that follows text in the same quote`, async () => {
      const tree = await parser.parse(`> outer\n> > inner`);
      assert.strictEqual(tree.children.length, 1);
      const outer = tree.children[0];
      assert.deepStrictEqual(
        outer.children.map((child) => child.type),
        [`paragraph`, `blockquote`],
      );
      assert.strictEqual(outer.children[0].content, `outer`);
      assert.strictEqual(outer.children[1].children[0].type, `paragraph`);
      assert.strictEqual(outer.children[1].children[0].content, `inner`);
    });

    it(`should parse any markdown as quote content`, async () => {
      const md = [
        `> # Title`,
        `>`,
        `> - one`,
        `> - two`,
        `>`,
        `> \`\`\`js`,
        `> code`,
        `> \`\`\``,
        `>`,
        `> **bold** text`,
      ].join(`\n`);
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 1);
      const quote = tree.children[0];
      assert.deepStrictEqual(
        quote.children.map((child) => child.type),
        [`heading1`, `list-item`, `list-item`, `code-block`, `paragraph`],
      );
      assert.strictEqual(quote.children[0].content, `Title`);
      assert.strictEqual(quote.children[1].content, `one`);
      assert.strictEqual(quote.children[2].content, `two`);
      assert.strictEqual(quote.children[3].content, `code`);
      assert.strictEqual(quote.children[3].attributes.language, `js`);
      assert.strictEqual(quote.children[4].content, `**bold** text`);
    });

    it(`should treat quotes that follow one another as one quote`, async () => {
      const tree = await parser.parse(`> first\n\n> second`);
      assert.strictEqual(tree.children.length, 1);
      assert.deepStrictEqual(
        tree.children[0].children.map((child) => child.content),
        [`first`, `second`],
      );
      assert.strictEqual(tree.toMarkdown(), `> first\n>\n> second\n`);
    });

    it(`should treat nested quotes that follow one another as one nested quote`, async () => {
      const tree = await parser.parse(`> > first\n>\n> > second`);
      assert.strictEqual(tree.children.length, 1);
      const outer = tree.children[0];
      assert.strictEqual(outer.children.length, 1);
      assert.deepStrictEqual(
        outer.children[0].children.map((child) => child.content),
        [`first`, `second`],
      );
    });

    it(`should give quote content its document line numbers`, async () => {
      const tree = await parser.parse(`intro\n\n> outer\n> > inner`);
      assert.strictEqual(tree.children.length, 2);
      const outer = tree.children[1];
      assert.strictEqual(outer.startLine, 2);
      assert.strictEqual(outer.endLine, 3);
      assert.strictEqual(outer.children[0].startLine, 2);
      assert.strictEqual(outer.children[0].endLine, 2);
      assert.strictEqual(outer.children[1].startLine, 3);
      assert.strictEqual(outer.children[1].endLine, 3);
      assert.strictEqual(outer.children[1].children[0].startLine, 3);
      assert.strictEqual(outer.children[1].children[0].endLine, 3);
    });
  });

  describe(`code blocks`, () => {
    it(`should parse a code block`, async () => {
      const tree = await parser.parse(`\`\`\`\ncode here\n\`\`\``);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[0].content, `code here`);
    });

    it(`should parse a code block with language`, async () => {
      const tree = await parser.parse(`\`\`\`javascript\nconst x = 1;\n\`\`\``);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[0].attributes.language, `javascript`);
      assert.strictEqual(tree.children[0].content, `const x = 1;`);
    });

    it(`should parse a multi-line code block`, async () => {
      const tree = await parser.parse(`\`\`\`\nline 1\nline 2\nline 3\n\`\`\``);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[0].content, `line 1\nline 2\nline 3`);
    });

    it(`should parse a code block with empty language`, async () => {
      const tree = await parser.parse(`\`\`\`\nfoo\n\`\`\``);
      assert.strictEqual(tree.children[0].attributes.language, ``);
    });

    it(`should preserve special characters inside code blocks`, async () => {
      const tree = await parser.parse(`\`\`\`\n# not a heading\n> not a quote\n\`\`\``);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.ok(tree.children[0].content.includes(`# not a heading`));
      assert.ok(tree.children[0].content.includes(`> not a quote`));
    });

    it(`should parse a four-backtick code fence`, async () => {
      const tree = await parser.parse(`\`\`\`\`\ncode\n\`\`\`\``);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[0].content, `code`);
    });

    it(`should parse a four-backtick fence with language`, async () => {
      const tree = await parser.parse(`\`\`\`\`js\ncode\n\`\`\`\``);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[0].attributes.language, `js`);
      assert.strictEqual(tree.children[0].content, `code`);
    });

    it(`should treat three backticks inside a four-backtick fence as literal text`, async () => {
      const tree = await parser.parse(`\`\`\`\`\n\`\`\`\nstill code\n\`\`\`\n\`\`\`\``);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[0].content, `\`\`\`\nstill code\n\`\`\``);
    });

    it(`should require exact backtick count to close`, async () => {
      const tree = await parser.parse(`\`\`\`\`\`\n\`\`\`\n\`\`\`\`\nstill code\n\`\`\`\`\``);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[0].content, `\`\`\`\n\`\`\`\`\nstill code`);
    });

    it(`should not treat backticks at EOF as a code fence`, async () => {
      const tree = await parser.parse(`\`\`\``);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
    });

    it(`should not treat backticks with language at EOF as a code fence`, async () => {
      const tree = await parser.parse(`\`\`\`js`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
    });

    it(`should round-trip a four-backtick code block whose content has a line of three backticks`, async () => {
      const md = `\`\`\`\`\n\`\`\`\ncode\n\`\`\`\n\`\`\`\``;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children[0].fenceCount, 4);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should write a four-backtick code block with fences of three when no line of its content ends in backticks`, async () => {
      const tree = await parser.parse(`\`\`\`\`\ncode with \`\`\` inside\n\`\`\`\``);
      assert.strictEqual(tree.children[0].fenceCount, 3);
      assert.strictEqual(tree.toMarkdown(), `\`\`\`\ncode with \`\`\` inside\n\`\`\`\n`);
    });

    it(`should write a six-backtick code block with fences of three when no line of its content ends in backticks`, async () => {
      const tree = await parser.parse(`\`\`\`\`\`\`\n\`\`\`\`\` inside\n\`\`\`\`\`\``);
      assert.strictEqual(tree.toMarkdown(), `\`\`\`\n\`\`\`\`\` inside\n\`\`\`\n`);
    });

    it(`should parse text after a closed four-backtick fence`, async () => {
      const tree = await parser.parse(`\`\`\`\`\ncode\n\`\`\`\`\n\ntext after`);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[1].type, `paragraph`);
      assert.strictEqual(tree.children[1].content, `text after`);
    });

    it(`a four-backtick fence keeps three-backtick sequences inside it as literal text`, async () => {
      const md = `This is a paragraph of text.\n\n\`\`\`\`\ncode with \`\`\` in it\nand more \`\`\` here\n\`\`\`\`\n\nAnd this is regular text again.`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      assert.strictEqual(tree.children[1].type, `code-block`);
      assert.strictEqual(tree.children[1].content, `code with \`\`\` in it\nand more \`\`\` here`);
      assert.strictEqual(tree.children[2].type, `paragraph`);
      // No line of the content ends in backticks, so it is written with fences of three.
      assert.strictEqual(tree.toMarkdown(), `${md.replaceAll(`\`\`\`\`\n`, `\`\`\`\n`)}\n`);
    });

    it(`a ten-backtick fence keeps nine backticks inside it as literal text`, async () => {
      const md = `This is text\n\n\`\`\`\`\`\`\`\`\`\`\nThis is code, with \`\`\`\`\`\`\`\`\` in it\n\`\`\`\`\`\`\`\`\`\`\n\nBut this is text again.`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      assert.strictEqual(tree.children[1].type, `code-block`);
      assert.strictEqual(tree.children[1].content, `This is code, with \`\`\`\`\`\`\`\`\` in it`);
      assert.strictEqual(tree.children[2].type, `paragraph`);
      // No line of the content ends in backticks, so it is written with fences of three.
      const tenBackticks = `\``.repeat(10);
      assert.strictEqual(tree.toMarkdown(), `${md.replaceAll(`${tenBackticks}\n`, `\`\`\`\n`)}\n`);
    });
  });

  describe(`math blocks`, () => {
    it(`should parse \\[ and \\] lines into a math block`, async () => {
      const tree = await parser.parse(`\\[\n\\frac{\\pi}{2}\n\\]`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `math-block`);
      assert.strictEqual(tree.children[0].content, `\\frac{\\pi}{2}`);
    });

    it(`should keep every line between the delimiters`, async () => {
      const tree = await parser.parse(`\\[\na = b \\\\\nc = d\n\\]`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].content, `a = b \\\\\nc = d`);
    });

    it(`should parse text after a closed math block`, async () => {
      const tree = await parser.parse(`\\[\nx\n\\]\n\ntext after`);
      assert.deepStrictEqual(
        tree.children.map((node) => node.type),
        [`math-block`, `paragraph`],
      );
      assert.strictEqual(tree.children[1].content, `text after`);
    });

    it(`should start a math block on the line after a paragraph`, async () => {
      const tree = await parser.parse(`text before\n\\[\nx\n\\]`);
      assert.deepStrictEqual(
        tree.children.map((node) => node.type),
        [`paragraph`, `math-block`],
      );
      assert.strictEqual(tree.children[0].content, `text before`);
    });

    it(`should not close on a line that only starts with \\]`, async () => {
      const tree = await parser.parse(`\\[\n\\]x\n\\]`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].content, `\\]x`);
    });

    it(`should not close on a \\] after other text on its line`, async () => {
      const tree = await parser.parse(`\\[\na \\]\n\\]`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].content, `a \\]`);
    });

    it(`should not start a math block when \\[ has text after it on its line`, async () => {
      const tree = await parser.parse(`\\[x\n\\]`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
    });

    it(`should run an unclosed math block to the end of the document`, async () => {
      const tree = await parser.parse(`\\[\nx\ny`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `math-block`);
      assert.strictEqual(tree.children[0].content, `x\ny`);
    });

    it(`should round-trip through toMarkdown`, async () => {
      const md = `before\n\n\\[\n\\frac{\\pi}{2}\n\\]\n\nafter`;
      const tree = await parser.parse(md);
      assert.deepStrictEqual(
        tree.children.map((node) => node.type),
        [`paragraph`, `math-block`, `paragraph`],
      );
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });
  });

  describe(`tables of contents`, () => {
    /**
     * The type and content of each block of a tree.
     * @param {import('../../../src/parser/syntax-tree.js').SyntaxTree} tree
     * @returns {string[][]}
     */
    const blocksOf = (tree) => tree.children.map((node) => [node.type, node.content]);

    for (const source of [
      `[TOC]`,
      `[[_TOC_]]`,
      `{{ .TableOfContents }}`,
      `{{.TableOfContents}}`,
      `* TOC\n{:toc}`,
      `- Contents\n{:toc}`,
      `1. TOC\n{:toc}`,
    ]) {
      it(`should parse ${JSON.stringify(source)} into a toc block holding it as written`, async () => {
        const tree = await parser.parse(source);
        assert.deepStrictEqual(blocksOf(tree), [[`toc`, source]]);
        assert.strictEqual(tree.toMarkdown(), `${source}\n`);
      });
    }

    it(`should round-trip a toc block between paragraphs`, async () => {
      const md = `before\n\n[TOC]\n\nafter`;
      const tree = await parser.parse(md);
      assert.deepStrictEqual(blocksOf(tree), [
        [`paragraph`, `before`],
        [`toc`, `[TOC]`],
        [`paragraph`, `after`],
      ]);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should start a toc block on the line after a paragraph`, async () => {
      const md = `text before\n[TOC]\ntext after`;
      const tree = await parser.parse(md);
      assert.deepStrictEqual(blocksOf(tree), [
        [`paragraph`, `text before`],
        [`toc`, `[TOC]`],
        [`paragraph`, `text after`],
      ]);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should leave a marker with other text on its line a paragraph`, async () => {
      for (const md of [`[TOC] and more`, `see [TOC]`, `{{ .TableOfContents }} here`]) {
        assert.deepStrictEqual(blocksOf(await parser.parse(md)), [[`paragraph`, md]]);
      }
    });

    it(`should leave a list item with an empty line before {:toc} a list item`, async () => {
      const tree = await parser.parse(`* TOC\n\n{:toc}`);
      assert.deepStrictEqual(blocksOf(tree), [
        [`list-item`, `TOC`],
        [`paragraph`, `{:toc}`],
      ]);
    });

    it(`should leave the items of a longer list above {:toc} list items`, async () => {
      const md = `- one\n- two\n{:toc}`;
      const tree = await parser.parse(md);
      assert.deepStrictEqual(blocksOf(tree), [
        [`list-item`, `one`],
        [`list-item`, `two`],
        [`paragraph`, `{:toc}`],
      ]);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should parse a {:.no_toc} line under a heading into that heading`, async () => {
      const md = `## Skipped\n{:.no_toc}\n\n## Listed`;
      const tree = await parser.parse(md);
      assert.deepStrictEqual(blocksOf(tree), [
        [`heading2`, `Skipped`],
        [`heading2`, `Listed`],
      ]);
      assert.strictEqual(tree.children[0].attributes.noToc, true);
      assert.strictEqual(tree.children[1].attributes.noToc, undefined);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should leave {:.no_toc} after an empty line a paragraph`, async () => {
      const tree = await parser.parse(`## A\n\n{:.no_toc}`);
      assert.deepStrictEqual(blocksOf(tree), [
        [`heading2`, `A`],
        [`paragraph`, `{:.no_toc}`],
      ]);
      assert.strictEqual(tree.children[0].attributes.noToc, undefined);
    });

    it(`should parse every one of them as the text it is while inlineToc is off`, async () => {
      const md = `[TOC]\n\n* TOC\n{:toc}\n\n## A\n{:.no_toc}`;
      parser.inlineToc = false;
      try {
        const tree = await parser.parse(md);
        assert.deepStrictEqual(blocksOf(tree), [
          [`paragraph`, `[TOC]`],
          [`list-item`, `TOC`],
          [`paragraph`, `{:toc}`],
          [`heading2`, `A`],
          [`paragraph`, `{:.no_toc}`],
        ]);
        assert.strictEqual(tree.children[3].attributes.noToc, undefined);
      } finally {
        parser.inlineToc = true;
      }
    });
  });

  describe(`lists`, () => {
    it(`should parse an unordered list item with dash`, async () => {
      const tree = await parser.parse(`- Item 1`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `list-item`);
      assert.strictEqual(tree.children[0].content, `Item 1`);
      assert.strictEqual(tree.children[0].attributes.ordered, false);
    });

    it(`should parse an unordered list item with star`, async () => {
      const tree = await parser.parse(`* Item 1`);
      assert.strictEqual(tree.children[0].type, `list-item`);
      assert.strictEqual(tree.children[0].attributes.ordered, false);
    });

    it(`should parse an unordered list item with plus`, async () => {
      const tree = await parser.parse(`+ Item 1`);
      assert.strictEqual(tree.children[0].type, `list-item`);
      assert.strictEqual(tree.children[0].attributes.ordered, false);
    });

    it(`should parse an ordered list item`, async () => {
      const tree = await parser.parse(`1. Item 1`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `list-item`);
      assert.strictEqual(tree.children[0].attributes.ordered, true);
      assert.strictEqual(tree.children[0].content, `Item 1`);
    });

    it(`should write every numbered list item as 1.`, async () => {
      const tree = await parser.parse(`3. Third item\n7. Seventh item\n  12. Nested item`);
      assert.strictEqual(tree.toMarkdown(), `1. Third item\n1. Seventh item\n  1. Nested item\n`);
    });

    it(`should parse indented list items`, async () => {
      const tree = await parser.parse(`- Item 1\n  - Nested item`);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].attributes.indent, 0);
      assert.strictEqual(tree.children[1].attributes.indent, 1);
    });

    it(`should parse multiple list items`, async () => {
      const tree = await parser.parse(`- One\n- Two\n- Three`);
      assert.strictEqual(tree.children.length, 3);
      for (const child of tree.children) {
        assert.strictEqual(child.type, `list-item`);
      }
    });

    it(`should parse an unchecked checklist item`, async () => {
      const tree = await parser.parse(`- [ ] Task`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `list-item`);
      assert.strictEqual(tree.children[0].content, `Task`);
      assert.strictEqual(tree.children[0].attributes.ordered, false);
      assert.strictEqual(tree.children[0].attributes.checked, false);
    });

    it(`should parse a checked checklist item with lowercase x`, async () => {
      const tree = await parser.parse(`- [x] Done`);
      assert.strictEqual(tree.children[0].content, `Done`);
      assert.strictEqual(tree.children[0].attributes.checked, true);
    });

    it(`should parse a checked checklist item with uppercase X`, async () => {
      const tree = await parser.parse(`- [X] Done`);
      assert.strictEqual(tree.children[0].content, `Done`);
      assert.strictEqual(tree.children[0].attributes.checked, true);
    });

    it(`should parse checklist items with star marker`, async () => {
      const tree = await parser.parse(`* [ ] Star task`);
      assert.strictEqual(tree.children[0].type, `list-item`);
      assert.strictEqual(tree.children[0].content, `Star task`);
      assert.strictEqual(tree.children[0].attributes.checked, false);
    });

    it(`should parse indented checklist items`, async () => {
      const tree = await parser.parse(`- [ ] Top\n  - [x] Nested`);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].attributes.indent, 0);
      assert.strictEqual(tree.children[0].attributes.checked, false);
      assert.strictEqual(tree.children[1].attributes.indent, 1);
      assert.strictEqual(tree.children[1].attributes.checked, true);
    });

    it(`should roundtrip checklist items through toMarkdown`, async () => {
      const tree = await parser.parse(`- [ ] Unchecked\n- [x] Checked`);
      assert.strictEqual(tree.children[0].toMarkdown(), `- [ ] Unchecked`);
      assert.strictEqual(tree.children[1].toMarkdown(), `- [x] Checked`);
    });

    it(`should not treat regular list items as checklists`, async () => {
      const tree = await parser.parse(`- Regular item`);
      assert.strictEqual(tree.children[0].attributes.checked, undefined);
    });
  });

  describe(`horizontal rules`, () => {
    it(`should parse horizontal rule with dashes`, async () => {
      const tree = await parser.parse(`---\n`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `horizontal-rule`);
    });

    it(`should parse horizontal rule with asterisks`, async () => {
      const tree = await parser.parse(`***\n`);
      assert.strictEqual(tree.children[0].type, `horizontal-rule`);
    });

    it(`should parse horizontal rule with underscores`, async () => {
      const tree = await parser.parse(`___\n`);
      assert.strictEqual(tree.children[0].type, `horizontal-rule`);
    });

    it(`should parse horizontal rule with more than three chars`, async () => {
      const tree = await parser.parse(`-----\n`);
      assert.strictEqual(tree.children[0].type, `horizontal-rule`);
    });
  });

  describe(`tables`, () => {
    it(`should parse a simple table`, async () => {
      const markdown = `| A | B |\n|---|---|\n| 1 | 2 |`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `table`);
    });

    it(`should preserve table content exactly`, async () => {
      const markdown = `| A | B |\n|---|---|\n| 1 | 2 |`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children[0].content, markdown);
    });

    it(`should parse a table with multiple rows`, async () => {
      const markdown = `| A | B | C |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `table`);
      assert.strictEqual(tree.children[0].content, markdown);
    });

    it(`should round-trip a table through toMarkdown`, async () => {
      const markdown = `| A | B |\n|---|---|\n| 1 | 2 |`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children[0].toMarkdown(), markdown);
    });

    it(`should parse a table among other elements`, async () => {
      const markdown = `# Title\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nSome text`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `heading1`);
      assert.strictEqual(tree.children[1].type, `table`);
      assert.strictEqual(tree.children[2].type, `paragraph`);
    });
  });

  describe(`images`, () => {
    it(`should parse a bare image as a paragraph holding the image`, async () => {
      const tree = await parser.parse(`![alt text](image.png)`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      assert.strictEqual(tree.children[0].content, `![alt text](image.png)`);
      const [img] = tree.children[0].children;
      assert.strictEqual(img.type, `inline-image`);
      assert.strictEqual(img.attributes.alt, `alt text`);
      assert.strictEqual(img.attributes.src, `image.png`);
    });

    it(`should parse an image with empty alt text`, async () => {
      const tree = await parser.parse(`![](photo.jpg)`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [img] = tree.children[0].children;
      assert.strictEqual(img.type, `inline-image`);
      assert.strictEqual(img.attributes.alt, ``);
      assert.strictEqual(img.attributes.src, `photo.jpg`);
    });

    it(`should parse a linked image as a paragraph holding a link around the image`, async () => {
      const tree = await parser.parse(`[![logo](logo.png)](https://example.com)`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [link] = tree.children[0].children;
      assert.strictEqual(link.type, `link`);
      assert.strictEqual(link.attributes.href, `https://example.com`);
      const [img] = link.children;
      assert.strictEqual(img.type, `inline-image`);
      assert.strictEqual(img.attributes.alt, `logo`);
      assert.strictEqual(img.attributes.src, `logo.png`);
    });

    it(`should round-trip a bare image through toMarkdown`, async () => {
      const markdown = `![alt text](image.png)`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children[0].toMarkdown(), markdown);
    });

    it(`should round-trip a linked image through toMarkdown`, async () => {
      const markdown = `[![logo](logo.png)](https://example.com)`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children[0].toMarkdown(), markdown);
    });

    it(`should parse an image with a full URL`, async () => {
      const tree = await parser.parse(`![photo](https://example.com/img.jpg)`);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [img] = tree.children[0].children;
      assert.strictEqual(img.attributes.src, `https://example.com/img.jpg`);
    });

    it(`should parse an image among other elements`, async () => {
      const markdown = `# Title\n\n![photo](img.png)\n\nSome text`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `heading1`);
      assert.strictEqual(tree.children[1].type, `paragraph`);
      assert.strictEqual(tree.children[1].children[0].type, `inline-image`);
      assert.strictEqual(tree.children[2].type, `paragraph`);
    });

    it(`should parse an HTML img tag with src, alt and style`, async () => {
      const tree = await parser.parse(`<img src="photo.png" alt="A photo" style="zoom: 80%;" />`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [img] = tree.children[0].children;
      assert.strictEqual(img.attributes.tag, `img`);
      assert.deepStrictEqual(img.attributes.attrs, {
        src: `photo.png`,
        alt: `A photo`,
        style: `zoom: 80%;`,
      });
    });

    it(`should parse an HTML img tag without style`, async () => {
      const tree = await parser.parse(`<img src="pic.jpg" alt="test" />`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [img] = tree.children[0].children;
      assert.deepStrictEqual(img.attributes.attrs, { src: `pic.jpg`, alt: `test` });
    });

    it(`should parse an HTML img tag without alt`, async () => {
      const tree = await parser.parse(`<img src="pic.jpg" style="display: block;" />`);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [img] = tree.children[0].children;
      assert.deepStrictEqual(img.attributes.attrs, { src: `pic.jpg`, style: `display: block;` });
    });

    it(`should parse a non-self-closing HTML img tag`, async () => {
      const tree = await parser.parse(`<img src="pic.jpg" alt="test">`);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [img] = tree.children[0].children;
      assert.deepStrictEqual(img.attributes.attrs, { src: `pic.jpg`, alt: `test` });
    });

    it(`should keep an HTML img tag as written`, async () => {
      const html = `<img src="pic.jpg" alt="test" />`;
      const tree = await parser.parse(html);
      assert.strictEqual(tree.children[0].toMarkdown(), html);
    });

    it(`should parse an HTML img tag with a class`, async () => {
      const tree = await parser.parse(`<img src="pic.jpg" alt="test" class="wide framed" />`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const [img] = tree.children[0].children;
      assert.deepStrictEqual(img.attributes.attrs, {
        src: `pic.jpg`,
        alt: `test`,
        class: `wide framed`,
      });
    });

    it(`should parse an HTML img tag with both class and style`, async () => {
      const tree = await parser.parse(`<img src="pic.jpg" class="wide" style="zoom: 80%;" />`);
      const [img] = tree.children[0].children;
      assert.deepStrictEqual(img.attributes.attrs, {
        src: `pic.jpg`,
        class: `wide`,
        style: `zoom: 80%;`,
      });
    });

    it(`should parse several images on one line as one paragraph`, async () => {
      const md = `![a](a.png) <img src="b.png"> ![c](c.png)`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      const images = tree.children[0].children.filter((child) => child.type !== `text`);
      assert.deepStrictEqual(
        images.map((child) => child.attributes.src ?? child.attributes.attrs?.src),
        [`a.png`, `b.png`, `c.png`],
      );
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should serialize an image with a class as an HTML img tag`, async () => {
      const html = `<img src="pic.jpg" alt="test" class="wide framed" />`;
      const tree = await parser.parse(html);
      assert.strictEqual(tree.children[0].toMarkdown(), html);
    });

    it(`should serialize an image with class and style as an HTML img tag`, async () => {
      const html = `<img src="pic.jpg" alt="test" class="wide" style="zoom: 80%;" />`;
      const tree = await parser.parse(html);
      assert.strictEqual(tree.children[0].toMarkdown(), html);
    });

    it(`should make an indented line of img tags under a nested list item part of that item`, async () => {
      const images = Array.from(
        { length: 9 },
        (_, n) => `<img style="border: 1px solid grey" src="./tiles/${n}.jpg">`,
      ).join(` `);
      const md = `- suited tiles 1 through 9\n  1. bamboo, where 1 is a bird:\n  ${images}\n  1. characters:`;
      const tree = await parser.parse(md);
      assert.deepStrictEqual(
        tree.children.map((node) => [node.type, node.attributes.indent]),
        [
          [`list-item`, 0],
          [`list-item`, 1],
          [`list-item`, 1],
        ],
      );
      assert.strictEqual(tree.children[1].content, `bamboo, where 1 is a bird:\n${images}`);
      const imgs = tree.children[1].children.filter((child) => child.attributes.tag === `img`);
      assert.strictEqual(imgs.length, 9);
      imgs.forEach((img, n) => {
        assert.deepStrictEqual(img.attributes.attrs, {
          style: `border: 1px solid grey`,
          src: `./tiles/${n}.jpg`,
        });
      });
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep an unindented line under a list item a paragraph of its own`, async () => {
      const tree = await parser.parse(`- item\ntext`);
      assert.deepStrictEqual(
        tree.children.map((node) => node.type),
        [`list-item`, `paragraph`],
      );
    });
  });

  describe(`html blocks`, () => {
    it(`should parse a self-closed HTML block`, async () => {
      const tree = await parser.parse(`<summary>Some text</summary>`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `summary`);
      assert.strictEqual(tree.children[0].children.length, 1);
      assert.strictEqual(tree.children[0].children[0].type, `paragraph`);
      assert.strictEqual(tree.children[0].children[0].content, `Some text`);
      assert.strictEqual(tree.children[0].children[0].attributes.bareText, true);
    });

    it(`should parse a multi-line HTML block`, async () => {
      const tree = await parser.parse(`<details>\n\n## Heading\n\nSome text\n\n</details>`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `details`);
      assert.strictEqual(tree.children[0].attributes.openingTag, `<details>`);
      assert.strictEqual(tree.children[0].attributes.closingTag, `</details>`);
      assert.ok(tree.children[0].children.length >= 2);
    });

    it(`should parse nested HTML blocks (details with summary)`, async () => {
      const markdown = `<details>\n\n<summary>Title</summary>\n\n## Heading\n\nText\n\n</details>`;
      const tree = await parser.parse(markdown);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `details`);
    });

    it(`should recursively parse markdown inside HTML blocks`, async () => {
      const tree = await parser.parse(`<div>\n\n# Title\n\nParagraph\n\n</div>`);
      assert.strictEqual(tree.children[0].type, `html-block`);
      const children = tree.children[0].children;
      assert.strictEqual(children[0].type, `heading1`);
      assert.strictEqual(children[0].content, `Title`);
      assert.strictEqual(children[1].type, `paragraph`);
      assert.strictEqual(children[1].content, `Paragraph`);
    });

    it(`should keep the content of an HTML element with no empty line above it as the element's own HTML`, async () => {
      const content = `<img src="a.png" style="border: 1px solid grey">\n<img src="b.png"><br>\n<img src="c.png"><br>\n`;
      const md = `<div>${content}</div>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 1);
      const block = tree.children[0];
      assert.strictEqual(block.type, `html-block`);
      assert.strictEqual(block.attributes.tagName, `div`);
      assert.strictEqual(block.children.length, 1);
      assert.strictEqual(block.children[0].type, `paragraph`);
      assert.strictEqual(block.children[0].attributes.bareText, true);
      assert.strictEqual(block.children[0].content, content);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep the lines of an HTML element written under its opening tag as the element's own HTML`, async () => {
      const md = `<div>\n<img src="a.png">\n<img src="b.png">\n</div>`;
      const tree = await parser.parse(md);
      const block = tree.children[0];
      assert.strictEqual(block.children.length, 1);
      assert.strictEqual(block.children[0].attributes.bareText, true);
      assert.strictEqual(block.children[0].content, `\n<img src="a.png">\n<img src="b.png">\n`);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep the content of an HTML element with only empty lines after it as the element's own HTML`, async () => {
      const md = `<div><img src="a.png">\n\n</div>`;
      const tree = await parser.parse(md);
      const block = tree.children[0];
      assert.strictEqual(block.children.length, 1);
      assert.strictEqual(block.children[0].attributes.bareText, true);
      assert.strictEqual(block.children[0].content, `<img src="a.png">\n\n`);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep the HTML before an empty line in an HTML element as its own HTML, and parse the text after it as markdown`, async () => {
      const md = `<div><img src="a.png">\n<img src="b.png">\n\n# Title\n\nParagraph\n\n</div>`;
      const tree = await parser.parse(md);
      const block = tree.children[0];
      assert.strictEqual(block.type, `html-block`);
      assert.strictEqual(block.attributes.html, `<img src="a.png">\n<img src="b.png">`);
      assert.deepStrictEqual(
        block.children.map((child) => [child.type, child.content]),
        [
          [`heading1`, `Title`],
          [`paragraph`, `Paragraph`],
        ],
      );
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should parse a custom element with a hyphenated tag name`, async () => {
      const tree = await parser.parse(`<my-component>\n\nHello\n\n</my-component>`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `my-component`);
      assert.strictEqual(tree.children[0].attributes.openingTag, `<my-component>`);
      assert.strictEqual(tree.children[0].attributes.closingTag, `</my-component>`);
      assert.strictEqual(tree.children[0].children.length, 1);
      assert.strictEqual(tree.children[0].children[0].type, `paragraph`);
      assert.strictEqual(tree.children[0].children[0].content, `Hello`);
    });

    it(`should parse a custom element with multiple hyphens`, async () => {
      const tree = await parser.parse(`<my-cool-widget>\n\nContent\n\n</my-cool-widget>`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `my-cool-widget`);
    });

    it(`should parse a self-closed custom element`, async () => {
      const tree = await parser.parse(`<app-header>Title text</app-header>`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `app-header`);
      assert.strictEqual(tree.children[0].children[0].content, `Title text`);
      assert.strictEqual(tree.children[0].children[0].attributes.bareText, true);
    });

    it(`should parse custom elements with attributes`, async () => {
      const tree = await parser.parse(`<my-element class="test">\n\nBody\n\n</my-element>`);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `my-element`);
      assert.strictEqual(tree.children[0].attributes.openingTag, `<my-element class="test">`);
    });

    it(`should treat an unknown tag as an HTML block when it has proper tag syntax`, async () => {
      const tree = await parser.parse(`<notarealtag>\n\nText\n\n</notarealtag>`);
      // "notarealtag" is not in HTML_BLOCK_TAGS and has no hyphen, but
      // the token stream forms a proper LT TEXT GT pattern so it is
      // promoted to an html-block.
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `notarealtag`);
    });

    it(`should round-trip a custom element block`, async () => {
      const md = `<my-component>\n\nSome content\n\n</my-component>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });
  });

  describe(`void HTML elements`, () => {
    it(`should parse a <link> tag without consuming following content`, async () => {
      const md = `<link rel="stylesheet" href="style.css">\n\n# Heading`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `link`);
      assert.strictEqual(
        tree.children[0].attributes.openingTag,
        `<link rel="stylesheet" href="style.css">`,
      );
      assert.strictEqual(tree.children[0].attributes.closingTag, ``);
      assert.strictEqual(tree.children[0].children.length, 0);
      assert.strictEqual(tree.children[1].type, `heading1`);
    });

    it(`should round-trip a void element`, async () => {
      const md = `<link rel="stylesheet" href="style.css">`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should parse consecutive void elements without merging`, async () => {
      const md = `<link rel="stylesheet" href="a.css">\n<link rel="stylesheet" href="b.css">`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(
        tree.children[0].attributes.openingTag,
        `<link rel="stylesheet" href="a.css">`,
      );
      assert.strictEqual(
        tree.children[1].attributes.openingTag,
        `<link rel="stylesheet" href="b.css">`,
      );
    });
  });

  describe(`raw content HTML tags`, () => {
    it(`should parse a <script> tag with src attribute and preserve it`, async () => {
      const md = `<script type="module" src="./app.js" async></script>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `script`);
      assert.strictEqual(
        tree.children[0].attributes.openingTag,
        `<script type="module" src="./app.js" async>`,
      );
      assert.strictEqual(tree.children[0].attributes.closingTag, `</script>`);
      assert.strictEqual(tree.children[0].attributes.rawContent, ``);
      assert.strictEqual(tree.children[0].children.length, 0);
    });

    it(`should round-trip a <script> tag with attributes`, async () => {
      const md = `<script type="module" src="./app.js" async></script>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should make no node for a <script> without a src`, async () => {
      const md = `Before\n\n<script>\n  const x = 1;\n  console.log(x);\n</script>\n\nAfter`;
      const tree = await parser.parse(md);
      assert.deepStrictEqual(
        tree.children.map((node) => node.type),
        [`paragraph`, `paragraph`],
      );
      assert.strictEqual(tree.toMarkdown(), `Before\n\nAfter\n`);
    });

    it(`should make no node for a <script> with an empty src`, async () => {
      const tree = await parser.parse(`<script src="">\nalert(1)\n</script>`);
      assert.strictEqual(tree.children.length, 0);
    });

    it(`should keep the body of a <script> with a src`, async () => {
      const md = `<script src="app.js">\n  const x = 1;\n</script>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children[0].attributes.rawContent, `  const x = 1;`);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should parse a <style> block and preserve CSS verbatim`, async () => {
      const md = `<style>\n  body { color: red; }\n  h1 > span { font-size: 2em; }\n</style>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `style`);
      assert.strictEqual(
        tree.children[0].attributes.rawContent,
        `  body { color: red; }\n  h1 > span { font-size: 2em; }`,
      );
    });

    it(`should not re-parse CSS selectors as markdown headings`, async () => {
      const md = `<style>\n  #heading { color: red; }\n  > .child { margin: 0; }\n</style>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(
        tree.children[0].attributes.rawContent,
        `  #heading { color: red; }\n  > .child { margin: 0; }`,
      );
    });

    it(`should parse a <script> followed by other content`, async () => {
      const md = `<script src="app.js"></script>\n\n# Heading\n\nParagraph`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[1].type, `heading1`);
      assert.strictEqual(tree.children[2].type, `paragraph`);
    });
  });

  describe(`bare-text attribute preservation`, () => {
    it(`should round-trip a <summary> with attributes`, async () => {
      const md = `<summary class="title">Some text</summary>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });
  });

  describe(`inline-only HTML tags`, () => {
    for (const tag of [`strong`, `em`, `del`, `s`, `sub`, `sup`, `b`, `i`]) {
      it(`should not treat <${tag}> as a block-level HTML element`, async () => {
        const md = `<${tag}>text</${tag}>`;
        const tree = await parser.parse(md);
        assert.strictEqual(tree.children[0].type, `paragraph`);
      });
    }
  });

  describe(`unknown HTML tag fallback`, () => {
    it(`should parse an unknown tag with attributes as html-block`, async () => {
      const md = `<noscript class="no-js">\n\nFallback\n\n</noscript>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `noscript`);
      assert.strictEqual(tree.children[0].attributes.openingTag, `<noscript class="no-js">`);
    });

    it(`should round-trip an unknown tag block`, async () => {
      const md = `<noscript>\n\nContent here\n\n</noscript>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });
  });

  describe(`HTML comments`, () => {
    it(`should parse a single-line HTML comment as html-block`, async () => {
      const md = `<!-- a comment -->`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `!--`);
      assert.strictEqual(tree.children[0].attributes.openingTag, `<!-- a comment -->`);
      assert.strictEqual(tree.children[0].attributes.closingTag, ``);
    });

    it(`should round-trip a single-line HTML comment`, async () => {
      const md = `<!-- a comment -->`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should parse a multi-line HTML comment`, async () => {
      const md = `<!--\nline one\nline two\n-->`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 1);
      assert.strictEqual(tree.children[0].type, `html-block`);
      assert.strictEqual(tree.children[0].attributes.tagName, `!--`);
      assert.strictEqual(tree.children[0].attributes.openingTag, `<!--\nline one\nline two\n-->`);
    });

    it(`should round-trip a multi-line HTML comment`, async () => {
      const md = `<!--\nline one\nline two\n-->`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should parse a comment between paragraphs`, async () => {
      const md = `Before\n\n<!-- comment -->\n\nAfter`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `paragraph`);
      assert.strictEqual(tree.children[1].type, `html-block`);
      assert.strictEqual(tree.children[1].attributes.tagName, `!--`);
      assert.strictEqual(tree.children[2].type, `paragraph`);
    });

    it(`should parse adjacent comments as separate blocks`, async () => {
      const md = `<!-- first -->\n<!-- second -->`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].attributes.openingTag, `<!-- first -->`);
      assert.strictEqual(tree.children[1].attributes.openingTag, `<!-- second -->`);
    });
  });

  describe(`complex documents`, () => {
    it(`should parse a document with mixed elements`, async () => {
      const markdown = `# Title

This is a paragraph.

## Subtitle

> A quote

- List item 1
- List item 2

\`\`\`js
code
\`\`\``;
      const tree = await parser.parse(markdown);
      assert.ok(tree.children.length >= 6);
    });

    it(`should handle consecutive headings without blanks`, async () => {
      const tree = await parser.parse(`# One\n## Two\n### Three`);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `heading1`);
      assert.strictEqual(tree.children[1].type, `heading2`);
      assert.strictEqual(tree.children[2].type, `heading3`);
    });

    it(`should handle heading then paragraph`, async () => {
      const tree = await parser.parse(`# Title\n\nSome body text here.`);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].type, `heading1`);
      assert.strictEqual(tree.children[1].type, `paragraph`);
    });

    it(`should handle code block then paragraph`, async () => {
      const tree = await parser.parse(`\`\`\`\ncode\n\`\`\`\n\ntext after`);
      assert.strictEqual(tree.children.length, 2);
      assert.strictEqual(tree.children[0].type, `code-block`);
      assert.strictEqual(tree.children[1].type, `paragraph`);
    });

    it(`should handle list items then paragraph`, async () => {
      const tree = await parser.parse(`- a\n- b\n\nA paragraph`);
      assert.strictEqual(tree.children.length, 3);
      assert.strictEqual(tree.children[0].type, `list-item`);
      assert.strictEqual(tree.children[1].type, `list-item`);
      assert.strictEqual(tree.children[2].type, `paragraph`);
    });

    it(`should preserve inline markdown in paragraph content`, async () => {
      const tree = await parser.parse(`This has **bold** and *italic* text`);
      assert.strictEqual(tree.children[0].content, `This has **bold** and *italic* text`);
    });

    it(`should handle the details fixture document`, async () => {
      const markdown = [
        `# This is a title`,
        ``,
        `with some text and then a div. Content in the div should be parsed as  "this is just more markdown":`,
        ``,
        `<details>`,
        ``,
        `<summary>This is a paragraph</summary>`,
        ``,
        `## and this an h2`,
        ``,
        `better`,
        ``,
        `</details>`,
        ``,
        `And then this is the main doc again.`,
        ``,
        `## with another heading`,
        ``,
        `wow`,
      ].join(`\n`);

      const tree = await parser.parse(markdown);
      // Should have: heading, paragraph, details block, paragraph, heading, paragraph
      assert.ok(tree.children.length >= 5);
      assert.strictEqual(tree.children[0].type, `heading1`);
      assert.strictEqual(tree.children[0].content, `This is a title`);
    });
  });

  describe(`round-trip (toMarkdown)`, () => {
    it(`should round-trip a heading`, async () => {
      const md = `## Hello World`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a paragraph`, async () => {
      const md = `Just some text`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a blockquote`, async () => {
      const md = `> Quoted text`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a quote inside a quote`, async () => {
      const md = `> > text`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a quote holding text and a nested quote`, async () => {
      const md = `> outer\n>\n> > inner`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a quote holding arbitrary markdown`, async () => {
      const md = [
        `> # Title`,
        `>`,
        `> - one`,
        `> - two`,
        `>`,
        `> \`\`\`js`,
        `> code`,
        `> \`\`\``,
        `>`,
        `> **bold** text`,
      ].join(`\n`);
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a code block`, async () => {
      const md = `\`\`\`js\nconst x = 1;\n\`\`\``;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a four-backtick code block with nested three-backtick fence`, async () => {
      const md = `\`\`\`\`\n\`\`\`\nnested\n\`\`\`\n\`\`\`\``;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip an unordered list item`, async () => {
      const md = `- Item one`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip an ordered list item`, async () => {
      const md = `1. First item`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a horizontal rule`, async () => {
      const md = `---`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should round-trip a self-closed HTML block`, async () => {
      const md = `<summary>Some text</summary>`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep a line written directly under a list item directly under it`, async () => {
      const md = `- suited tiles\n  1. bamboo:\n  <img src="a.jpg"> <img src="b.jpg">`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep a paragraph written directly under a heading directly under it`, async () => {
      const md = `# Title\ntext under the title`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep the blank line between a list item and the paragraph after it`, async () => {
      const md = `- item\n\ntext after the list`;
      const tree = await parser.parse(md);
      assert.strictEqual(tree.toMarkdown(), `${md}\n`);
    });

    it(`should keep a block written directly under another directly under it when its type changes`, async () => {
      const tree = await parser.parse(`# Title\ntext`);
      tree.changeNodeType(tree.children[1], `heading2`);
      assert.strictEqual(tree.toMarkdown(), `# Title\n## text\n`);
    });
  });

  describe(`document style`, () => {
    /**
     * The style blocks among the given blocks and their descendants, in
     * document order.
     * @param {SyntaxNode[]} nodes
     * @returns {SyntaxNode[]}
     */
    function styleBlocks(nodes) {
      return nodes.flatMap((node) => [
        ...(node.type === `html-block` && node.attributes.tagName === `style` ? [node] : []),
        ...styleBlocks(node.children),
      ]);
    }

    it(`should give a parsed document one style element, apart from its blocks`, async () => {
      for (const md of [
        ``,
        `Some text.`,
        `# Title\n\nText`,
        `<style>\na { b: c; }\n</style>`,
        `# Title\n\n<div>\n\n<style>\na { b: c; }\n</style>\n\n</div>`,
      ]) {
        const tree = await parser.parseDocument(md);
        assert.strictEqual(tree.style.attributes.tagName, `style`, md);
        assert.strictEqual(styleBlocks(tree.children).length, 0, md);
      }
    });

    it(`should merge the contents of several style blocks in source order`, async () => {
      const md = `# Title\n\n<style>\na { b: 1; }\n</style>\n\nText\n\n<style>\nc { d: 2; }\n</style>`;
      const tree = await parser.parseDocument(md);
      assert.strictEqual(tree.style.attributes.rawContent, `a { b: 1; }\nc { d: 2; }`);
    });

    it(`should put the CSS of style blocks above and below the title around the document's CSS`, async () => {
      const tree = await parser.parseDocument(`# Title\n\n<style>\nb { c: 2; }\n</style>\n\nText`);
      const above = (await parser.parse(`<style>\na { c: 1; }\n</style>`)).children[0];
      const below = (await parser.parse(`<style>\nd { c: 3; }\n</style>`)).children[0];
      tree.children.unshift(above);
      tree.children.push(below);
      assert.strictEqual(collectStyles(tree), true);
      assert.strictEqual(tree.style.attributes.rawContent, `a { c: 1; }\nb { c: 2; }\nd { c: 3; }`);
      assert.strictEqual(styleBlocks(tree.children).length, 0);
    });

    it(`should write the style element right after the first # heading`, async () => {
      const md = `Intro\n\n# Title\n\nText\n\n# Second\n\n<style>\na { b: c; }\n</style>`;
      const tree = await parser.parseDocument(md);
      assert.strictEqual(
        tree.toMarkdown(),
        `Intro\n\n# Title\n\n<style>\na { b: c; }\n</style>\n\nText\n\n# Second\n`,
      );
    });

    it(`should write the style element at the top when there is no # heading`, async () => {
      const md = `## Not a title\n\nText\n\n<style>\na { b: c; }\n</style>`;
      const tree = await parser.parseDocument(md);
      assert.strictEqual(
        tree.toMarkdown(),
        `<style>\na { b: c; }\n</style>\n\n## Not a title\n\nText\n`,
      );
    });

    it(`should leave an empty style element out of the markdown`, async () => {
      for (const md of [`# Title\n\nText`, `# Title\ntext under the title`, `Text`]) {
        const tree = await parser.parseDocument(md);
        assert.strictEqual(tree.style.attributes.rawContent, ``, md);
        assert.strictEqual(tree.toMarkdown(), `${md}\n`);
      }
    });

    it(`should pull a style block out of an HTML block and out of a blockquote`, async () => {
      const md = `# Title\n\n<div>\n\n<style>\na { b: 1; }\n</style>\n\n</div>\n\n> <style>\n> c { d: 2; }\n> </style>`;
      const tree = await parser.parseDocument(md);
      assert.strictEqual(tree.style.attributes.rawContent, `a { b: 1; }\nc { d: 2; }`);
      assert.deepStrictEqual(
        tree.children.map((node) => node.attributes.tagName ?? node.type),
        [`heading1`, `div`],
      );
      assert.strictEqual(styleBlocks(tree.children).length, 0);
    });

    it(`should pull a style element out of an HTML block's own HTML`, async () => {
      const md = `# Title\n\n<div>\n<style>\na { b: 1; }\n</style>\n<p>x</p>\n</div>\n\n<section><style>c { d: 2; }</style></section>`;
      const tree = await parser.parseDocument(md);
      assert.strictEqual(tree.style.attributes.rawContent, `a { b: 1; }\nc { d: 2; }`);
      const markdown = tree.toMarkdown();
      assert.strictEqual(markdown.split(`<style>`).length, 2, markdown);
      assert.ok(markdown.includes(`<p>x</p>`), markdown);
    });

    it(`should collapse several style blocks into one on a round trip`, async () => {
      const md = `# Title\n\nOne\n\n<style>\na { b: 1; }\n</style>\n\nTwo\n\n<style>\nc { d: 2; }\n</style>`;
      const tree = await parser.parseDocument(md);
      const markdown = tree.toMarkdown();
      assert.strictEqual(
        markdown,
        `# Title\n\n<style>\na { b: 1; }\nc { d: 2; }\n</style>\n\nOne\n\nTwo\n`,
      );
      assert.strictEqual((await parser.parseDocument(markdown)).toMarkdown(), markdown);
    });

    it(`should keep the style blocks of a fragment parse as blocks`, async () => {
      const md = `Text\n\n<style>\na { b: c; }\n</style>`;
      const fragment = await parser.parse(md);
      const whole = await parser.parseDocument(md);
      assert.strictEqual(styleBlocks(fragment.children).length, 1);
      assert.strictEqual(styleBlocks(whole.children).length, 0);
      assert.strictEqual(whole.style.attributes.rawContent, `a { b: c; }`);
    });
  });
});
