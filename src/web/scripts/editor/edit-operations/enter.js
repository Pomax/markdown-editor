/// <reference path="../../../../types.d.ts" />

import { SyntaxNode } from '../../../../parser/syntax-node.js';

/**
 * The text before and after a split of a list item's content, without the
 * line break between them when the split is at one.
 * @param {string} before
 * @param {string} after
 * @returns {[string, string]}
 */
function splitAtLineBreak(before, after) {
  if (after.startsWith(`\n`)) return [before, after.slice(1)];
  if (before.endsWith(`\n`)) return [before.slice(0, -1), after];
  return [before, after];
}

/**
 * Handles the Enter key — splits the current node at the cursor.
 * @param {EditOperations} ops
 */
export function handleEnterKey(ops) {
  ops.editor.syncCursorFromDOM();

  // If there is a non-collapsed selection, delete it first, then
  // split at the resulting cursor position.
  /** @type {string | undefined} */
  let rangeDeleteBefore;
  /** @type {string[]} */
  let rangeRemovedIds = [];
  if (ops.editor.treeRange) {
    const rangeResult = ops.editor.rangeOperations.deleteSelectedRange();
    if (rangeResult) {
      rangeDeleteBefore = rangeResult.before;
      rangeRemovedIds = rangeResult.hints.removed ?? [];
      // Fall through — treeCursor now points at the join point.
    }
  }

  const node = ops.editor.getCurrentBlockNode();
  if (!node || !ops.editor.syntaxTree || !ops.editor.syntaxTree.treeCursor) return;

  // html-block tag lines and containers are not splittable.
  if (node.isContainer()) {
    return;
  }

  // Enter inside a table → move to next row, same column
  if (node.type === `table` && ops.editor.syntaxTree.treeCursor.cellRow !== undefined) {
    const { cellRow, cellCol } = ops.editor.syntaxTree.treeCursor;
    const { totalRows } = ops.editor.tableManager.getTableDimensions(node);
    if (cellRow < totalRows - 1) {
      ops.editor.syntaxTree.treeCursor = {
        nodeId: node.id,
        offset: 0,
        cellRow: cellRow + 1,
        cellCol,
      };
      ops.editor.placeCursor();
    }
    // On last row — no-op
    return;
  }

  const before = rangeDeleteBefore ?? ops.editor.syntaxTree.toMarkdown();

  // Early conversion: ```lang + Enter → code block
  // Walk the content character by character: 3+ backticks, optional
  // word chars (language), nothing else.  Enter supplies the newline.
  if (node.type === `paragraph`) {
    const text = node.content;
    let i = 0;
    while (i < text.length && text[i] === `\``) i++;
    if (i >= 3) {
      let language = ``;
      let valid = true;
      while (i < text.length) {
        const ch = text[i];
        if (/\w/.test(ch)) {
          language += ch;
        } else {
          valid = false;
          break;
        }
        i++;
      }
      if (valid) {
        node.type = `code-block`;
        node.content = ``;
        node.attributes = { language };
        ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
        ops.editor.recordAndRender(before, { updated: [node.id] });
        return;
      }
    }
  }

  // Early conversion: \[ + Enter → math block
  if (node.type === `paragraph` && node.content === `\\[`) {
    node.type = `math-block`;
    node.content = ``;
    node.attributes = {};
    ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
    ops.editor.recordAndRender(before, { updated: [node.id] });
    return;
  }

  // Enter inside a code block or math block → insert newline
  if (node.isRawBlock()) {
    const left = node.content.substring(0, ops.editor.syntaxTree.treeCursor.offset);
    const right = node.content.substring(ops.editor.syntaxTree.treeCursor.offset);
    node.content = `${left}\n${right}`;
    ops.editor.syntaxTree.treeCursor = {
      nodeId: node.id,
      offset: left.length + 1,
    };
    ops.editor.recordAndRender(before, { updated: [node.id] });
    return;
  }

  const contentBefore = node.content.substring(0, ops.editor.syntaxTree.treeCursor.offset);
  const contentAfter = node.content.substring(ops.editor.syntaxTree.treeCursor.offset);

  // Enter inside a list item
  if (node.type === `list-item`) {
    if (contentBefore === `` && contentAfter === ``) {
      // Empty list item → exit list: convert to empty paragraph
      node.type = `paragraph`;
      node.content = ``;
      node.attributes = {};
      ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
      /** @type {{ updated: string[], removed?: string[] }} */
      const listHints = { updated: [node.id] };
      if (rangeRemovedIds.length > 0) listHints.removed = rangeRemovedIds;
      ops.editor.recordAndRender(before, listHints);
      return;
    }

    // Split: current item keeps text before cursor, new item gets text
    // after cursor, without the line break between them when the cursor is
    // at one.  At the start of the item, the new item goes above it, empty,
    // moving the item down.
    const atStart = contentBefore === ``;
    const [itemText, newItemText] = splitAtLineBreak(contentBefore, contentAfter);
    if (!atStart) node.content = itemText;
    /** @type {NodeAttributes} */
    const newAttrs = {
      ordered: node.attributes.ordered,
      indent: node.attributes.indent || 0,
    };
    if (typeof node.attributes.checked === `boolean`) {
      newAttrs.checked = false;
    }
    const newItem = new SyntaxNode(`list-item`, atStart ? `` : newItemText);
    newItem.attributes = newAttrs;
    const siblings = ops.editor.getSiblings(node);
    const idx = siblings.indexOf(node);
    siblings.splice(atStart ? idx : idx + 1, 0, newItem);
    if (node.parent) newItem.parent = node.parent;

    ops.editor.syntaxTree.treeCursor = { nodeId: atStart ? node.id : newItem.id, offset: 0 };
    /** @type {{ updated: string[], added: string[], removed?: string[] }} */
    const listHints = {
      updated: [node.id],
      added: [newItem.id],
    };
    if (rangeRemovedIds.length > 0) listHints.removed = rangeRemovedIds;
    ops.editor.recordAndRender(before, listHints);
    return;
  }

  // Enter at the start of a heading, of a table of contents block, or of a
  // paragraph with content, puts an empty paragraph above it, moving the
  // block down.
  if (
    contentBefore === `` &&
    (node.type.startsWith(`heading`) ||
      node.type === `toc` ||
      (node.type === `paragraph` && node.content !== ``))
  ) {
    const paragraph = new SyntaxNode(`paragraph`, ``);
    const siblings = ops.editor.getSiblings(node);
    siblings.splice(siblings.indexOf(node), 0, paragraph);
    if (node.parent) paragraph.parent = node.parent;
    ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
    /** @type {{ updated: string[], added: string[], removed?: string[] }} */
    const headingHints = { updated: [node.id], added: [paragraph.id] };
    if (rangeRemovedIds.length > 0) headingHints.removed = rangeRemovedIds;
    ops.editor.recordAndRender(before, headingHints);
    return;
  }

  // An empty paragraph in a quote moves out of the quote.
  if (node.type === `paragraph` && node.content === `` && node.parent?.type === `blockquote`) {
    ops.editor.liftOutOfQuote(node);
    ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
    ops.editor.recordAndRender(before);
    return;
  }

  // Current node keeps the text before the cursor
  node.content = contentBefore;

  // If the node was bare text inside an HTML container, splitting it
  // means it is no longer a single bare-text line — clear the flag.
  if (node.attributes?.bareText) {
    node.attributes.bareText = undefined;
  }

  // New node is always a paragraph
  const newNode = new SyntaxNode(`paragraph`, contentAfter);
  const siblings = ops.editor.getSiblings(node);
  const idx = siblings.indexOf(node);
  siblings.splice(idx + 1, 0, newNode);
  if (node.parent) newNode.parent = node.parent;

  ops.editor.syntaxTree.treeCursor = { nodeId: newNode.id, offset: 0 };

  /** @type {{ updated: string[], added: string[], removed?: string[] }} */
  const hints = { updated: [node.id], added: [newNode.id] };
  if (rangeRemovedIds.length > 0) hints.removed = rangeRemovedIds;
  ops.editor.recordAndRender(before, hints);
}
