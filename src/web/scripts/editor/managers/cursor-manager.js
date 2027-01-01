/**
 * @fileoverview Manages the cursor: mapping between DOM selections and
 * tree coordinates, and placing the DOM caret from tree coordinates.
 */

/// <reference path="../../../../types.d.ts" />

import { rawOffsetToRenderedOffset, renderedOffsetToRawOffset } from '../offset-mapping.js';
import { isListElement } from '../renderers/writing/lists.js';
import { CursorManagerData } from '../types.js';

/**
 * @param {Node} node
 * @returns {number}
 */
function filterOwnText(node) {
  if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
  if (isListElement(/** @type {Element} */ (node))) return NodeFilter.FILTER_REJECT;
  return NodeFilter.FILTER_SKIP;
}

/**
 * Returns the element that holds a block's own editable content.
 * @param {Element} nodeElement - The element with `data-node-id`
 * @returns {Element}
 */
export function getContentElement(nodeElement) {
  return nodeElement.querySelector(`:scope > .md-content`) ?? nodeElement;
}

/**
 * Creates a walker over the text nodes of a block's own content, in
 * document order, skipping nested lists.
 * @param {Node} contentEl
 * @returns {TreeWalker}
 */
export function createOwnTextWalker(contentEl) {
  return document.createTreeWalker(
    contentEl,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    filterOwnText,
  );
}

/**
 * Returns the DOM position at the end of a block's own content: after
 * its last own text node, or, without text, before its first nested
 * list (or at its end when there is none).
 * @param {Element} contentEl
 * @returns {{ node: Node, offset: number }}
 */
export function endOfOwnContent(contentEl) {
  const walker = createOwnTextWalker(contentEl);
  /** @type {Node | undefined} */
  let last;
  let node = walker.nextNode();
  while (node) {
    last = node;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.textContent?.length ?? 0 };

  const children = contentEl.childNodes;
  let index = 0;
  while (index < children.length) {
    const child = children[index];
    if (child.nodeType === Node.ELEMENT_NODE && isListElement(/** @type {Element} */ (child))) {
      break;
    }
    index++;
  }
  return { node: contentEl, offset: index };
}

/**
 * Manages cursor synchronization between the DOM and the syntax tree.
 */
