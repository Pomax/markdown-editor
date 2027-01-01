/**
 * @fileoverview Unit tests for the SyntaxTree class.
 */

import assert from 'node:assert';
import { beforeEach, describe, it } from 'node:test';
import { SyntaxNode } from '../../../src/parser/syntax-node.js';
import { SyntaxTree } from '../../../src/parser/syntax-tree.js';
import { parser } from '../../../src/parser/dfa-parser.js';

/**
 * Serializers that write what they were given, in place of the syntax
 * highlighter, KaTeX and mermaid.
 * @returns {HTMLSerializers}
 */
function serializers() {
  return {
    code: (source, language) => `[code ${language}:${source}]`,
    math: (latex) => `<span>[math ${latex}]</span>`,
    chart: (source) => `<svg>[chart ${source}]</svg>`,
    toc: () => `<nav>[toc]</nav>`,
  };
}

/**
 * The HTML of a tree holding the given blocks.
 * @param {SyntaxNode[]} blocks
 * @returns {string}
 */
function htmlOf(blocks) {
  const tree = new SyntaxTree();
  for (const block of blocks) tree.appendChild(block);
  return tree.toHTML(serializers());
}

/**
 * A list item node.
 * @param {string} content
 * @param {NodeAttributes} attributes
 * @returns {SyntaxNode}
 */
function listItem(content, attributes) {
  const item = new SyntaxNode(`list-item`, content);
  item.attributes = attributes;
  return item;
}

describe(`headings`, () => {
  it(`should give every heading, at any depth, with its level and the id toHTML gives it`, async () => {
    const tree = await parser.parse(`# One\n\n> ## Two\n\n## One\n{:.no_toc}\n\ntext`);
    assert.deepStrictEqual(
      tree.headings().map(({ node, level, id }) => [node.content, level, id]),
      [
        [`One`, 1, `one`],
        [`Two`, 2, `two`],
        [`One`, 2, `one-2`],
      ],
    );
    const ids = [...tree.toHTML(serializers()).matchAll(/<h\d id="([^"]+)">/g)].map((m) => m[1]);
    assert.deepStrictEqual(ids, [`one`, `two`, `one-2`]);
  });
});

describe(`tocHTML`, () => {
  it(`should nest the headings under a heading in a list inside its item`, async () => {
    const tree = await parser.parse(`# One\n\n## Two\n\n### Three\n\n## Four\n\n# Five`);
    assert.strictEqual(
      tree.tocHTML(6, true),
      `<ol><li><a href="#one">One</a><ol><li><a href="#two">Two</a><ol><li><a href="#three">Three</a></li></ol></li><li><a href="#four">Four</a></li></ol></li><li><a href="#five">Five</a></li></ol>`,
    );
  });

  it(`should leave out the document's title, its first level 1 heading, unless asked for it`, async () => {
    const tree = await parser.parse(`## Zero\n\n# One\n\n## Two\n\n# Five`);
    assert.strictEqual(
      tree.tocHTML(6, false),
      `<ol><li><a href="#zero">Zero</a></li><li><a href="#two">Two</a></li></ol><ol><li><a href="#five">Five</a></li></ol>`,
    );
    assert.strictEqual(
      tree.tocHTML(6, true),
      `<ol><li><a href="#zero">Zero</a></li></ol><ol><li><a href="#one">One</a><ol><li><a href="#two">Two</a></li></ol></li><li><a href="#five">Five</a></li></ol>`,
    );
  });

  it(`should list no heading deeper than the depth`, async () => {
    const tree = await parser.parse(`# One\n\n## Two\n\n### Three\n\n#### Four`);
    assert.strictEqual(tree.tocHTML(1, true), `<ol><li><a href="#one">One</a></li></ol>`);
    assert.strictEqual(tree.tocHTML(1, false), ``);
    assert.strictEqual(
      tree.tocHTML(2, true),
      `<ol><li><a href="#one">One</a><ol><li><a href="#two">Two</a></li></ol></li></ol>`,
    );
  });

  it(`should link each heading by the id toHTML gives it`, async () => {
    const tree = await parser.parse(`[TOC]\n\n## Same\n\n> ## Same\n\n## Same`);
    const ids = [...tree.toHTML(serializers()).matchAll(/<h2 id="([^"]+)">/g)].map((m) => m[1]);
    assert.deepStrictEqual(ids, [`same`, `same-2`, `same-3`]);
    assert.strictEqual(
      tree.tocHTML(3, false),
      `<ol>${ids.map((id) => `<li><a href="#${id}">Same</a></li>`).join(``)}</ol>`,
    );
  });

  it(`should leave out a heading with a {:.no_toc} line under it, and keep the ids of the others`, async () => {
    const tree = await parser.parse(`## Same\n{:.no_toc}\n\n## Same`);
    assert.strictEqual(tree.tocHTML(3, false), `<ol><li><a href="#same-2">Same</a></li></ol>`);
  });

  it(`should write a heading's formatting, and only the text of a link in it`, async () => {
    const tree = await parser.parse(`## A **bold** [link](http://example.com) & more`);
    assert.strictEqual(
      tree.tocHTML(3, false),
      `<ol><li><a href="#a-bold-link-more">A <strong>bold</strong> link &amp; more</a></li></ol>`,
    );
  });

  it(`should start a list of its own for a heading shallower than the first`, async () => {
    const tree = await parser.parse(`### Deep\n\n## Shallow`);
    assert.strictEqual(
      tree.tocHTML(3, false),
      `<ol><li><a href="#deep">Deep</a></li></ol><ol><li><a href="#shallow">Shallow</a></li></ol>`,
    );
  });

  it(`should be empty for a document with no heading to list`, async () => {
    assert.strictEqual((await parser.parse(`[TOC]\n\ntext`)).tocHTML(3, false), ``);
    assert.strictEqual((await parser.parse(`[TOC]\n\ntext`)).tocHTML(3, false, `Contents`), ``);
  });

  it(`should start with a level 2 heading that has the text given, and lists no such heading`, async () => {
    const tree = await parser.parse(`## One`);
    assert.strictEqual(
      tree.tocHTML(3, false, `A <b> & C`),
      `<h2>A &lt;b&gt; &amp; C</h2><ol><li><a href="#one">One</a></li></ol>`,
    );
    assert.strictEqual(tree.tocHTML(3, false, ``), `<ol><li><a href="#one">One</a></li></ol>`);
    assert.deepStrictEqual(
      tree.headings().map(({ node }) => node.content),
      [`One`],
    );
  });
});

