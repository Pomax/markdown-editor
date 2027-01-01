/**
 * @fileoverview Clipboard operations: cut, copy, pasting image data, and
 * the helper that extracts raw markdown from the current selection.
 */

/// <reference path="../../../../types.d.ts" />

/**
 * Regex that matches an opening HTML inline tag: `<tag>` or `<tag attr="…">`.
 * Captures the tag name in group 1.
 * @type {RegExp}
 */
const HTML_OPEN_RE = /<([a-z][a-z0-9]*)\b[^>]*>/gi;

/**
 * Regex that matches a closing HTML inline tag: `</tag>`.
 * Captures the tag name in group 1.
 * @type {RegExp}
 */
const HTML_CLOSE_RE = /<\/([a-z][a-z0-9]*)\s*>/gi;

import { decodeCharacterReferences } from '../../../../parser/inline-tokenizer.js';
import {
  INLINE_CONTENT_TYPES,
  SyntaxNode,
  separatorBetween,
} from '../../../../parser/syntax-node.js';
import { applyTextareaEdit, getLineRange } from '../formatters/source-formatter.js';
import { ClipboardHandlerData } from '../types.js';

const { pageToBackendBridge } = window;

/**
 * The text a paste of image data puts in a document that is not on disk.
 * @type {string}
 */
const NOT_ON_DISK = `you can only paste images into documents that exist on disk`;

/**
 * The alt text a pasted image is given.
 * @type {string}
 */
const PASTED_ALT = `alt text here`;

/**
 * The blockquotes a node is inside, outermost first.
 * @param {SyntaxNode} node
 * @returns {SyntaxNode[]}
 */
function enclosingQuotes(node) {
  /** @type {SyntaxNode[]} */
  const quotes = [];
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === `blockquote`) quotes.unshift(parent);
  }
  return quotes;
}

/**
 * The number of blockquotes that two nodes are both inside.
 * @param {SyntaxNode} a
 * @param {SyntaxNode} b
 * @returns {number}
 */
function sharedQuoteDepth(a, b) {
  const quotesA = enclosingQuotes(a);
  const quotesB = enclosingQuotes(b);
  let depth = 0;
  while (depth < quotesA.length && depth < quotesB.length && quotesA[depth] === quotesB[depth]) {
    depth++;
  }
  return depth;
}

/**
 * Handles clipboard operations (cut, copy, paste of image data) for the
 * editor.
 */