export class CursorManager extends CursorManagerData {
  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    super();
    this.editor = editor;
  }

  /**
   * Updates the tree cursor by reading the current DOM selection and mapping
   * it back to a (nodeId, offset) pair.  This is the **only** place where we
   * read positional information from the DOM — and it only updates the cursor,
   * never content.
   *
   * When the selection is non-collapsed, also populates `editor.treeRange`
   * with start/end tree coordinates.  When collapsed, clears `treeRange`
   * **only if `preserveRange` is false** (the default).
   *
   * Callers that know the collapse was NOT caused by an in-editor
   * interaction (e.g. a toolbar button click collapsing the DOM
   * selection) should pass `{ preserveRange: true }` so the tree's
   * selection survives.
   *
   * @param {{ preserveRange?: boolean }} [options]
   */
  syncCursorFromDOM({ preserveRange = false } = {}) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);

    // Map the start (anchor) position to tree coordinates.
    const startInfo = this.mapDOMPositionToTree(range.startContainer, range.startOffset);
    if (!startInfo) return;

    if (this.editor.syntaxTree) this.editor.syntaxTree.treeCursor = startInfo.cursor;

    // If the selection is collapsed there is no range.
    if (selection.isCollapsed) {
      if (!preserveRange) this.editor.treeRange = undefined;
      return;
    }

    // Map the end (focus) position to tree coordinates.
    const endInfo = this.mapDOMPositionToTree(range.endContainer, range.endOffset);
    if (!endInfo) {
      if (!preserveRange) this.editor.treeRange = undefined;
      return;
    }

    this.editor.treeRange = {
      startNodeId: startInfo.cursor.blockNodeId ?? startInfo.cursor.nodeId,
      startOffset: startInfo.cursor.offset,
      endNodeId: endInfo.cursor.blockNodeId ?? endInfo.cursor.nodeId,
      endOffset: endInfo.cursor.offset,
    };
  }

  /**
   * Maps a DOM position (node + offset) to tree coordinates by walking up
   * to the nearest element with a `data-node-id` attribute.
   *
   * In writing mode, inline formatting elements (bold, italic, etc.)
   * also carry `data-node-id`.  When the cursor is inside one of those,
   * the returned cursor records the inline node id while computing the
   * offset relative to the enclosing block-level element.
   *
   * @param {Node} domNode - The DOM node the position is in
   * @param {number} domOffset - The offset within `domNode`
   * @returns {{ cursor: TreeCursor } | undefined}
   */
  mapDOMPositionToTree(domNode, domOffset) {
    /** @type {string | undefined} */
    let inlineNodeId;

    /** @type {Node | undefined} */
    let el = domNode;
    while (el && el !== this.editor.container) {
      if (el.nodeType === Node.ELEMENT_NODE) {
        const htmlEl = /** @type {HTMLElement} */ (el);
        const nodeId = htmlEl.dataset?.nodeId;
        if (nodeId) {
          const node = this.editor.syntaxTree?.findNodeById(nodeId);

          // If this is an inline node (bold, italic, etc.),
          // record its id and keep walking to find the block parent.
          if (node?.isInlineNode()) {
            if (!inlineNodeId) inlineNodeId = nodeId;
            el = el.parentNode ?? undefined;
            continue;
          }

          // Check if the cursor is inside a table cell
          if (node?.type === `table` && this.editor.viewMode === `writing`) {
            const pos = this.editor.tableManager.computeTableCellPosition(
              htmlEl,
              domNode,
              domOffset,
            );
            return {
              cursor: {
                nodeId: inlineNodeId ?? nodeId,
                blockNodeId: nodeId,
                offset: pos.offset,
                cellRow: pos.cellRow,
                cellCol: pos.cellCol,
              },
            };
          }

          const offset = this.computeOffsetInContent(htmlEl, domNode, domOffset);

          /** @type {TreeCursor} */
          const cursor = {
            nodeId: inlineNodeId ?? nodeId,
            blockNodeId: nodeId,
            offset,
          };
          return { cursor };
        }
      }
      el = el.parentNode ?? undefined;
    }
    return undefined;
  }

  /**
   * Computes the character offset inside the *content* portion of a node
   * element (i.e. inside `.md-content`).
   *
   * @param {HTMLElement} nodeElement  - The element with `data-node-id`
   * @param {Node}        cursorNode  - The DOM node the browser cursor is in
   * @param {number}      cursorOffset - The offset inside `cursorNode`
   * @returns {number}
   */
  computeOffsetInContent(nodeElement, cursorNode, cursorOffset) {
    // Determine which sub-element holds the editable content
    const contentEl = getContentElement(nodeElement);

    if (!contentEl.contains(cursorNode)) {
      return 0;
    }

    // Walk the text nodes inside the content element and sum up lengths
    // until we reach the cursor node.
    const walker = createOwnTextWalker(contentEl);
    let offset = 0;
    let node = walker.nextNode();

    // If there are no text nodes (e.g. the element only contains a <br>),
    // the content is empty so the offset is 0.
    if (!node) {
      return 0;
    }

    while (node) {
      if (node === cursorNode) {
        const renderedOff = offset + cursorOffset;
        const afterFmt =
          this.isOutsideFormatting(cursorNode, contentEl) ||
          this.isAtEndOfLink(cursorNode, cursorOffset, contentEl);
        return this.toRawOffset(nodeElement, renderedOff, afterFmt);
      }
      offset += node.textContent?.length ?? 0;
      node = walker.nextNode();
    }

    // cursorNode was not a text node inside the content element — this
    // happens when the DOM range targets an element container directly
    // (e.g. after selectNodeContents).  In that case `cursorOffset` is a
    // child-node index, not a character offset.  Sum what the children
    // before the target index show to compute the character offset.
    if (cursorNode.nodeType === Node.ELEMENT_NODE) {
      const children = cursorNode.childNodes;
      let charOffset = 0;
      for (let i = 0; i < cursorOffset && i < children.length; i++) {
        const child = children[i];
        if (child.nodeType === Node.ELEMENT_NODE && isListElement(/** @type {Element} */ (child))) {
          continue;
        }
        charOffset += this.shownLength(child);
      }
      // Clamp to the total shown length in case cursorOffset >= child count.
      const total = this.shownLength(cursorNode);
      const renderedOff = Math.min(charOffset, total);
      return this.toRawOffset(nodeElement, renderedOff);
    }

    // Fallback: clamp to content length.
    const renderedOff = Math.min(cursorOffset, offset);
    return this.toRawOffset(nodeElement, renderedOff);
  }

  /**
   * The length of what a DOM node shows, as the offset mapping counts it:
   * its text, and one for each markdown image in it.
   * @param {Node} node
   * @returns {number}
   */
  shownLength(node) {
    const text = node.textContent?.length ?? 0;
    if (!(node instanceof Element)) return text;
    const images = node.matches(`img`) ? [node] : [...node.querySelectorAll(`img`)];
    const shown = images.filter(
      (img) =>
        this.editor.syntaxTree?.findNodeById(img.getAttribute(`data-node-id`) ?? ``)?.type ===
        `inline-image`,
    );
    return text + shown.length;
  }

  /**
   * Converts a rendered (DOM) offset back to a raw (markdown) offset.
   *
   * When {@link afterFormatting} is true the cursor sits outside all
   * inline formatting wrappers in the DOM, so at an exact boundary
   * the raw offset must advance past any invisible closing delimiters
   * to avoid the cursor being placed *inside* the formatted range on
   * the next keystroke.
   *
   * @param {HTMLElement} nodeElement - The element with `data-node-id`
   * @param {number} renderedOffset - The offset in rendered text
   * @param {boolean} [afterFormatting] - True when the cursor is not
   *   inside any inline formatting element in the DOM.
   * @returns {number}
   */
  toRawOffset(nodeElement, renderedOffset, afterFormatting = false) {
    if (this.editor.viewMode !== `writing`) return renderedOffset;
    const nodeId = nodeElement.dataset?.nodeId;
    if (!nodeId) return renderedOffset;
    const syntaxNode = this.editor.syntaxTree?.findNodeById(nodeId);
    if (!syntaxNode) return renderedOffset;
    if (!this.hasInlineFormatting(syntaxNode.type)) return renderedOffset;

    let rawOffset = renderedOffsetToRawOffset(syntaxNode.content, renderedOffset);

    // Forward-affinity: advance past any invisible closing delimiters
    // that map to the same rendered offset.  This ensures the cursor
    // ends up *after* the formatted run in the raw markdown.
    if (afterFormatting) {
      const content = syntaxNode.content;
      while (rawOffset < content.length) {
        const next = rawOffsetToRenderedOffset(content, rawOffset + 1);
        if (next === rawOffsetToRenderedOffset(content, rawOffset)) {
          rawOffset++;
        } else {
          break;
        }
      }
    }

    return rawOffset;
  }

  /**
   * Returns whether a node type renders inline formatting via
   * `renderInlineContent` / `renderInlineParts` and therefore needs
   * offset mapping between raw markdown and rendered DOM text.
   * @param {string} type
   * @returns {boolean}
   */
  hasInlineFormatting(type) {
    switch (type) {
      case `paragraph`:
      case `heading1`:
      case `heading2`:
      case `heading3`:
      case `heading4`:
      case `heading5`:
      case `heading6`:
      case `list-item`:
        return true;
      default:
        return false;
    }
  }

  /**
   * A range with its offsets converted between markdown and the text shown
   * for it, in the blocks that render inline formatting.
   * @param {TreeRange} range
   * @param {(content: string, offset: number) => number} convert
   * @returns {TreeRange}
   */
  convertRange(range, convert) {
    const converted = (/** @type {string} */ nodeId, /** @type {number} */ offset) => {
      const node = this.editor.syntaxTree?.findNodeById(nodeId);
      return node && this.hasInlineFormatting(node.type) ? convert(node.content, offset) : offset;
    };
    return {
      ...range,
      startOffset: converted(range.startNodeId, range.startOffset),
      endOffset: converted(range.endNodeId, range.endOffset),
    };
  }

  /**
   * Places the DOM cursor at the position described by `editor.syntaxTree.treeCursor`.
   * Always resolves to the block-level DOM element for cursor placement,
   * since the offset is relative to the block node's raw content.
   */
  placeCursor() {
    if (!this.editor.syntaxTree?.treeCursor) return;

    const blockId =
      this.editor.syntaxTree.treeCursor.blockNodeId ?? this.editor.syntaxTree.treeCursor.nodeId;

    /** @type {Element | undefined} */
    const nodeElement =
      this.editor.container.querySelector(`[data-node-id="${blockId}"]`) ?? undefined;
    if (!nodeElement) return;

    // Table cell cursor placement
    if (
      this.editor.viewMode === `writing` &&
      this.editor.syntaxTree.treeCursor.cellRow !== undefined &&
      this.editor.syntaxTree.treeCursor.cellCol !== undefined
    ) {
      this.editor.tableManager.placeTableCellCursor(
        /** @type {HTMLElement} */ (nodeElement),
        this.editor.syntaxTree.treeCursor.cellRow,
        this.editor.syntaxTree.treeCursor.cellCol,
        this.editor.syntaxTree.treeCursor.offset,
      );
      return;
    }

    const contentEl = getContentElement(nodeElement);

    // In writing mode the DOM shows rendered text (no markdown syntax),
    // so we must convert the raw tree offset to a rendered offset.
    // Only applies to node types that render inline formatting (paragraph,
    // heading, list-item).  Other types (table, code-block,
    // horizontal-rule) don't use inline markup rendering.
    let cursorOffset = this.editor.syntaxTree.treeCursor.offset;
    if (this.editor.viewMode === `writing`) {
      const node = this.editor.getCurrentBlockNode();
      if (node && this.hasInlineFormatting(node.type)) {
        cursorOffset = rawOffsetToRenderedOffset(node.content, cursorOffset);
      }
    }

    const walker = createOwnTextWalker(contentEl);
    let remaining = cursorOffset;
    let textNode = walker.nextNode();
    let placed = false;

    while (textNode) {
      const len = textNode.textContent?.length ?? 0;
      // Use strict < so that when remaining === len the cursor
      // advances past the current text node.  This gives "forward
      // affinity": after a closing delimiter the cursor lands *after*
      // the formatting element rather than at the end of the text
      // node *inside* it: at the start of the text that follows the
      // element, or in the empty text node after it when no text
      // follows.
      if (remaining < len || (remaining === 0 && len === 0)) {
        const next = len === 0 ? textNode.nextSibling : null;
        const target = next instanceof Text && next.length > 0 ? next : textNode;
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.setStart(target, remaining);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        placed = true;
        break;
      }
      remaining -= len;
      textNode = walker.nextNode();
    }

    if (!placed) {
      const sel = window.getSelection();
      if (sel) {
        const end = endOfOwnContent(contentEl);
        const range = document.createRange();
        range.setStart(end.node, end.offset);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }

  /**
   * Rebuilds the DOM selection from `editor.treeRange`.
   * Called after a view-mode switch or any operation that destroys and
   * re-creates the DOM so the user's non-collapsed selection survives.
   * Falls back to {@link placeCursor} when there is no `treeRange`.
   */
  placeSelection() {
    if (!this.editor.treeRange) {
      this.placeCursor();
      return;
    }

    const { startNodeId, startOffset, endNodeId, endOffset } = this.editor.treeRange;

    const startPos = this.resolveOffsetInDOM(startNodeId, startOffset);
    const endPos = this.resolveOffsetInDOM(endNodeId, endOffset);

    if (!startPos || !endPos) {
      // If either endpoint can't be resolved, fall back to cursor.
      this.placeCursor();
      return;
    }

    const sel = window.getSelection();
    if (!sel) return;

    const range = document.createRange();
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  /**
   * Resolves a tree-coordinate (nodeId + character offset) to a DOM
   * position (text node + offset within that text node).
   *
   * @param {string} nodeId
   * @param {number} offset
   * @returns {{ node: Node, offset: number } | undefined}
   */
  resolveOffsetInDOM(nodeId, offset) {
    const nodeElement = this.editor.container.querySelector(`[data-node-id="${nodeId}"]`);
    if (!nodeElement) return undefined;

    const contentEl = getContentElement(nodeElement);

    // Convert raw tree offset to rendered offset in writing mode.
    let cursorOffset = offset;
    if (this.editor.viewMode === `writing`) {
      const node = this.editor.syntaxTree?.findNodeById(nodeId);
      if (node && this.hasInlineFormatting(node.type)) {
        cursorOffset = rawOffsetToRenderedOffset(node.content, cursorOffset);
      }
    }

    const walker = createOwnTextWalker(contentEl);
    let remaining = cursorOffset;
    let textNode = walker.nextNode();

    while (textNode) {
      const len = textNode.textContent?.length ?? 0;
      if (remaining < len || (remaining === 0 && len === 0)) {
        return { node: textNode, offset: remaining };
      }
      remaining -= len;
      textNode = walker.nextNode();
    }

    return endOfOwnContent(contentEl);
  }

  /** @type {Set<string>} */
  static FORMATTING_TAGS = new Set([
    `EM`,
    `STRONG`,
    `DEL`,
    `A`,
    `CODE`,
    `SUB`,
    `SUP`,
    `MARK`,
    `U`,
    `B`,
    `I`,
    `S`,
  ]);

  /**
   * Whether a node is the anchor a heading holds its content in, which is
   * the heading's link to itself and no formatting of its content.
   * @param {Node} node
   * @returns {boolean}
   */
  isHeadingLink(node) {
    return node instanceof Element && node.classList.contains(`md-heading-link`);
  }

  /**
   * Returns true when {@link node} is NOT inside any inline formatting
   * wrapper element (em, strong, del, etc.) between itself and
   * {@link contentEl}.  Used to determine forward-affinity when mapping
   * a DOM position back to a raw offset.
   *
   * @param {Node} node
   * @param {Node} contentEl
   * @returns {boolean}
   */
  isOutsideFormatting(node, contentEl) {
    /** @type {Node|null} */
    let el = node.parentNode;
    while (el && el !== contentEl) {
      if (
        el.nodeType === Node.ELEMENT_NODE &&
        CursorManager.FORMATTING_TAGS.has(/** @type {Element} */ (el).tagName) &&
        !this.isHeadingLink(el)
      ) {
        return false;
      }
      el = el.parentNode;
    }
    return el === contentEl;
  }

  /**
   * Returns true when the caret at {@link offset} in {@link node} sits at
   * the end of the text of a link inside {@link contentEl}.
   *
   * @param {Node} node
   * @param {number} offset
   * @param {Node} contentEl
   * @returns {boolean}
   */
  isAtEndOfLink(node, offset, contentEl) {
    /** @type {Node|null} */
    let el = node.parentNode;
    while (el && el !== contentEl && (el.nodeName !== `A` || this.isHeadingLink(el))) {
      el = el.parentNode;
    }
    if (!el || el === contentEl) return false;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(el, el.childNodes.length);
    return range.toString() === ``;
  }
}