describe(`changeNodeType`, () => {
  it(`should keep a heading's {:.no_toc} line when its level changes, and drop it otherwise`, async () => {
    const tree = await parser.parse(`## A\n{:.no_toc}`);
    tree.changeNodeType(tree.children[0], `heading3`);
    assert.strictEqual(tree.toMarkdown(), `### A\n{:.no_toc}\n`);
    tree.changeNodeType(tree.children[0], `paragraph`);
    assert.strictEqual(tree.toMarkdown(), `A\n`);
  });
});

describe(`toHTML`, () => {
  it(`should write a heading as a link to itself`, () => {
    assert.strictEqual(
      htmlOf([new SyntaxNode(`heading2`, `This is a level 2 heading`)]),
      `<h2 id="this-is-a-level-2-heading"><a href="#this-is-a-level-2-heading">This is a level 2 heading</a></h2>`,
    );
  });

  it(`should write only the text of a link in a heading`, () => {
    assert.strictEqual(
      htmlOf([new SyntaxNode(`heading2`, `This is a [level 2](http://example.com) heading`)]),
      `<h2 id="this-is-a-level-2-heading"><a href="#this-is-a-level-2-heading">This is a level 2 heading</a></h2>`,
    );
  });

  it(`should give headings with the same text different ids`, () => {
    assert.strictEqual(
      htmlOf([new SyntaxNode(`heading1`, `Same`), new SyntaxNode(`heading2`, `Same`)]),
      `<h1 id="same"><a href="#same">Same</a></h1>\n<h2 id="same-2"><a href="#same-2">Same</a></h2>`,
    );
  });

  it(`should write inline formatting as plain elements`, () => {
    const content = `A **bold** *italic* ~~struck~~ \`code\` [link](http://example.com) ![alt](image.png) <sub>low</sub>`;
    assert.strictEqual(
      htmlOf([new SyntaxNode(`paragraph`, content)]),
      `<p>A <strong>bold</strong> <em>italic</em> <del>struck</del> <code>code</code> <a href="http://example.com">link</a> <img src="image.png" alt="alt"> <sub>low</sub></p>`,
    );
  });

  it(`should escape text`, () => {
    assert.strictEqual(
      htmlOf([new SyntaxNode(`paragraph`, `1 < 2 & 3 > 2`)]),
      `<p>1 &lt; 2 &amp; 3 &gt; 2</p>`,
    );
  });

  it(`should nest lists`, () => {
    assert.strictEqual(
      htmlOf([
        listItem(`one`, { indent: 0 }),
        listItem(`two`, { indent: 1, ordered: true }),
        listItem(`three`, { indent: 0 }),
      ]),
      `<ul><li>one<ol><li>two</li></ol></li><li>three</li></ul>`,
    );
  });

  it(`should write checklist items with a checkbox`, () => {
    assert.strictEqual(
      htmlOf([
        listItem(`done`, { indent: 0, checked: true }),
        listItem(`open`, { indent: 0, checked: false }),
      ]),
      `<ul><li><input type="checkbox" disabled checked>done</li><li><input type="checkbox" disabled>open</li></ul>`,
    );
  });

  it(`should write a quote with its blocks inside it`, () => {
    const quote = new SyntaxNode(`blockquote`, ``);
    quote.appendChild(new SyntaxNode(`paragraph`, `quoted`));
    assert.strictEqual(htmlOf([quote]), `<blockquote><p>quoted</p></blockquote>`);
  });

  it(`should write a horizontal rule`, () => {
    assert.strictEqual(htmlOf([new SyntaxNode(`horizontal-rule`, `---`)]), `<hr>`);
  });

  it(`should write a table with a head and a body`, () => {
    const table = new SyntaxNode(`table`, `| a | b |\n| --- | --- |\n| 1 | **2** |`);
    assert.strictEqual(
      htmlOf([table]),
      `<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td><strong>2</strong></td></tr></tbody></table>`,
    );
  });

  it(`should write a code block as what the code serializer makes of it`, () => {
    const code = new SyntaxNode(`code-block`, `let a = 1;`);
    code.attributes = { language: `js` };
    assert.strictEqual(htmlOf([code]), `<pre><code>[code js:let a = 1;]</code></pre>`);
  });

  it(`should write a math block as what the math serializer makes of it`, () => {
    assert.strictEqual(htmlOf([new SyntaxNode(`math-block`, `x^2`)]), `<span>[math x^2]</span>`);
  });

  it(`should write a table of contents block as what the toc serializer writes`, () => {
    assert.strictEqual(
      htmlOf([new SyntaxNode(`toc`, `[TOC]`), new SyntaxNode(`paragraph`, `text`)]),
      `<nav>[toc]</nav>\n<p>text</p>`,
    );
  });

  it(`should write a mermaid code block as what the chart serializer makes of it`, () => {
    const chart = new SyntaxNode(`code-block`, `graph TD`);
    chart.attributes = { language: `mermaid` };
    assert.strictEqual(htmlOf([chart]), `<svg>[chart graph TD]</svg>`);
  });

  it(`should write an HTML block as the element it was written as`, async () => {
    const tree = await parser.parseDocument(`<div class="note">\n\nText\n\n</div>`);
    assert.strictEqual(tree.toHTML(serializers()), `<div class="note"><p>Text</p></div>`);
  });

  it(`should write an HTML element holding its own content`, async () => {
    const tree = await parser.parseDocument(`<center>some **bold** text</center>`);
    assert.strictEqual(
      tree.toHTML(serializers()),
      `<center>some <strong>bold</strong> text</center>`,
    );
  });

  it(`should write details and its summary as those elements`, async () => {
    const tree = await parser.parseDocument(
      `<details>\n\n<summary>Sum</summary>\n\nBody\n\n</details>`,
    );
    assert.strictEqual(
      tree.toHTML(serializers()),
      `<details><summary>Sum</summary>\n<p>Body</p></details>`,
    );
  });

  it(`should give video and audio controls`, async () => {
    const tree = await parser.parseDocument(
      `<video src="a.mp4"></video>\n\nAn inline <audio src="a.wav"></audio> element.`,
    );
    assert.strictEqual(
      tree.toHTML(serializers()),
      `<video src="a.mp4" controls></video>\n<p>An inline <audio src="a.wav" controls></audio> element.</p>`,
    );
  });

  it(`should leave out scripts, comments and the document's style element`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\n<style>\nh1 { color: red; }\n</style>\n\n<script>\nalert(1)\n</script>\n\n<!-- note -->\n\nText`,
    );
    assert.strictEqual(
      tree.toHTML(serializers()),
      `<h1 id="title"><a href="#title">Title</a></h1>\n<p>Text</p>`,
    );
  });

  it(`should write no editor markup`, async () => {
    const tree = await parser.parseDocument(
      `# Title\n\nA **bold** [link](http://example.com).\n\n- [x] item\n\n> quote\n\n\`\`\`js\nlet a;\n\`\`\`\n\n| a |\n| --- |\n| 1 |`,
    );
    const html = tree.toHTML(serializers());
    assert.doesNotMatch(html, /data-|class=|contenteditable|node-\d/);
  });
});

