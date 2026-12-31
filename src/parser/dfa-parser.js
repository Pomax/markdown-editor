/**
 * @fileoverview DFA-based markdown parser.
 *
 * Consumes a token stream produced by {@link tokenize} and walks a
 * deterministic finite automaton to build a {@link SyntaxTree}.
 * No regex is used.  Newlines are tokens like any other character;
 * the input is never split into lines.
 */

import { tokenize } from './dfa-tokenizer.js';
import { collectScripts, noteRejectedScript, scriptSource } from './script-source.js';
import { NO_TOC_LINE, SyntaxNode } from './syntax-node.js';
import { SyntaxTree } from './syntax-tree.js';

/**
 * The lines that each stand for a table of contents.
 * @type {Set<string>}
 */
const TOC_MARKERS = new Set([`[TOC]`, `[[_TOC_]]`]);

/**
 * The template variable Hugo writes a table of contents with, between `{{`
 * and `}}`.
 */
const HUGO_TOC_VARIABLE = `.TableOfContents`;

/**
 * The line that, written directly under a list item, has kramdown write a
 * table of contents in place of that list.
 */
const KRAMDOWN_TOC_LINE = `{:toc}`;

/**
 * Whether a line is a list item written from the start of the line.
 * @param {string} line
 * @returns {boolean}
 */
function isListItemLine(line) {
  if ([`- `, `* `, `+ `].includes(line.slice(0, 2))) return true;
  let digits = 0;
  while (line[digits] >= `0` && line[digits] <= `9`) digits++;
  return digits > 0 && line.slice(digits, digits + 2) === `. `;
}

/**
 * Whether text is a table of contents as a document writes one: a line
 * holding `[TOC]`, `[[_TOC_]]` or Hugo's `{{ .TableOfContents }}`, or a
 * list item line with a `{:toc}` line under it.
 * @param {string} source
 * @returns {boolean}
 */
export function isTocSource(source) {
  const lines = source.split(`\n`);
  if (lines.length === 2) {
    return isListItemLine(lines[0]) && lines[1].trimEnd() === KRAMDOWN_TOC_LINE;
  }
  if (lines.length !== 1) return false;
  const line = lines[0].trimEnd();
  if (TOC_MARKERS.has(line)) return true;
  return (
    line.startsWith(`{{`) && line.endsWith(`}}`) && line.slice(2, -2).trim() === HUGO_TOC_VARIABLE
  );
}

// Block-level HTML tag set (GFM type 6)

/** @type {Set<string>} */
const HTML_BLOCK_TAGS = new Set([
  `address`,
  `article`,
  `aside`,
  `base`,
  `basefont`,
  `blockquote`,
  `body`,
  `caption`,
  `center`,
  `col`,
  `colgroup`,
  `dd`,
  `details`,
  `dialog`,
  `dir`,
  `div`,
  `dl`,
  `dt`,
  `fieldset`,
  `figcaption`,
  `figure`,
  `footer`,
  `form`,
  `frame`,
  `frameset`,
  `h1`,
  `h2`,
  `h3`,
  `h4`,
  `h5`,
  `h6`,
  `head`,
  `header`,
  `hr`,
  `html`,
  `iframe`,
  `legend`,
  `li`,
  `link`,
  `main`,
  `menu`,
  `menuitem`,
  `nav`,
  `noframes`,
  `ol`,
  `optgroup`,
  `option`,
  `p`,
  `param`,
  `search`,
  `script`,
  `section`,
  `source`,
  `style`,
  `summary`,
  `table`,
  `tbody`,
  `td`,
  `tfoot`,
  `th`,
  `thead`,
  `title`,
  `tr`,
  `track`,
  `ul`,
]);

// Void HTML elements (never have a closing tag)

/** @type {Set<string>} */
const VOID_HTML_ELEMENTS = new Set([
  `area`,
  `base`,
  `basefont`,
  `br`,
  `col`,
  `embed`,
  `frame`,
  `hr`,
  `img`,
  `input`,
  `link`,
  `meta`,
  `param`,
  `source`,
  `track`,
  `wbr`,
]);

// Raw content HTML tags (body is not markdown)

/** @type {Set<string>} */
const RAW_CONTENT_TAGS = new Set([`script`, `style`, `textarea`]);

// Inline-only HTML tags (never treated as block-level)

/** @type {Set<string>} */
const INLINE_ONLY_TAGS = new Set([
  `strong`,
  `em`,
  `del`,
  `s`,
  `sub`,
  `sup`,
  `mark`,
  `u`,
  `b`,
  `i`,
  `img`,
]);

/**
 * A style element written in raw HTML, with the line break before it.
 */
const RAW_STYLE_ELEMENT = /\n?<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;

/**
 * Takes the style elements out of raw HTML, adding their CSS to `into`.
 * @param {string} html
 * @param {string[]} into
 * @returns {string} The HTML without its style elements.
 */
function takeStyleElements(html, into) {
  return html.replace(RAW_STYLE_ELEMENT, (_element, /** @type {string} */ css) => {
    into.push(css.replace(/^\n+|\n+$/g, ``));
    return ``;
  });
}

/**
 * Moves the CSS of every style element in a tree, at any depth, into the
 * tree's style element, in document order: the CSS of a style element
 * above where the tree's style element is written comes before the CSS it
 * holds, and that of one below it after.  That includes style elements in
 * the raw HTML of an HTML block.  A quote left with no blocks is removed.
 * @param {SyntaxTree} tree
 * @returns {boolean} Whether the tree held any style element.
 */