export class ClipboardHandler extends ClipboardHandlerData {
  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    super();
    this.editor = editor;
  }

  /**
   * Returns the markdown text for the current selection range.
   *
   * Resolves start / end positions to the parse tree,
   * trims the first and last nodes' content to the selection boundaries,
   * repairs any HTML inline tags that were sliced open, and wraps every
   * node in its block-level markdown prefix so that the clipboard text
   * is valid markdown.  Character references in inline content and table
   * cells are decoded, as the writing view shows them.
   *
   * @returns {string} The markdown text of the selection, or empty string.
   */
  getSelectedMarkdown() {
    this.editor.syncCursorFromDOM();
    if (!this.editor.treeRange || !this.editor.syntaxTree) return ``;

    return this.getSelectedMarkdownWriting();
  }

  /**
   * Writing-view copy: produces valid markdown for the selected region
   * by trimming start/end node content, repairing sliced HTML inline
   * tags, and re-applying block-level prefixes.
   * @returns {string}
   */
  getSelectedMarkdownWriting() {
    const { startNodeId, startOffset, endNodeId, endOffset } = /** @type {TreeRange} */ (
      this.editor.treeRange
    );
    const tree = /** @type {SyntaxTree} */ (this.editor.syntaxTree);

    const startNode = tree.findNodeById(startNodeId);
    const endNode = tree.findNodeById(endNodeId);
    if (!startNode || !endNode) return ``;

    // Same node — trim content, fix tags, apply prefix.
    if (startNodeId === endNodeId) {
      const slice = startNode.content.substring(startOffset, endOffset);
      const fixed = ClipboardHandler.fixHtmlTags(slice);
      const markdown =
        startNode.type === `list-item`
          ? fixed
          : ClipboardHandler.nodeToPartialMarkdown(startNode, fixed);
      return SyntaxNode.quoteMarkdown(
        this.asShown(startNode, markdown),
        enclosingQuotes(startNode).length,
      );
    }

    // Cross-node: walk all block nodes in document order.
    const nodes = this.editor.getNodesInRange(startNodeId, endNodeId);
    if (nodes.length === 0) return ``;

    const parts = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      let markdown;
      if (node.id === startNodeId) {
        // First node: take from startOffset to end of content.
        const slice = node.content.substring(startOffset);
        markdown = ClipboardHandler.nodeToPartialMarkdown(
          node,
          ClipboardHandler.fixHtmlTags(slice),
        );
      } else if (node.id === endNodeId) {
        // Last node: take from start of content to endOffset.
        const slice = node.content.substring(0, endOffset);
        markdown = ClipboardHandler.nodeToPartialMarkdown(
          node,
          ClipboardHandler.fixHtmlTags(slice),
        );
      } else {
        // Intermediate node: full markdown.
        markdown = node.toMarkdown();
      }
      // The blank line between two blocks is inside the quotes they share.
      if (i > 0) {
        const previous = nodes[i - 1];
        parts.push(
          separatorBetween(previous, node) === `\n`
            ? `\n`
            : `\n${SyntaxNode.quoteMarkdown(``, sharedQuoteDepth(previous, node))}\n`,
        );
      }
      parts.push(
        SyntaxNode.quoteMarkdown(this.asShown(node, markdown), enclosingQuotes(node).length),
      );
    }
    return parts.join(``);
  }

  /**
   * A block's markdown with its character references decoded when the
   * writing view shows them decoded: in inline content and table cells.
   * @param {SyntaxNode} node
   * @param {string} markdown
   * @returns {string}
   */
  asShown(node, markdown) {
    const decoded = INLINE_CONTENT_TYPES.has(node.type) || node.type === `table`;
    return decoded ? decodeCharacterReferences(markdown) : markdown;
  }

  /**
   * Wraps a (possibly trimmed) content string in the block-level
   * markdown prefix / suffix that `node.toMarkdown()` would normally
   * produce, but using `content` instead of `node.content`.
   *
   * @param {SyntaxNode} node
   * @param {string} content — trimmed / repaired content
   * @returns {string}
   */
  static nodeToPartialMarkdown(node, content) {
    switch (node.type) {
      case `heading1`:
        return `# ${content}`;
      case `heading2`:
        return `## ${content}`;
      case `heading3`:
        return `### ${content}`;
      case `heading4`:
        return `#### ${content}`;
      case `heading5`:
        return `##### ${content}`;
      case `heading6`:
        return `###### ${content}`;
      case `paragraph`:
        return content;
      case `blockquote`:
        return content
          .split(`\n`)
          .map((line) => `> ${line}`)
          .join(`\n`);
      case `code-block`: {
        const lang = node.attributes.language || ``;
        const fence = `\``.repeat(node.fenceCount);
        return `${fence}${lang}\n${content}\n${fence}`;
      }
      case `list-item`: {
        const indent = `  `.repeat(node.attributes.indent || 0);
        const marker = node.attributes.ordered ? `1. ` : `- `;
        const checkbox =
          typeof node.attributes.checked === `boolean`
            ? node.attributes.checked
              ? `[x] `
              : `[ ] `
            : ``;
        return `${indent}${marker}${checkbox}${content}`;
      }
      case `horizontal-rule`:
        return `---`;
      case `table`:
        return content;
      default:
        return content;
    }
  }

  /**
   * Repairs HTML inline tags that were sliced open at the boundaries
   * of a substring.  Walks the string left-to-right, tracking a stack
   * of open tags.  After the walk:
   *
   * - Any tags left on the stack (opened but never closed inside the
   *   slice) get their closing tags appended.
   * - Any closing tags encountered before their opener (the opener was
   *   before the slice start) get their opening tags prepended.
   *
   * Markdown formatting (`**`, `*`, `~~`, `` ` ``) is left alone — it
   * is handled naturally because trimming a raw content substring
   * preserves the delimiters that fall inside the selection.
   *
   * @param {string} slice — a raw substring of a node's content
   * @returns {string}
   */
  static fixHtmlTags(slice) {
    /** @type {string[]} */
    const openStack = [];
    /** @type {string[]} */
    const unmatchedCloses = [];

    // Collect all open and close tags sorted by position.
    /** @type {{ tag: string, kind: 'open' | 'close', index: number }[]} */
    const positioned = [];

    HTML_OPEN_RE.lastIndex = 0;
    for (let m = HTML_OPEN_RE.exec(slice); m !== null; m = HTML_OPEN_RE.exec(slice)) {
      positioned.push({ tag: m[1].toLowerCase(), kind: `open`, index: m.index });
    }
    HTML_CLOSE_RE.lastIndex = 0;
    for (let m = HTML_CLOSE_RE.exec(slice); m !== null; m = HTML_CLOSE_RE.exec(slice)) {
      positioned.push({ tag: m[1].toLowerCase(), kind: `close`, index: m.index });
    }
    positioned.sort((a, b) => a.index - b.index);

    for (const { tag, kind } of positioned) {
      if (kind === `open`) {
        openStack.push(tag);
      } else {
        // Try to match against the most recent open of the same tag.
        const idx = openStack.lastIndexOf(tag);
        if (idx !== -1) {
          openStack.splice(idx, 1);
        } else {
          // No matching opener in the slice → opener was before
          // the slice boundary.
          unmatchedCloses.push(tag);
        }
      }
    }

    // Prepend missing openers (in the order the closers appeared).
    const prefix = unmatchedCloses.map((t) => `<${t}>`).join(``);
    // Append missing closers (innermost first → reverse the stack).
    const suffix = openStack
      .reverse()
      .map((t) => `</${t}>`)
      .join(``);

    return `${prefix}${slice}${suffix}`;
  }

  /**
   * Handles the `cut` event by writing the selected markdown to the
   * clipboard.  The actual DOM/tree mutation is handled by
   * `handleBeforeInput` for the `deleteByCut` input type.  With nothing
   * selected, the line the caret is on is cut instead.
   * @param {ClipboardEvent} event
   */
  handleCut(event) {
    if (this.editor.viewMode === `source`) {
      this.cutSourceLine(event);
      return;
    }

    this.editor.syncCursorFromDOM();
    if (!this.editor.treeRange) {
      this.cutWritingLine(event);
      return;
    }

    event.preventDefault();
    const markdown = this.getSelectedMarkdown();
    if (event.clipboardData) {
      event.clipboardData.setData(`text/plain`, markdown);
    }
    // After this event, the browser fires beforeinput with inputType
    // 'deleteByCut', which we intercept to delete through the tree.
    // However, since we preventDefault'd the cut, no beforeinput fires.
    // Do the deletion here directly.
    const rangeResult = this.editor.rangeOperations.deleteSelectedRange();
    if (rangeResult) {
      this.editor.recordAndRender(rangeResult.before, rangeResult.hints);
    }
  }

  /**
   * Cuts the line the caret is on in the source view, when nothing is
   * selected: the line and its line break are removed, and the clipboard
   * gets the line followed by a line break.  The last line takes the line
   * break before it with it.
   * @param {ClipboardEvent} event
   */
  cutSourceLine(event) {
    const textarea = this.editor.sourceRendererV2.textarea;
    if (!textarea) return;
    const { value, selectionStart, selectionEnd } = textarea;
    if (selectionStart !== selectionEnd || value === ``) return;

    event.preventDefault();
    const { lineStart, lineEnd } = getLineRange(value, selectionStart);
    event.clipboardData?.setData(`text/plain`, `${value.substring(lineStart, lineEnd)}\n`);
    const removeStart = lineEnd < value.length ? lineStart : Math.max(0, lineStart - 1);
    const removeEnd = Math.min(value.length, lineEnd + 1);
    applyTextareaEdit(textarea, removeStart, removeEnd, ``, removeStart, removeStart);
  }

  /**
   * Cuts the line the caret is on in the writing view, when nothing is
   * selected.  A block of one line is removed, and the clipboard gets its
   * markdown followed by a line break.  In a block of several lines, such
   * as a code block, only the caret's line is removed, and the clipboard
   * gets that line followed by a line break.  Nothing is cut in a table.
   * @param {ClipboardEvent} event
   */
  cutWritingLine(event) {
    const tree = this.editor.syntaxTree;
    const node = this.editor.getCurrentBlockNode();
    const cursor = tree?.treeCursor;
    if (!tree || !node || !cursor || node.isContainer() || node.type === `table`) return;

    event.preventDefault();
    const { content } = node;
    const { lineStart, lineEnd } = getLineRange(content, cursor.offset);
    const isWholeBlock = lineStart === 0 && lineEnd === content.length;
    const line = isWholeBlock
      ? SyntaxNode.quoteMarkdown(
          this.asShown(node, node.toMarkdown()),
          enclosingQuotes(node).length,
        )
      : content.substring(lineStart, lineEnd);

    this.editor.treeRange = {
      startNodeId: node.id,
      startOffset: lineEnd < content.length ? lineStart : Math.max(0, lineStart - 1),
      endNodeId: node.id,
      endOffset: Math.min(content.length, lineEnd + 1),
    };
    const rangeResult = this.editor.rangeOperations.deleteSelectedRange();
    if (!rangeResult) return;
    this.editor.editOperations.cleanupEmptyNodeAfterDelete(rangeResult);
    if (tree.toMarkdown() === rangeResult.before) return;

    event.clipboardData?.setData(`text/plain`, `${line}\n`);
    this.editor.recordAndRender(rangeResult.before, rangeResult.hints);
  }

  /**
   * Handles the `copy` event by writing the selected markdown to the
   * clipboard instead of the browser's default rendered-text copy.
   * @param {ClipboardEvent} event
   */
  handleCopy(event) {
    if (this.editor.viewMode === `source`) return;

    this.editor.syncCursorFromDOM();
    if (!this.editor.treeRange) return; // nothing selected — let browser handle

    event.preventDefault();
    const markdown = this.getSelectedMarkdown();
    if (event.clipboardData) {
      event.clipboardData.setData(`text/plain`, markdown);
    }
  }

  /**
   * Handles the `paste` event when the clipboard holds image data: writes
   * it to a new `<uuid4>.png` file in the document's folder and puts the
   * image at the cursor, with its alt text selected in the source view, and
   * with the image button clicked on it in the writing view.  Clipboard
   * data that also holds text pastes nothing, and a document that is not
   * on disk gets a line of text in place of the image. A paste event that
   * carries no files and no text, which is what WebKitGTK sends for image
   * data, has the backend write the clipboard's image instead. WebKitGTK
   * lists no types for any paste, so the text is what tells the two apart.
   * @param {ClipboardEvent} event
   */
  async handlePaste(event) {
    const data = event.clipboardData;
    if (!data) return;
    const image = Array.from(data.files).find((file) => file.type.startsWith(`image/`));
    const text = data.getData(`text/plain`);
    if (!image && (data.types.length > 0 || text || data.getData(`text/html`))) return;
    event.preventDefault();
    if (text) return;

    const documentPath = this.editor.currentFilePath;
    const name = `${crypto.randomUUID()}.png`;
    if (!image) {
      const result = await pageToBackendBridge.pasteClipboardImage(documentPath ?? ``, name);
      if (!result.image) return;
      if (!documentPath) {
        await this.insertPasted(NOT_ON_DISK, NOT_ON_DISK.length, NOT_ON_DISK.length);
        return;
      }
      if (!result.success) return;
    } else {
      if (!documentPath) {
        await this.insertPasted(NOT_ON_DISK, NOT_ON_DISK.length, NOT_ON_DISK.length);
        return;
      }
      const png = image.type === `image/png` ? image : await ClipboardHandler.toPng(image);
      const bytes = Array.from(new Uint8Array(await png.arrayBuffer()));
      const result = await pageToBackendBridge.pasteImage(documentPath, name, bytes);
      if (!result.success) return;
    }

    await this.insertPasted(`![${PASTED_ALT}](./${name})`, 2, 2 + PASTED_ALT.length);
    if (this.editor.viewMode === `writing`) {
      /** @type {HTMLElement | null} */ (
        document.querySelector(`[data-button-id="image"]`)
      )?.click();
    }
  }

  /**
   * Puts pasted text at the cursor: in the source view with the part from
   * `selectStart` to `selectEnd` selected, and in the writing view with the
   * cursor after it.
   * @param {string} text
   * @param {number} selectStart
   * @param {number} selectEnd
   */
  async insertPasted(text, selectStart, selectEnd) {
    if (this.editor.viewMode === `source`) {
      const textarea = this.editor.sourceRendererV2.textarea;
      if (!textarea) return;
      const { selectionStart, selectionEnd } = textarea;
      applyTextareaEdit(
        textarea,
        selectionStart,
        selectionEnd,
        text,
        selectionStart + selectStart,
        selectionStart + selectEnd,
      );
      return;
    }
    this.editor.promotePhantomParagraph();
    await this.editor.editOperations.insertTextAtCursor(text);
  }

  /**
   * Image data of a type other than PNG, as PNG data.
   * @param {Blob} image
   * @returns {Promise<Blob>}
   */
  static async toPng(image) {
    const bitmap = await createImageBitmap(image);
    const canvas = document.createElement(`canvas`);
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext(`2d`)?.drawImage(bitmap, 0, 0);
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error(`no PNG data`))),
        `image/png`,
      ),
    );
  }
}