describe(`SyntaxNode`, () => {
  describe(`constructor`, () => {
    it(`should create a node with type and content`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      assert.strictEqual(node.type, `paragraph`);
      assert.strictEqual(node.content, `Hello`);
    });

    it(`should generate a unique id`, () => {
      const node1 = new SyntaxNode(`paragraph`, `First`);
      const node2 = new SyntaxNode(`paragraph`, `Second`);
      assert.notStrictEqual(node1.id, node2.id);
    });

    it(`should build inline children for inline-containing types`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      assert.strictEqual(node.children.length, 1);
      assert.strictEqual(node.children[0].type, `text`);
      assert.strictEqual(node.children[0].content, `Hello`);
    });

    it(`should initialize with empty children for non-inline types`, () => {
      const node = new SyntaxNode(`code-block`, `console.log()`);
      assert.deepStrictEqual(node.children, []);
    });
  });

  describe(`appendChild`, () => {
    it(`should add a child node`, () => {
      const parent = new SyntaxNode(`list`, ``);
      const child = new SyntaxNode(`list-item`, `Item 1`);
      parent.appendChild(child);
      assert.strictEqual(parent.children.length, 1);
      assert.strictEqual(parent.children[0], child);
    });

    it(`should set the parent reference`, () => {
      const parent = new SyntaxNode(`list`, ``);
      const child = new SyntaxNode(`list-item`, `Item 1`);
      parent.appendChild(child);
      assert.strictEqual(child.parent, parent);
    });
  });

  describe(`removeChild`, () => {
    it(`should remove a child node`, () => {
      const parent = new SyntaxNode(`list`, ``);
      const child = new SyntaxNode(`list-item`, `Item 1`);
      parent.appendChild(child);
      const result = parent.removeChild(child);
      assert.strictEqual(result, true);
      assert.strictEqual(parent.children.length, 0);
    });

    it(`should return false if child not found`, () => {
      const parent = new SyntaxNode(`list`, ``);
      const notChild = new SyntaxNode(`list-item`, `Item 1`);
      const result = parent.removeChild(notChild);
      assert.strictEqual(result, false);
    });

    it(`should clear the parent reference`, () => {
      const parent = new SyntaxNode(`list`, ``);
      const child = new SyntaxNode(`list-item`, `Item 1`);
      parent.appendChild(child);
      parent.removeChild(child);
      assert.strictEqual(child.parent, undefined);
    });
  });

  describe(`toMarkdown`, () => {
    it(`should convert heading1 to markdown`, () => {
      const node = new SyntaxNode(`heading1`, `Title`);
      assert.strictEqual(node.toMarkdown(), `# Title`);
    });

    it(`should convert heading2 to markdown`, () => {
      const node = new SyntaxNode(`heading2`, `Subtitle`);
      assert.strictEqual(node.toMarkdown(), `## Subtitle`);
    });

    it(`should convert paragraph to markdown`, () => {
      const node = new SyntaxNode(`paragraph`, `Some text`);
      assert.strictEqual(node.toMarkdown(), `Some text`);
    });

    it(`should convert blockquote to markdown`, () => {
      const node = new SyntaxNode(`blockquote`, ``);
      node.appendChild(new SyntaxNode(`paragraph`, `Quote text`));
      assert.strictEqual(node.toMarkdown(), `> Quote text`);
    });

    it(`should convert code-block to markdown`, () => {
      const node = new SyntaxNode(`code-block`, `const x = 1;`);
      node.attributes = { language: `javascript` };
      const expected = `\`\`\`javascript\nconst x = 1;\n\`\`\``;
      assert.strictEqual(node.toMarkdown(), expected);
    });

    it(`should write a code-block with fences of three when no line of its content ends in backticks`, () => {
      const node = new SyntaxNode(
        `code-block`,
        `\`\`\` nested\n\`\`\`\` not at the end\n\`code\` too`,
      );
      node.attributes = { language: `` };
      assert.strictEqual(node.fenceCount, 3);
      assert.strictEqual(
        node.toMarkdown(),
        `\`\`\`\n\`\`\` nested\n\`\`\`\` not at the end\n\`code\` too\n\`\`\``,
      );
    });

    it(`should give a code-block one backtick more in its fences than the most that a line of its content ends in`, async () => {
      const node = new SyntaxNode(`code-block`, `outer`);
      node.attributes = { language: `` };
      node.content = `outer\n\`\`\`js\ninner\n\`\`\``;
      assert.strictEqual(node.fenceCount, 4);
      assert.strictEqual(node.toMarkdown(), `\`\`\`\`\nouter\n\`\`\`js\ninner\n\`\`\`\n\`\`\`\``);

      // Parsed again from its markdown, it is the same one code block.
      const reparsed = (await parser.parseDocument(`${node.toMarkdown()}\n\nafter`)).children;
      assert.deepStrictEqual(
        reparsed.map((child) => child.type),
        [`code-block`, `paragraph`],
      );
      assert.strictEqual(reparsed[0].content, node.content);

      // Spaces after the backticks do not stop a line from ending in them.
      node.content = `outer\n\`\`\`\`\`\ninner\n\`\`\`\`\`  `;
      assert.strictEqual(node.fenceCount, 6);
    });

    it(`should give a code-block fences of three again once the backticks that needed more are removed`, () => {
      const seventeenBackticks = `\``.repeat(17);
      const node = new SyntaxNode(`code-block`, `outer\n${seventeenBackticks}`);
      node.attributes = { language: `` };
      assert.strictEqual(node.fenceCount, 18);
      node.content = `outer`;
      assert.strictEqual(node.fenceCount, 3);
      assert.strictEqual(node.toMarkdown(), `\`\`\`\nouter\n\`\`\``);
    });

    it(`should convert unordered list-item to markdown`, () => {
      const node = new SyntaxNode(`list-item`, `Item`);
      node.attributes = { ordered: false, indent: 0 };
      assert.strictEqual(node.toMarkdown(), `- Item`);
    });

    it(`should convert ordered list-item to markdown`, () => {
      const node = new SyntaxNode(`list-item`, `Item`);
      node.attributes = { ordered: true, indent: 0 };
      assert.strictEqual(node.toMarkdown(), `1. Item`);
    });

    it(`should convert horizontal-rule to markdown`, () => {
      const node = new SyntaxNode(`horizontal-rule`, ``);
      assert.strictEqual(node.toMarkdown(), `---`);
    });

    it(`should write a bare image as markdown`, () => {
      assert.strictEqual(
        SyntaxNode.imageMarkup({ alt: `alt text`, src: `image.png` }),
        `![alt text](image.png)`,
      );
    });

    it(`should write a linked image as markdown`, () => {
      assert.strictEqual(
        SyntaxNode.imageMarkup({ alt: `logo`, src: `logo.png`, href: `https://example.com` }),
        `[![logo](logo.png)](https://example.com)`,
      );
    });
  });

  describe(`clone`, () => {
    it(`should create a deep copy`, () => {
      const node = new SyntaxNode(`paragraph`, `Original`);
      node.attributes = { language: `javascript` };
      const cloned = node.clone();

      assert.notStrictEqual(cloned, node);
      assert.strictEqual(cloned.type, node.type);
      assert.strictEqual(cloned.content, node.content);
      assert.deepStrictEqual(cloned.attributes, node.attributes);
    });

    it(`should clone children`, () => {
      const parent = new SyntaxNode(`list`, ``);
      const child = new SyntaxNode(`list-item`, `Item`);
      parent.appendChild(child);

      const cloned = parent.clone();
      assert.strictEqual(cloned.children.length, 1);
      assert.notStrictEqual(cloned.children[0], child);
    });
  });

  describe(`equals`, () => {
    it(`two nodes of the same type with the same markdown are equal`, () => {
      assert.strictEqual(
        new SyntaxNode(`paragraph`, `one`).equals(new SyntaxNode(`paragraph`, `one`)),
        true,
      );
    });

    it(`two nodes with different markdown are not equal`, () => {
      assert.strictEqual(
        new SyntaxNode(`paragraph`, `one`).equals(new SyntaxNode(`paragraph`, `two`)),
        false,
      );
    });

    it(`two nodes of different types with the same markdown are not equal`, () => {
      assert.strictEqual(
        new SyntaxNode(`paragraph`, `one`).equals(new SyntaxNode(`table`, `one`)),
        false,
      );
    });

    it(`a node with a blank line before it is not equal to one without`, () => {
      const without = new SyntaxNode(`paragraph`, `one`);
      without.noBlankLineBefore = true;
      assert.strictEqual(new SyntaxNode(`paragraph`, `one`).equals(without), false);
    });

    it(`two list items written with different line indents are not equal`, () => {
      const a = new SyntaxNode(`list-item`, `one`);
      const b = new SyntaxNode(`list-item`, `one`);
      a.lineIndent = `  `;
      b.lineIndent = `    `;
      assert.strictEqual(a.equals(b), false);
    });
  });
});