export function collectStyles(tree) {
  const styleIndex = tree.styleIndex();
  /** @type {string[]} */
  const above = [];
  /** @type {string[]} */
  const below = [];
  /** @type {SyntaxNode[]} */
  const found = [];
  let tookRaw = false;
  /**
   * @param {SyntaxNode[]} nodes
   * @param {string[]} into
   */
  const gather = (nodes, into) => {
    for (const node of nodes) {
      if (
        node.type === `html-block` &&
        node.attributes.tagName === `style` &&
        node.attributes.rawContent !== undefined
      ) {
        found.push(node);
        into.push(node.attributes.rawContent ?? ``);
        continue;
      }
      const ownHtml = node.type === `html-block` ? node.attributes.html : undefined;
      if (ownHtml) {
        const html = takeStyleElements(ownHtml, into);
        if (html !== ownHtml) {
          node.attributes.html = html;
          tookRaw = true;
        }
      }
      if (node.attributes.bareText && node.parent?.type === `html-block`) {
        const content = takeStyleElements(node.content, into);
        if (content !== node.content) {
          node.content = content;
          tookRaw = true;
        }
      }
      gather(node.children, into);
    }
  };
  tree.children.forEach((block, index) => gather([block], index < styleIndex ? above : below));
  if (found.length === 0 && !tookRaw) return false;

  for (const node of found) {
    let parent = node.parent;
    const siblings = parent ? parent.children : tree.children;
    siblings.splice(siblings.indexOf(node), 1);
    node.parent = undefined;
    while (parent?.type === `blockquote` && parent.children.length === 0) {
      const holder = parent.parent ? parent.parent.children : tree.children;
      holder.splice(holder.indexOf(parent), 1);
      const outer = parent.parent;
      parent.parent = undefined;
      parent = outer;
    }
  }

  tree.style.attributes.rawContent = [...above, tree.style.attributes.rawContent, ...below]
    .filter((css) => css)
    .join(`\n`);
  SyntaxNode.mergeAdjacentQuotes(tree.children);
  return true;
}

/**
 * Parses markdown text into a syntax tree using a token-driven DFA.
 */
class DFAParser {
  /**
   * Whether a table of contents written in a document is parsed into a
   * `toc` block, and a `{:.no_toc}` line under a heading into that heading.
   * When false, both are parsed as the text they are.
   */
  inlineToc = true;

  /**
   * Parses a whole document, as {@link DFAParser#parse} does, with the CSS
   * of every style block moved into the tree's style element, every
   * script moved into the tree's scripts, and each link in a heading
   * replaced by the link's text.
   * @param {string} markdown
   * @returns {Promise<SyntaxTree>}
   */
  async parseDocument(markdown) {
    const tree = await this.parse(markdown);
    collectStyles(tree);
    collectScripts(tree);
    tree.unlinkHeadings();
    return tree;
  }

  /**
   * Parses a full markdown document.
   * @param {string} markdown
   * @returns {Promise<SyntaxTree>}
   */
  async parse(markdown) {
    const tokens = tokenize(markdown);
    const tree = new SyntaxTree();
    const ctx = { tokens, pos: 0, line: 0, afterListItem: false };

    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
      // Skip blank lines between blocks
      if (ctx.tokens[ctx.pos].type === `NEWLINE`) {
        ctx.line++;
        ctx.pos++;
        continue;
      }

      const start = ctx.pos;
      ctx.afterListItem = tree.children[tree.children.length - 1]?.type === `list-item`;
      const node = await this.parseBlock(ctx);
      if (node) {
        const previous = tree.children[tree.children.length - 1];
        const listItems = previous?.type === `list-item` && node.type === `list-item`;
        if (previous && !listItems && !this.followsBlankLine(ctx.tokens, start)) {
          node.noBlankLineBefore = true;
        }
        tree.appendChild(node);
      }
    }