describe(`SyntaxTree`, () => {
  /** @type {SyntaxTree} */
  let tree;

  beforeEach(() => {
    tree = new SyntaxTree();
  });

  describe(`appendChild`, () => {
    it(`should add nodes to the tree`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      tree.appendChild(node);
      assert.strictEqual(tree.children.length, 1);
    });
  });

  describe(`removeChild`, () => {
    it(`should remove nodes from the tree`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      tree.appendChild(node);
      const result = tree.removeChild(node);
      assert.strictEqual(result, true);
      assert.strictEqual(tree.children.length, 0);
    });
  });

  describe(`findNodeById`, () => {
    it(`should find a node by id`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      tree.appendChild(node);
      const found = tree.findNodeById(node.id);
      assert.strictEqual(found, node);
    });

    it(`should return null for unknown id`, () => {
      const found = tree.findNodeById(`unknown`);
      assert.strictEqual(found, null);
    });
  });

  describe(`findNodeAtPosition`, () => {
    it(`should find a node at a line position`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      node.startLine = 0;
      node.endLine = 0;
      tree.appendChild(node);

      const found = tree.findNodeAtPosition(0, 0);
      assert.strictEqual(found, node);
    });

    it(`should return null for out-of-range position`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      node.startLine = 0;
      node.endLine = 0;
      tree.appendChild(node);

      const found = tree.findNodeAtPosition(5, 0);
      assert.strictEqual(found, null);
    });
  });

  describe(`changeNodeType`, () => {
    it(`should change the type of a node`, () => {
      const node = new SyntaxNode(`paragraph`, `Hello`);
      tree.appendChild(node);
      tree.changeNodeType(node, `heading1`);
      assert.strictEqual(node.type, `heading1`);
    });
  });

  describe(`applyFormat on a selection`, () => {
    /**
     * A paragraph's content after a format is applied to a part of it.
     * @param {string} content
     * @param {string} selected
     * @param {string} format
     * @returns {string}
     */
    function formatted(content, selected, format) {
      const node = new SyntaxNode(`paragraph`, content);
      const start = content.indexOf(selected);
      tree.applyFormat(node, start, start + selected.length, format);
      return node.content;
    }

    for (const [format, partly, whole] of [
      [`bold`, `**B**ug fix`, `**Bug fix**`],
      [`bold`, `<b>B</b>ug fix`, `**Bug fix**`],
      [`italic`, `*B*ug fix`, `*Bug fix*`],
      [`strikethrough`, `~~B~~ug fix`, `~~Bug fix~~`],
      [`code`, `\`B\`ug fix`, `\`Bug fix\``],
      [`subscript`, `<sub>B</sub>ug fix`, `<sub>Bug fix</sub>`],
      [`superscript`, `<sup>B</sup>ug fix`, `<sup>Bug fix</sup>`],
    ]) {
      it(`should make all of ${partly} ${format}, and then plain`, () => {
        assert.strictEqual(formatted(partly, partly, format), whole);
        assert.strictEqual(formatted(whole, whole, format), `Bug fix`);
      });
    }

    for (const [format, partly, whole, plain] of [
      [`bold`, `***B***ug fix`, `***B*ug fix**`, `*B*ug fix`],
      [`bold`, `**B**ug *fix*`, `**Bug *fix***`, `Bug *fix*`],
      [`italic`, `***B***ug fix`, `***B**ug fix*`, `**B**ug fix`],
      [`italic`, `*B*ug **fix**`, `*Bug **fix***`, `Bug **fix**`],
    ]) {
      it(`should make all of ${partly} ${format}, and then remove only that`, () => {
        assert.strictEqual(formatted(partly, partly, format), whole);
        assert.strictEqual(formatted(whole, whole, format), plain);
      });
    }

    it(`should replace every bold span in the selection`, () => {
      const content = `a **b** c <b>d</b> e`;
      assert.strictEqual(formatted(content, content, `bold`), `**a b c d e**`);
    });

    it(`should keep the rest of a span bold that is only partly selected`, () => {
      assert.strictEqual(
        formatted(`**one two** three`, `two** three`, `bold`),
        `**one two three**`,
      );
    });

    it(`should remove bold when only blanks in the selection are not bold`, () => {
      assert.strictEqual(formatted(`a **bold** b`, ` **bold** `, `bold`), `a bold b`);
    });

    it(`should take bold or italic off bold italic text`, () => {
      assert.strictEqual(formatted(`a ***both*** b`, `both`, `bold`), `a *both* b`);
      assert.strictEqual(formatted(`a ***both*** b`, `both`, `italic`), `a **both** b`);
    });
  });

  describe(`toMarkdown`, () => {
    it(`should convert tree to markdown`, () => {
      tree.appendChild(new SyntaxNode(`heading1`, `Title`));
      tree.appendChild(new SyntaxNode(`paragraph`, `Content`));

      const markdown = tree.toMarkdown();
      assert.ok(markdown.includes(`# Title`));
      assert.ok(markdown.includes(`Content`));
    });

    it(`should end a non-empty document with a newline`, () => {
      tree.appendChild(new SyntaxNode(`paragraph`, `Content`));
      assert.strictEqual(tree.toMarkdown(), `Content\n`);
    });

    it(`should leave an empty document empty`, () => {
      assert.strictEqual(tree.toMarkdown(), ``);
      tree.appendChild(new SyntaxNode(`paragraph`, ``));
      assert.strictEqual(tree.toMarkdown(), ``);
    });
  });

  describe(`getNodeCount`, () => {
    it(`should count all nodes including inline children`, () => {
      tree.appendChild(new SyntaxNode(`heading1`, `Title`));
      tree.appendChild(new SyntaxNode(`paragraph`, `Content`));
      tree.appendChild(new SyntaxNode(`paragraph`, `More`));

      // 3 block nodes + 3 inline text children = 6
      assert.strictEqual(tree.getNodeCount(), 6);
    });
  });

  describe(`clone`, () => {
    it(`should create a deep copy of the tree`, () => {
      tree.appendChild(new SyntaxNode(`heading1`, `Title`));
      tree.appendChild(new SyntaxNode(`paragraph`, `Content`));

      const cloned = tree.clone();
      assert.notStrictEqual(cloned, tree);
      assert.strictEqual(cloned.children.length, tree.children.length);
    });
  });
});

describe(`SyntaxNode.toBareText`, () => {
  it(`strips heading prefix`, () => {
    const node = new SyntaxNode(`heading2`, `Hello World`);
    assert.strictEqual(node.toBareText(), `Hello World`);
  });

  it(`strips inline bold/italic delimiters`, () => {
    const node = new SyntaxNode(`paragraph`, `some **bold** and *italic*`);
    assert.strictEqual(node.toBareText(), `some bold and italic`);
  });

  it(`strips inline code backticks but keeps content`, () => {
    const node = new SyntaxNode(`paragraph`, `use \`const x = 1\``);
    assert.strictEqual(node.toBareText(), `use const x = 1`);
  });

  it(`strips strikethrough delimiters`, () => {
    const node = new SyntaxNode(`paragraph`, `some ~~deleted~~ text`);
    assert.strictEqual(node.toBareText(), `some deleted text`);
  });

  it(`strips HTML inline tags`, () => {
    const node = new SyntaxNode(`paragraph`, `x<sub>2</sub> + y<sup>3</sup>`);
    assert.strictEqual(node.toBareText(), `x2 + y3`);
  });

  it(`removes images entirely`, () => {
    const node = new SyntaxNode(`paragraph`, `before ![alt](img.png) after`);
    assert.strictEqual(node.toBareText(), `before  after`);
  });

  it(`keeps link text but drops URL`, () => {
    const node = new SyntaxNode(`paragraph`, `click [here](http://example.com) now`);
    assert.strictEqual(node.toBareText(), `click here now`);
  });

  it(`returns code-block content as-is`, () => {
    const node = new SyntaxNode(`code-block`, `const x = 1;\nconsole.log(x);`);
    node.attributes.language = `js`;
    assert.strictEqual(node.toBareText(), `const x = 1;\nconsole.log(x);`);
  });

  it(`returns empty string for a paragraph holding only an image`, () => {
    const node = new SyntaxNode(`paragraph`, `![photo](pic.png)`);
    assert.strictEqual(node.toBareText(), ``);
  });

  it(`returns empty string for horizontal-rule`, () => {
    const node = new SyntaxNode(`horizontal-rule`, `---`);
    assert.strictEqual(node.toBareText(), ``);
  });

  it(`strips blockquote prefix`, () => {
    const node = new SyntaxNode(`blockquote`, ``);
    node.appendChild(new SyntaxNode(`paragraph`, `quoted text`));
    assert.strictEqual(node.toBareText(), `quoted text`);
  });

  it(`strips list-item marker`, () => {
    const node = new SyntaxNode(`list-item`, `item text`);
    node.attributes = { indent: 0, ordered: false };
    assert.strictEqual(node.toBareText(), `item text`);
  });

  it(`extracts table cell text and skips separator`, () => {
    const node = new SyntaxNode(`table`, `| A | B |\n| --- | --- |\n| 1 | 2 |`);
    const result = node.toBareText();
    assert.ok(result.includes(`A`));
    assert.ok(result.includes(`B`));
    assert.ok(result.includes(`1`));
    assert.ok(result.includes(`2`));
    assert.ok(!result.includes(`---`));
  });

  it(`handles html-block with children`, () => {
    const container = new SyntaxNode(`html-block`, ``);
    container.attributes = {
      tagName: `details`,
      openingTag: `<details>`,
      closingTag: `</details>`,
    };
    const child = new SyntaxNode(`paragraph`, `inner **text**`);
    container.appendChild(child);
    assert.strictEqual(container.toBareText(), `inner text`);
  });
});