    SyntaxNode.mergeAdjacentQuotes(tree.children);
    return tree;
  }

  // Block dispatch

  /**
   * Determines what block element starts at the current position
   * and dispatches to the appropriate sub-parser.
   *
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {Promise<SyntaxNode|null>}
   */
  async parseBlock(ctx) {
    const tok = ctx.tokens[ctx.pos];

    // Heading: one or more HASH at start of line, followed by a space
    if (tok.type === `HASH`) {
      const saved = ctx.pos;
      const node = this.parseHeading(ctx);
      if (node) return node;
      ctx.pos = saved;
    }

    // Code fence: three or more BACKTICK tokens
    if (
      tok.type === `BACKTICK` &&
      this.lookType(ctx, 1) === `BACKTICK` &&
      this.lookType(ctx, 2) === `BACKTICK`
    ) {
      const saved = ctx.pos;
      const node = this.parseCodeBlock(ctx);
      if (node) return node;
      ctx.pos = saved;
    }

    if (this.isMathBlockStart(ctx)) {
      return this.parseMathBlock(ctx);
    }

    const tocLines = this.tocLineCount(ctx);
    if (tocLines > 0) {
      return this.parseToc(ctx, tocLines);
    }

    // Blockquote: GT at start
    if (tok.type === `GT`) {
      return await this.parseBlockquote(ctx);
    }

    // Unordered list: DASH/STAR/PLUS followed by SPACE, or indented
    if (this.isUnorderedListStart(ctx)) {
      return this.parseUnorderedListItem(ctx);
    }

    // Ordered list: DIGIT(s) DOT SPACE
    if (this.isOrderedListStart(ctx)) {
      return this.parseOrderedListItem(ctx);
    }

    // Horizontal rule: three or more DASH/STAR/UNDERSCORE
    if (this.isHorizontalRule(ctx)) {
      return this.parseHorizontalRule(ctx);
    }

    // HTML block: <tagname...> (possibly indented)
    if (tok.type === `LT` && this.isHtmlBlockStart(ctx)) {
      return await this.parseHtmlBlock(ctx);
    }
    if ((tok.type === `SPACE` || tok.type === `TAB`) && this.isIndentedHtmlBlockStart(ctx)) {
      this.skipWhitespace(ctx);
      return await this.parseHtmlBlock(ctx);
    }

    // Table: starts with PIPE
    if (tok.type === `PIPE`) {
      return this.parseTable(ctx);
    }

    // Default: paragraph
    return this.parseParagraph(ctx);
  }

  // Heading

  /**
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode|null}
   */
  parseHeading(ctx) {
    const startLine = ctx.line;
    let level = 0;

    // Count hashes
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `HASH`) {
      level++;
      ctx.pos++;
    }

    // A space after the hashes is required for a valid heading
    if (ctx.pos >= ctx.tokens.length || ctx.tokens[ctx.pos].type !== `SPACE`) {
      return null;
    }

    if (level > 6) level = 6;

    // Skip all spaces after hashes
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `SPACE`) {
      ctx.pos++;
    }

    // Collect content until NEWLINE or EOF
    const content = this.consumeToEndOfLine(ctx);

    const node = new SyntaxNode(`heading${level}`, content);
    node.startLine = startLine;
    node.endLine = startLine;

    if (this.inlineToc && ctx.tokens[ctx.pos]?.value[0] === `{`) {
      if (this.lineAt(ctx.tokens, ctx.pos).text.trimEnd() === NO_TOC_LINE) {
        this.consumeToEndOfLine(ctx);
        node.attributes.noToc = true;
        node.endLine = startLine + 1;
      }
    }
    return node;
  }

  /**
   * The text of the line that starts at a token, whether a line break ends
   * it, and the index of the token after that line break.
   * @param {DFAToken[]} tokens
   * @param {number} index
   * @returns {{ text: string, ended: boolean, next: number }}
   */
  lineAt(tokens, index) {
    let text = ``;
    let i = index;
    while (i < tokens.length && tokens[i].type !== `NEWLINE` && tokens[i].type !== `EOF`) {
      text += tokens[i].value;
      i++;
    }
    const ended = i < tokens.length && tokens[i].type === `NEWLINE`;
    return { text, ended, next: ended ? i + 1 : i };
  }

  /**
   * How many lines the table of contents that starts at the current
   * position is written on, or 0 when none starts there or tables of
   * contents are not parsed.  A list item with a `{:toc}` line under it is
   * one only when it is a list of its own: not when the block before it is
   * a list item.
   * @param {{tokens: DFAToken[], pos: number, afterListItem?: boolean}} ctx
   * @returns {number}
   */
  tocLineCount(ctx) {
    if (!this.inlineToc) return 0;
    const lead = ctx.tokens[ctx.pos]?.value[0];
    if (!lead || !`[{-*+0123456789`.includes(lead)) return 0;
    const line = this.lineAt(ctx.tokens, ctx.pos);
    if (isTocSource(line.text)) return 1;
    if (!line.ended || ctx.afterListItem) return 0;
    const under = this.lineAt(ctx.tokens, line.next);
    return isTocSource(`${line.text}\n${under.text}`) ? 2 : 0;
  }

  /**
   * Parses the lines a table of contents is written on into a `toc` block
   * holding them as written.
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @param {number} lineCount
   * @returns {SyntaxNode}
   */
  parseToc(ctx, lineCount) {
    const startLine = ctx.line;
    /** @type {string[]} */
    const lines = [];
    for (let i = 0; i < lineCount; i++) {
      lines.push(this.consumeToEndOfLine(ctx));
    }
    const node = new SyntaxNode(`toc`, lines.join(`\n`));
    node.startLine = startLine;
    node.endLine = startLine + lineCount - 1;
    return node;
  }

  // Code block

  /**
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode|null}
   */
  parseCodeBlock(ctx) {
    const startLine = ctx.line;

    // Count consecutive backticks (must be 3 or more)
    let fenceCount = 0;
    while (
      ctx.pos + fenceCount < ctx.tokens.length &&
      ctx.tokens[ctx.pos + fenceCount].type === `BACKTICK`
    ) {
      fenceCount++;
    }
    ctx.pos += fenceCount;

    // Collect language identifier (until NEWLINE or EOF)
    let language = ``;
    while (
      ctx.pos < ctx.tokens.length &&
      ctx.tokens[ctx.pos].type !== `NEWLINE` &&
      ctx.tokens[ctx.pos].type !== `EOF`
    ) {
      language += ctx.tokens[ctx.pos].value;
      ctx.pos++;
    }
    language = language.trim();

    // The opening fence MUST be followed by a NEWLINE — EOF is not valid
    if (ctx.pos >= ctx.tokens.length || ctx.tokens[ctx.pos].type !== `NEWLINE`) {
      return null;
    }
    ctx.line++;
    ctx.pos++;

    // Collect body until closing fence (exact same backtick count at start of line)
    let content = ``;
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
      // Check for closing fence: exactly fenceCount backticks
      let closingCount = 0;
      while (
        ctx.pos + closingCount < ctx.tokens.length &&
        ctx.tokens[ctx.pos + closingCount].type === `BACKTICK`
      ) {
        closingCount++;
      }
      if (closingCount === fenceCount) {
        // Verify the rest of the line is only whitespace or newline/EOF
        let afterFence = ctx.pos + closingCount;
        let validClose = true;
        while (
          afterFence < ctx.tokens.length &&
          ctx.tokens[afterFence].type !== `NEWLINE` &&
          ctx.tokens[afterFence].type !== `EOF`
        ) {
          if (ctx.tokens[afterFence].type !== `SPACE`) {
            validClose = false;
          }
          afterFence++;
        }
        if (validClose) {
          // Closing fence found — skip the backticks and trailing content
          ctx.pos = afterFence;
          // Skip the newline after closing fence
          if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
            ctx.line++;
            ctx.pos++;
          }
          break;
        }
      }

      // Not a closing fence — consume as content
      if (ctx.tokens[ctx.pos].type === `NEWLINE`) {
        content += `\n`;
        ctx.line++;
      } else {
        content += ctx.tokens[ctx.pos].value;
      }
      ctx.pos++;
    }

    // Remove trailing newline from content if present
    if (content.endsWith(`\n`)) {
      content = content.slice(0, -1);
    }

    const node = new SyntaxNode(`code-block`, content);
    node.attributes = { language };
    node.startLine = startLine;
    node.endLine = ctx.line > startLine ? ctx.line - 1 : startLine;
    return node;
  }

  /**
   * Whether a math block's opening line, `\[` on its own, starts here.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isMathBlockStart(ctx) {
    return (
      ctx.tokens[ctx.pos].type === `TEXT` &&
      ctx.tokens[ctx.pos].value === `\\` &&
      this.lookType(ctx, 1) === `LBRACKET` &&
      this.lookType(ctx, 2) === `NEWLINE`
    );
  }

  /**
   * Whether a math block's closing line, `\]` on its own, starts here.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isMathBlockEnd(ctx) {
    const after = this.lookType(ctx, 2);
    return (
      ctx.tokens[ctx.pos].type === `TEXT` &&
      ctx.tokens[ctx.pos].value === `\\` &&
      this.lookType(ctx, 1) === `RBRACKET` &&
      (after === `NEWLINE` || after === `EOF`)
    );
  }

  /**
   * Parses the lines between a `\[` line and the next `\]` line, or the
   * end of the document when no `\]` line follows, into a math block.
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode}
   */
  parseMathBlock(ctx) {
    const startLine = ctx.line;
    this.consumeToEndOfLine(ctx);

    /** @type {string[]} */
    const lines = [];
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
      if (this.isMathBlockEnd(ctx)) {
        this.consumeToEndOfLine(ctx);
        break;
      }
      lines.push(this.consumeToEndOfLine(ctx));
    }

    const node = new SyntaxNode(`math-block`, lines.join(`\n`));
    node.startLine = startLine;
    node.endLine = ctx.line > startLine ? ctx.line - 1 : startLine;
    return node;
  }

  // Blockquote

  /**
   * Parses a run of lines that start with `>` into a blockquote container.
   * One `>` and the optional space after it are removed from each line,
   * and the remaining text is parsed as markdown, so a quote can hold any
   * block content, including further quotes.  A quote with no content
   * holds a single empty paragraph.
   *
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {Promise<SyntaxNode>}
   */
  async parseBlockquote(ctx) {
    const startLine = ctx.line;
    const contentLines = [];

    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `GT`) {
      // Skip GT
      ctx.pos++;
      // Skip optional space after >
      if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `SPACE`) {
        ctx.pos++;
      }
      // Collect to end of line
      contentLines.push(this.consumeToEndOfLine(ctx));
    }

    const node = new SyntaxNode(`blockquote`, ``);
    node.startLine = startLine;
    node.endLine = startLine + contentLines.length - 1;

    const body = await parser.parse(contentLines.join(`\n`));
    for (const child of body.children) {
      this.adjustLineNumbers(child, startLine);
      node.appendChild(child);
    }

    if (node.children.length === 0) {
      const empty = new SyntaxNode(`paragraph`, ``);
      empty.startLine = startLine;
      empty.endLine = startLine;
      node.appendChild(empty);
    }

    return node;
  }

  // List items

  /**
   * Checks if current position is start of unordered list item.
   * Pattern: optional spaces, then DASH/STAR/PLUS, then SPACE.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isUnorderedListStart(ctx) {
    let i = ctx.pos;
    // Skip leading spaces
    while (
      i < ctx.tokens.length &&
      (ctx.tokens[i].type === `SPACE` || ctx.tokens[i].type === `TAB`)
    ) {
      i++;
    }
    // Must be DASH, STAR, or PLUS
    if (i >= ctx.tokens.length) return false;
    const t = ctx.tokens[i].type;
    if (t !== `DASH` && t !== `STAR` && t !== `PLUS`) return false;
    // Followed by SPACE
    i++;
    if (i >= ctx.tokens.length) return false;
    return ctx.tokens[i].type === `SPACE`;
  }

  /**
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode}
   */
  parseUnorderedListItem(ctx) {
    const startLine = ctx.line;

    // Count leading spaces for indent
    let spaces = 0;
    while (
      ctx.pos < ctx.tokens.length &&
      (ctx.tokens[ctx.pos].type === `SPACE` || ctx.tokens[ctx.pos].type === `TAB`)
    ) {
      spaces += ctx.tokens[ctx.pos].type === `TAB` ? 2 : 1;
      ctx.pos++;
    }
    const indent = Math.floor(spaces / 2);

    // Skip the marker (DASH/STAR/PLUS)
    ctx.pos++;
    // Skip the SPACE after marker
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `SPACE`) {
      ctx.pos++;
    }

    const { content, lineIndent } = this.consumeListItemLines(ctx);

    const node = new SyntaxNode(`list-item`, content);
    node.attributes = { ordered: false, indent };
    node.lineIndent = lineIndent;

    // Detect checklist syntax: [ ] or [x]/[X] at the start of content
    if (content.startsWith(`[ ] `)) {
      node.attributes.checked = false;
      node.content = content.slice(4);
    } else if (content.startsWith(`[x] `) || content.startsWith(`[X] `)) {
      node.attributes.checked = true;
      node.content = content.slice(4);
    }

    node.startLine = startLine;
    node.endLine = startLine + content.split(`\n`).length - 1;
    return node;
  }

  /**
   * Checks if current position is start of ordered list item.
   * Pattern: optional spaces, then DIGIT(s), then DOT, then SPACE.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isOrderedListStart(ctx) {
    let i = ctx.pos;
    // Skip leading spaces
    while (
      i < ctx.tokens.length &&
      (ctx.tokens[i].type === `SPACE` || ctx.tokens[i].type === `TAB`)
    ) {
      i++;
    }
    // Must have at least one DIGIT
    if (i >= ctx.tokens.length || ctx.tokens[i].type !== `DIGIT`) return false;
    while (i < ctx.tokens.length && ctx.tokens[i].type === `DIGIT`) {
      i++;
    }
    // Then DOT
    if (i >= ctx.tokens.length || ctx.tokens[i].type !== `DOT`) return false;
    i++;
    // Then SPACE
    if (i >= ctx.tokens.length || ctx.tokens[i].type !== `SPACE`) return false;
    return true;
  }

  /**
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode}
   */
  parseOrderedListItem(ctx) {
    const startLine = ctx.line;

    // Count leading spaces for indent
    let spaces = 0;
    while (
      ctx.pos < ctx.tokens.length &&
      (ctx.tokens[ctx.pos].type === `SPACE` || ctx.tokens[ctx.pos].type === `TAB`)
    ) {
      spaces += ctx.tokens[ctx.pos].type === `TAB` ? 2 : 1;
      ctx.pos++;
    }
    const indent = Math.floor(spaces / 2);

    // Skip the number: every ordered list item is written as `1.`
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `DIGIT`) {
      ctx.pos++;
    }

    // Skip DOT
    ctx.pos++;
    // Skip SPACE
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `SPACE`) {
      ctx.pos++;
    }

    const { content, lineIndent } = this.consumeListItemLines(ctx);

    const node = new SyntaxNode(`list-item`, content);
    node.attributes = { ordered: true, indent };
    node.lineIndent = lineIndent;
    node.startLine = startLine;
    node.endLine = startLine + content.split(`\n`).length - 1;
    return node;
  }

  /**
   * Consumes a list item's first line and each line under it that
   * continues the item, and returns them joined by newlines, without the
   * indentation before each line under the first, and that indentation as
   * the first of those lines has it.
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {{ content: string, lineIndent: string }}
   */
  consumeListItemLines(ctx) {
    let content = this.consumeToEndOfLine(ctx);
    let lineIndent = ``;
    while (this.isListItemContinuation(ctx)) {
      let indent = ``;
      while (ctx.tokens[ctx.pos].type === `SPACE` || ctx.tokens[ctx.pos].type === `TAB`) {
        indent += ctx.tokens[ctx.pos].value;
        ctx.pos++;
      }
      if (!lineIndent) lineIndent = indent;
      content += `\n${this.consumeToEndOfLine(ctx)}`;
    }
    return { content, lineIndent };
  }

  /**
   * Whether the line at the current position continues the list item
   * above it: it is indented, holds more than whitespace, and starts no
   * block of its own.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isListItemContinuation(ctx) {
    let i = ctx.pos;
    while (
      i < ctx.tokens.length &&
      (ctx.tokens[i].type === `SPACE` || ctx.tokens[i].type === `TAB`)
    ) {
      i++;
    }
    if (i === ctx.pos || i >= ctx.tokens.length) return false;
    if (ctx.tokens[i].type === `NEWLINE` || ctx.tokens[i].type === `EOF`) return false;
    return !this.isBlockStart(ctx) && !this.isIndentedHtmlBlockStart(ctx);
  }

  // Horizontal rule

  /**
   * Checks if current position is a horizontal rule.
   * Three or more of the same character (DASH, STAR, UNDERSCORE)
   * with only optional trailing spaces before newline/EOF.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isHorizontalRule(ctx) {
    const t = ctx.tokens[ctx.pos].type;
    if (t !== `DASH` && t !== `STAR` && t !== `UNDERSCORE`) return false;

    let i = ctx.pos;
    let count = 0;
    while (i < ctx.tokens.length && ctx.tokens[i].type === t) {
      count++;
      i++;
    }
    if (count < 3) return false;

    // Only spaces allowed after the run, then NEWLINE (not EOF)
    while (i < ctx.tokens.length && ctx.tokens[i].type === `SPACE`) {
      i++;
    }
    return i < ctx.tokens.length && ctx.tokens[i].type === `NEWLINE`;
  }

  /**
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode}
   */
  parseHorizontalRule(ctx) {
    const startLine = ctx.line;

    // Consume all the markers and trailing spaces
    this.consumeToEndOfLine(ctx);

    const node = new SyntaxNode(`horizontal-rule`, ``);
    node.startLine = startLine;
    node.endLine = startLine;
    return node;
  }

  // HTML block

  /**
   * Checks if current position starts an HTML block tag.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isHtmlBlockStart(ctx) {
    // HTML comments: <!-- ... -->
    if (this.isHtmlCommentStart(ctx)) return true;
    const tagName = this.peekTextAfterLT(ctx);
    if (!tagName) return false;
    const lower = tagName.toLowerCase();
    if (HTML_BLOCK_TAGS.has(lower) || this.isValidCustomElement(lower)) return true;
    return this.isUnknownHtmlTag(ctx, lower);
  }

  /**
   * Checks if current position has leading whitespace followed by
   * an HTML block tag.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isIndentedHtmlBlockStart(ctx) {
    let i = ctx.pos;
    while (
      i < ctx.tokens.length &&
      (ctx.tokens[i].type === `SPACE` || ctx.tokens[i].type === `TAB`)
    ) {
      i++;
    }
    if (i >= ctx.tokens.length || i === ctx.pos) return false;
    if (ctx.tokens[i].type !== `LT`) return false;
    // HTML comments: <!-- ... -->
    if (this.isHtmlCommentStart({ tokens: ctx.tokens, pos: i })) return true;
    const result = this.peekTagName(ctx.tokens, i + 1);
    if (!result) return false;
    const lower = result.name.toLowerCase();
    if (HTML_BLOCK_TAGS.has(lower) || this.isValidCustomElement(lower)) return true;
    // Build a temporary ctx at the LT position for the unknown-tag check
    return this.isUnknownHtmlTag({ tokens: ctx.tokens, pos: i }, lower);
  }

  /**
   * Skips whitespace tokens (SPACE, TAB) at current position.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   */
  skipWhitespace(ctx) {
    while (
      ctx.pos < ctx.tokens.length &&
      (ctx.tokens[ctx.pos].type === `SPACE` || ctx.tokens[ctx.pos].type === `TAB`)
    ) {
      ctx.pos++;
    }
  }

  /**
   * Starting from a given index, reads consecutive TEXT and DASH tokens
   * to form a (possibly hyphenated) tag name. Returns the combined name
   * string and the number of tokens consumed, or null if the position
   * does not start with a TEXT token.
   * @param {DFAToken[]} tokens
   * @param {number} startIndex
   * @returns {{name: string, count: number}|null}
   */
  peekTagName(tokens, startIndex) {
    if (startIndex >= tokens.length || tokens[startIndex].type !== `TEXT`) {
      return null;
    }
    let name = tokens[startIndex].value;
    let count = 1;
    let i = startIndex + 1;
    // Collect alternating DASH TEXT sequences
    while (i + 1 < tokens.length && tokens[i].type === `DASH` && tokens[i + 1].type === `TEXT`) {
      name += `-${tokens[i + 1].value}`;
      count += 2;
      i += 2;
    }
    return { name, count };
  }

  /**
   * Validates that a tag name is a legal custom element name.
   * Rules: must start with a letter, contain at least one hyphen
   * followed by a letter, no consecutive hyphens, must not end
   * with a hyphen.
   * @param {string} name
   * @returns {boolean}
   */
  isValidCustomElement(name) {
    const parts = name.split(`-`);
    if (parts.length < 2) return false;
    for (const part of parts) {
      if (part.length === 0) return false;
    }
    return true;
  }

  /**
   * Checks whether the tokens at the current position form a complete
   * HTML tag that is not in any predefined list but still looks like
   * a valid HTML element (LT TEXT ...attributes... GT on the same line).
   * Excludes inline-only tags that the inline tokenizer handles.
   *
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @param {string} lower  Already-lowercased tag name.
   * @returns {boolean}
   */
  isUnknownHtmlTag(ctx, lower) {
    if (INLINE_ONLY_TAGS.has(lower)) return false;
    // Verify this is purely lowercase ASCII letters (standard tag shape).
    for (let i = 0; i < lower.length; i++) {
      const c = lower.charCodeAt(i);
      if (c < 97 || c > 122) return false;
    }
    // Walk forward from LT looking for a GT on the same line.
    let j = ctx.pos + 1;
    while (j < ctx.tokens.length) {
      const t = ctx.tokens[j].type;
      if (t === `GT`) return true;
      if (t === `NEWLINE` || t === `EOF`) return false;
      j++;
    }
    return false;
  }

  /**
   * Checks whether `ctx.pos` points at a `LT BANG DASH DASH`
   * sequence, the token equivalent of `<!--`.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isHtmlCommentStart(ctx) {
    const t = ctx.tokens;
    const p = ctx.pos;
    return (
      p + 3 < t.length &&
      t[p].type === `LT` &&
      t[p + 1].type === `BANG` &&
      t[p + 2].type === `DASH` &&
      t[p + 3].type === `DASH`
    );
  }

  /**
   * Consumes an HTML comment from `<!--` through `-->` (inclusive)
   * and returns an `html-block` node whose `openingTag` holds the
   * full verbatim comment text.
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @param {number} startLine
   * @returns {SyntaxNode}
   */
  parseHtmlComment(ctx, startLine) {
    let text = ``;
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
      // Look for closing sequence: DASH DASH GT
      if (
        ctx.tokens[ctx.pos].type === `DASH` &&
        ctx.pos + 2 < ctx.tokens.length &&
        ctx.tokens[ctx.pos + 1].type === `DASH` &&
        ctx.tokens[ctx.pos + 2].type === `GT`
      ) {
        text += `-->`;
        ctx.pos += 3;
        break;
      }
      if (ctx.tokens[ctx.pos].type === `NEWLINE`) {
        text += `\n`;
        ctx.line++;
      } else {
        text += ctx.tokens[ctx.pos].value;
      }
      ctx.pos++;
    }

    const endLine = ctx.line;

    // Skip trailing newline
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
      ctx.line++;
      ctx.pos++;
    }

    const node = new SyntaxNode(`html-block`, ``);
    node.attributes = {
      tagName: `!--`,
      openingTag: text,
      closingTag: ``,
    };
    node.startLine = startLine;
    node.endLine = endLine;
    return node;
  }

  /**
   * Peeks at the text token(s) immediately after a LT token to get
   * the tag name, including hyphenated custom element names.
   * Returns null if structure doesn't match.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {string|null}
   */
  peekTextAfterLT(ctx) {
    if (ctx.tokens[ctx.pos].type !== `LT`) return null;
    const result = this.peekTagName(ctx.tokens, ctx.pos + 1);
    if (!result) return null;
    return result.name;
  }

  /**
   * Parses an HTML block element. Consumes everything from the opening
   * tag through the matching closing tag. A script element without a
   * `src` is consumed and makes no node.
   *
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {Promise<SyntaxNode|null>}
   */
  async parseHtmlBlock(ctx) {
    const startLine = ctx.line;

    // HTML comments: <!-- ... -->
    if (this.isHtmlCommentStart(ctx)) {
      return this.parseHtmlComment(ctx, startLine);
    }

    // Consume the opening tag line (everything up to and including the first >)
    let openingTag = ``;
    const tagName = this.peekTextAfterLT(ctx);
    const lowerTagName = tagName ? tagName.toLowerCase() : ``;

    // Read the entire opening tag up to GT
    while (
      ctx.pos < ctx.tokens.length &&
      ctx.tokens[ctx.pos].type !== `GT` &&
      ctx.tokens[ctx.pos].type !== `NEWLINE` &&
      ctx.tokens[ctx.pos].type !== `EOF`
    ) {
      openingTag += ctx.tokens[ctx.pos].value;
      ctx.pos++;
    }
    // Include the GT
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `GT`) {
      openingTag += `>`;
      ctx.pos++;
    }

    // Void elements: no body, no closing tag
    if (VOID_HTML_ELEMENTS.has(lowerTagName)) {
      // Skip trailing newline
      if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
        ctx.line++;
        ctx.pos++;
      }
      const node = new SyntaxNode(`html-block`, ``);
      node.attributes = {
        tagName: lowerTagName,
        openingTag,
        closingTag: ``,
      };
      node.startLine = startLine;
      node.endLine = startLine;
      return node;
    }

    // Raw content tags: body is stored verbatim
    if (RAW_CONTENT_TAGS.has(lowerTagName)) {
      // Skip newline after opening tag
      if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
        ctx.line++;
        ctx.pos++;
      }

      let rawBody = ``;
      let closingTag = ``;
      while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
        if (this.isClosingTag(ctx, lowerTagName)) {
          closingTag = this.consumeClosingTag(ctx);
          break;
        }
        if (ctx.tokens[ctx.pos].type === `NEWLINE`) {
          rawBody += `\n`;
          ctx.line++;
        } else {
          rawBody += ctx.tokens[ctx.pos].value;
        }
        ctx.pos++;
      }
      // Strip leading/trailing newlines
      while (rawBody.startsWith(`\n`)) rawBody = rawBody.slice(1);
      while (rawBody.endsWith(`\n`)) rawBody = rawBody.slice(0, -1);

      const endLine = ctx.line;

      if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
        ctx.line++;
        ctx.pos++;
      }

      if (lowerTagName === `script` && !scriptSource(openingTag)) {
        noteRejectedScript(`no-src`);
        return null;
      }

      const node = new SyntaxNode(`html-block`, ``);
      node.attributes = {
        tagName: lowerTagName,
        openingTag,
        closingTag,
        rawContent: rawBody,
      };
      node.startLine = startLine;
      node.endLine = endLine;
      return node;
    }

    // Check if this is a self-closed tag on one line: <tag>content</tag>
    // Look ahead to see if there's content then a closing tag on same line
    const selfClosedResult = this.trySelfClosedHtmlBlock(ctx, lowerTagName, openingTag, startLine);
    if (selfClosedResult) {
      return selfClosedResult;
    }

    // Skip newline after opening tag
    let ownHtml = ``;
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
      ownHtml = `\n`;
      ctx.line++;
      ctx.pos++;
    }

    // Collect body content until we find the closing tag </tagname>
    let bodyMarkdown = ``;
    let closingTag = ``;

    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
      // Check for closing tag: LT FSLASH TEXT(tagname) GT
      if (this.isClosingTag(ctx, lowerTagName)) {
        closingTag = this.consumeClosingTag(ctx);
        break;
      }

      if (ctx.tokens[ctx.pos].type === `NEWLINE`) {
        bodyMarkdown += `\n`;
        ctx.line++;
      } else {
        bodyMarkdown += ctx.tokens[ctx.pos].value;
      }
      ctx.pos++;
    }
    ownHtml += bodyMarkdown;

    // Text with an empty line above it is markdown, and what comes before
    // it the element's own HTML.
    const markdownStart = lowerTagName === `details` ? null : /\n[ \t]*\n\s*\S/.exec(ownHtml);
    if (lowerTagName !== `details` && !markdownStart) {
      const node = new SyntaxNode(`html-block`, ``);
      node.attributes = { tagName: lowerTagName, openingTag, closingTag };
      node.startLine = startLine;
      node.endLine = ctx.line;
      const child = new SyntaxNode(`paragraph`, ownHtml);
      child.attributes = { bareText: true };
      child.startLine = startLine;
      child.endLine = ctx.line;
      node.appendChild(child);
      if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
        ctx.line++;
        ctx.pos++;
      }
      return node;
    }
    const htmlEnd = markdownStart?.index ?? 0;
    const html = ownHtml.slice(0, htmlEnd).trim() ? ownHtml.slice(0, htmlEnd) : ``;
    let bodyStartLine = startLine + 1;
    if (html) {
      bodyMarkdown = ownHtml.slice(htmlEnd);
      const before = ownHtml.slice(0, ownHtml.length - bodyMarkdown.trimStart().length);
      bodyStartLine = startLine + before.split(`\n`).length - 1;
    }

    // Remove leading/trailing newlines from body
    while (bodyMarkdown.startsWith(`\n`)) bodyMarkdown = bodyMarkdown.slice(1);
    while (bodyMarkdown.endsWith(`\n`)) bodyMarkdown = bodyMarkdown.slice(0, -1);

    const endLine = ctx.line;

    // Skip newline after closing tag
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
      ctx.line++;
      ctx.pos++;
    }

    // Create the container node
    const node = new SyntaxNode(`html-block`, ``);
    node.attributes = {
      tagName: lowerTagName,
      openingTag,
      closingTag,
    };
    if (html) node.attributes.html = html;
    node.startLine = startLine;
    node.endLine = endLine;

    // Re-parse the body as markdown to create child nodes
    if (bodyMarkdown.length > 0) {
      const bodyTree = await parser.parse(bodyMarkdown);
      for (const child of bodyTree.children) {
        this.adjustLineNumbers(child, bodyStartLine);
        node.appendChild(child);
      }
    }

    return node;
  }

  /**
   * Tries to parse a self-closed HTML block on a single line.
   * E.g. <summary>Some text</summary>
   *
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @param {string} tagName
   * @param {string} openingTag
   * @param {number} startLine
   * @returns {SyntaxNode|null}
   */
  trySelfClosedHtmlBlock(ctx, tagName, openingTag, startLine) {
    // Save position in case this isn't self-closed
    const savedPos = ctx.pos;
    const savedLine = ctx.line;

    // Collect content until NEWLINE or EOF, looking for </tagname>
    let content = ``;
    let closingFound = false;

    while (
      ctx.pos < ctx.tokens.length &&
      ctx.tokens[ctx.pos].type !== `NEWLINE` &&
      ctx.tokens[ctx.pos].type !== `EOF`
    ) {
      // Check for closing tag
      if (this.isClosingTag(ctx, tagName)) {
        closingFound = true;
        // Don't consume the closing tag yet
        break;
      }
      content += ctx.tokens[ctx.pos].value;
      ctx.pos++;
    }

    if (!closingFound) {
      // Not self-closed — restore position
      ctx.pos = savedPos;
      ctx.line = savedLine;
      return null;
    }

    // Skip the closing tag
    this.consumeClosingTag(ctx);

    // Skip newline
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
      ctx.line++;
      ctx.pos++;
    }

    // Build the node structure matching the existing parser's output
    const node = new SyntaxNode(`html-block`, ``);
    node.attributes = {
      tagName,
      openingTag,
      closingTag: `</${tagName}>`,
    };
    node.startLine = startLine;
    node.endLine = startLine;

    const child = new SyntaxNode(`paragraph`, content.trim());
    child.attributes = { bareText: true };
    child.startLine = startLine;
    child.endLine = startLine;
    node.appendChild(child);

    return node;
  }

  /**
   * Checks if current position is a closing tag for the given name.
   * Pattern: LT FSLASH TEXT GT (where TEXT matches tagName).
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @param {string} tagName
   * @returns {boolean}
   */
  isClosingTag(ctx, tagName) {
    const i = ctx.pos;
    if (i >= ctx.tokens.length || ctx.tokens[i].type !== `LT`) return false;
    if (i + 1 >= ctx.tokens.length || ctx.tokens[i + 1].type !== `FSLASH`) return false;
    const result = this.peekTagName(ctx.tokens, i + 2);
    if (!result) return false;
    if (result.name.toLowerCase() !== tagName) return false;
    // Check for optional space then GT
    let j = i + 2 + result.count;
    while (j < ctx.tokens.length && ctx.tokens[j].type === `SPACE`) j++;
    if (j >= ctx.tokens.length || ctx.tokens[j].type !== `GT`) return false;
    return true;
  }

  /**
   * Consumes a closing tag and returns it as a string.
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {string}
   */
  consumeClosingTag(ctx) {
    let tag = ``;
    // LT
    tag += ctx.tokens[ctx.pos].value;
    ctx.pos++;
    // FSLASH
    tag += ctx.tokens[ctx.pos].value;
    ctx.pos++;
    // Tag name (TEXT and possibly DASH TEXT pairs)
    const result = this.peekTagName(ctx.tokens, ctx.pos);
    if (result) {
      for (let n = 0; n < result.count; n++) {
        tag += ctx.tokens[ctx.pos].value;
        ctx.pos++;
      }
    }
    // Optional spaces
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `SPACE`) {
      tag += ctx.tokens[ctx.pos].value;
      ctx.pos++;
    }
    // GT
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `GT`) {
      tag += ctx.tokens[ctx.pos].value;
      ctx.pos++;
    }
    return tag;
  }

  /**
   * Recursively adjusts line numbers on a node and its children.
   * @param {SyntaxNode} node
   * @param {number} offset
   */
  adjustLineNumbers(node, offset) {
    node.startLine += offset;
    node.endLine += offset;
    for (const child of node.children) {
      this.adjustLineNumbers(child, offset);
    }
  }

  // Table

  /**
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode}
   */
  parseTable(ctx) {
    const startLine = ctx.line;
    const lines = [];

    // Collect lines that start with PIPE or look like separator rows
    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
      // Check if this line starts with PIPE
      if (ctx.tokens[ctx.pos].type !== `PIPE`) break;

      // Collect entire line
      let line = ``;
      while (
        ctx.pos < ctx.tokens.length &&
        ctx.tokens[ctx.pos].type !== `NEWLINE` &&
        ctx.tokens[ctx.pos].type !== `EOF`
      ) {
        line += ctx.tokens[ctx.pos].value;
        ctx.pos++;
      }
      lines.push(line);

      // Skip newline
      if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
        ctx.line++;
        ctx.pos++;
      }
    }

    const content = lines.join(`\n`);
    const node = new SyntaxNode(`table`, content);
    node.startLine = startLine;
    node.endLine = startLine + lines.length - 1;
    return node;
  }

  // Paragraph

  /**
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {SyntaxNode}
   */
  parseParagraph(ctx) {
    const startLine = ctx.line;
    let content = ``;
    let consecutiveNewlines = 0;

    while (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type !== `EOF`) {
      if (ctx.tokens[ctx.pos].type === `NEWLINE`) {
        consecutiveNewlines++;
        ctx.line++;
        ctx.pos++;

        // Double newline ends paragraph
        if (consecutiveNewlines >= 2) {
          break;
        }

        // Single newline — peek at next line to see if it starts a block
        if (this.isBlockStart(ctx)) {
          break;
        }

        // Continuation line — add the newline to content
        content += `\n`;
        continue;
      }

      consecutiveNewlines = 0;
      content += ctx.tokens[ctx.pos].value;
      ctx.pos++;
    }

    // Trim trailing newlines from content
    while (content.endsWith(`\n`)) {
      content = content.slice(0, -1);
    }

    const node = new SyntaxNode(`paragraph`, content);
    node.startLine = startLine;
    node.endLine = ctx.line > startLine ? ctx.line - 1 : startLine;
    return node;
  }

  // Lookahead helpers

  /**
   * Returns the token type at pos + offset, or 'EOF'.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @param {number} offset
   * @returns {string}
   */
  lookType(ctx, offset) {
    const i = ctx.pos + offset;
    if (i >= ctx.tokens.length) return `EOF`;
    return ctx.tokens[i].type;
  }

  /**
   * Whether the line before the line a block starts on is empty.
   * @param {DFAToken[]} tokens
   * @param {number} start - The index of the block's first token.
   * @returns {boolean}
   */
  followsBlankLine(tokens, start) {
    return (
      start >= 2 && tokens[start - 1].type === `NEWLINE` && tokens[start - 2].type === `NEWLINE`
    );
  }

  /**
   * Consumes tokens until NEWLINE or EOF and returns the collected text.
   * The NEWLINE itself is consumed and ctx.line is incremented.
   * @param {{tokens: DFAToken[], pos: number, line: number}} ctx
   * @returns {string}
   */
  consumeToEndOfLine(ctx) {
    let text = ``;
    while (
      ctx.pos < ctx.tokens.length &&
      ctx.tokens[ctx.pos].type !== `NEWLINE` &&
      ctx.tokens[ctx.pos].type !== `EOF`
    ) {
      text += ctx.tokens[ctx.pos].value;
      ctx.pos++;
    }
    // Skip the newline
    if (ctx.pos < ctx.tokens.length && ctx.tokens[ctx.pos].type === `NEWLINE`) {
      ctx.line++;
      ctx.pos++;
    }
    return text;
  }

  /**
   * Checks if the current position starts a block element.
   * Used for paragraph continuation checks.
   * @param {{tokens: DFAToken[], pos: number}} ctx
   * @returns {boolean}
   */
  isBlockStart(ctx) {
    if (ctx.pos >= ctx.tokens.length || ctx.tokens[ctx.pos].type === `EOF`) return true;
    if (ctx.tokens[ctx.pos].type === `NEWLINE`) return true;

    const t = ctx.tokens[ctx.pos].type;

    // Heading
    if (t === `HASH`) return true;

    // Code fence (three or more backticks)
    if (
      t === `BACKTICK` &&
      this.lookType(ctx, 1) === `BACKTICK` &&
      this.lookType(ctx, 2) === `BACKTICK`
    )
      return true;

    if (this.isMathBlockStart(ctx)) return true;

    if (this.tocLineCount(ctx) > 0) return true;

    // Blockquote
    if (t === `GT`) return true;

    // List items
    if (this.isUnorderedListStart(ctx)) return true;
    if (this.isOrderedListStart(ctx)) return true;

    // Horizontal rule
    if (this.isHorizontalRule(ctx)) return true;

    // HTML block
    if (t === `LT` && this.isHtmlBlockStart(ctx)) return true;

    // Table
    if (t === `PIPE`) return true;

    return false;
  }
}

export const parser = new DFAParser();