describe(`SyntaxTree.toBareText`, () => {
  it(`joins bare text of children with double newlines`, () => {
    const tree = new SyntaxTree();
    tree.appendChild(new SyntaxNode(`heading1`, `Title`));
    tree.appendChild(new SyntaxNode(`paragraph`, `Body`));
    assert.strictEqual(tree.toBareText(), `Title\n\nBody`);
  });

  it(`skips nodes with empty bare text`, () => {
    const tree = new SyntaxTree();
    tree.appendChild(new SyntaxNode(`heading1`, `Title`));
    tree.appendChild(new SyntaxNode(`paragraph`, `![x](y)`));
    tree.appendChild(new SyntaxNode(`paragraph`, `End`));
    assert.strictEqual(tree.toBareText(), `Title\n\nEnd`);
  });
});

describe(`SyntaxTree.getPathToCursor`, () => {
  it(`returns null when treeCursor is null`, () => {
    const tree = new SyntaxTree();
    tree.appendChild(new SyntaxNode(`paragraph`, `Hello`));
    tree.treeCursor = null;
    assert.strictEqual(tree.getPathToCursor(), null);
  });

  it(`returns null when the cursor node is not in the tree`, () => {
    const tree = new SyntaxTree();
    tree.appendChild(new SyntaxNode(`paragraph`, `Hello`));
    tree.treeCursor = { nodeId: `nonexistent`, offset: 0 };
    assert.strictEqual(tree.getPathToCursor(), null);
  });

  it(`returns [childIndex, offset] for a top-level node`, () => {
    const tree = new SyntaxTree();
    const n0 = new SyntaxNode(`heading1`, `Title`);
    const n1 = new SyntaxNode(`paragraph`, `Body text`);
    tree.appendChild(n0);
    tree.appendChild(n1);
    tree.treeCursor = { nodeId: n1.id, offset: 4 };
    assert.deepStrictEqual(tree.getPathToCursor(), [1, 4]);
  });

  it(`returns [0, offset] for the first top-level node`, () => {
    const tree = new SyntaxTree();
    const n0 = new SyntaxNode(`heading1`, `Title`);
    tree.appendChild(n0);
    tree.treeCursor = { nodeId: n0.id, offset: 0 };
    assert.deepStrictEqual(tree.getPathToCursor(), [0, 0]);
  });

  it(`returns path through nested children`, () => {
    const tree = new SyntaxTree();
    const container = new SyntaxNode(`html-block`, ``);
    container.attributes = { tagName: `details` };
    const child0 = new SyntaxNode(`paragraph`, `summary`);
    const child1 = new SyntaxNode(`paragraph`, `detail text`);
    container.appendChild(child0);
    container.appendChild(child1);
    tree.appendChild(new SyntaxNode(`heading1`, `Title`));
    tree.appendChild(container);
    // cursor is at offset 6 in the 2nd child of the 2nd top-level node
    tree.treeCursor = { nodeId: child1.id, offset: 6 };
    assert.deepStrictEqual(tree.getPathToCursor(), [1, 1, 6]);
  });

  it(`returns path for deeply nested node`, () => {
    const tree = new SyntaxTree();
    const outer = new SyntaxNode(`html-block`, ``);
    const inner = new SyntaxNode(`html-block`, ``);
    const leaf = new SyntaxNode(`paragraph`, `deep content`);
    inner.appendChild(leaf);
    outer.appendChild(new SyntaxNode(`paragraph`, `filler`));
    outer.appendChild(inner);
    tree.appendChild(outer);
    // path: outer is child 0, inner is child 1 of outer, leaf is child 0 of inner, offset 3
    tree.treeCursor = { nodeId: leaf.id, offset: 3 };
    assert.deepStrictEqual(tree.getPathToCursor(), [0, 1, 0, 3]);
  });

  it(`returns offset 0 when cursor is at the start`, () => {
    const tree = new SyntaxTree();
    const node = new SyntaxNode(`paragraph`, `Hello`);
    tree.appendChild(node);
    tree.treeCursor = { nodeId: node.id, offset: 0 };
    assert.deepStrictEqual(tree.getPathToCursor(), [0, 0]);
  });

  it(`handles cursor at end of content`, () => {
    const tree = new SyntaxTree();
    const node = new SyntaxNode(`paragraph`, `Hello`);
    tree.appendChild(node);
    tree.treeCursor = { nodeId: node.id, offset: 5 };
    assert.deepStrictEqual(tree.getPathToCursor(), [0, 5]);
  });
});

describe(`SyntaxTree.setCursorPath`, () => {
  it(`sets treeCursor for a top-level node`, () => {
    const tree = new SyntaxTree();
    const n0 = new SyntaxNode(`heading1`, `Title`);
    const n1 = new SyntaxNode(`paragraph`, `Body`);
    tree.appendChild(n0);
    tree.appendChild(n1);
    tree.setCursorPath([1, 3]);
    assert.ok(tree.treeCursor);
    assert.strictEqual(tree.treeCursor.nodeId, n1.id);
    assert.strictEqual(tree.treeCursor.offset, 3);
  });

  it(`sets treeCursor for a nested node`, () => {
    const tree = new SyntaxTree();
    const container = new SyntaxNode(`html-block`, ``);
    const child0 = new SyntaxNode(`paragraph`, `first`);
    const child1 = new SyntaxNode(`paragraph`, `second`);
    container.appendChild(child0);
    container.appendChild(child1);
    tree.appendChild(container);
    tree.setCursorPath([0, 1, 4]);
    assert.ok(tree.treeCursor);
    assert.strictEqual(tree.treeCursor.nodeId, child1.id);
    assert.strictEqual(tree.treeCursor.offset, 4);
  });

  it(`does nothing when path is null`, () => {
    const tree = new SyntaxTree();
    tree.appendChild(new SyntaxNode(`paragraph`, `Hello`));
    tree.treeCursor = null;
    tree.setCursorPath(null);
    assert.strictEqual(tree.treeCursor, null);
  });

  it(`does nothing when path is too short`, () => {
    const tree = new SyntaxTree();
    tree.appendChild(new SyntaxNode(`paragraph`, `Hello`));
    tree.treeCursor = null;
    tree.setCursorPath([5]);
    assert.strictEqual(tree.treeCursor, null);
  });

  it(`does nothing when child index is out of bounds`, () => {
    const tree = new SyntaxTree();
    tree.appendChild(new SyntaxNode(`paragraph`, `Hello`));
    tree.treeCursor = null;
    tree.setCursorPath([99, 0]);
    assert.strictEqual(tree.treeCursor, null);
  });

  it(`roundtrips with getPathToCursor`, () => {
    const tree = new SyntaxTree();
    const container = new SyntaxNode(`html-block`, ``);
    const child = new SyntaxNode(`paragraph`, `inner text`);
    container.appendChild(child);
    tree.appendChild(new SyntaxNode(`heading1`, `Title`));
    tree.appendChild(container);

    tree.treeCursor = { nodeId: child.id, offset: 5 };
    const path = tree.getPathToCursor();
    assert.deepStrictEqual(path, [1, 0, 5]);

    // Now reset and restore via setCursorPath
    tree.treeCursor = null;
    tree.setCursorPath(path);
    /** @type {any} */
    const restored = tree.treeCursor;
    assert.ok(restored);
    assert.strictEqual(restored.nodeId, child.id);
    assert.strictEqual(restored.offset, 5);
  });
});
