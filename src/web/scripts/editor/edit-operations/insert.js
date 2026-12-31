/// <reference path="../../../../types.d.ts" />

import { decodeHTMLEntity, tokenizeInline } from '../../../../parser/inline-tokenizer.js';

/**
 * The text left of the cursor and the text to insert there. Where a typed
 * `;` completes an HTML entity, these are the text before the entity and
 * the text the entity stands for.
 * @param {string} left - The content before the cursor
 * @param {string} text - The text being inserted
 * @param {string} right - The content after the cursor
 * @returns {{ left: string, text: string }}
 */
export function withCompletedEntity(left, text, right) {
  if (text !== `;`) return { left, text };
  // Text after a backtick that has no closing backtick yet is inline code
  // that is still being typed.
  if (left.split(`\``).length % 2 === 0) return { left, text };
  const end = left.length + 1;
  let position = 0;
  for (const token of tokenizeInline(left + text + right)) {
    position += token.raw.length;
    if (position < end) continue;
    if (position > end || token.type !== `html-entity`) break;
    return {
      left: left.slice(0, end - token.raw.length),
      text: decodeHTMLEntity(token.raw),
    };
  }
  return { left, text };
}

/**
 * Inserts text at the current tree cursor position, re-parses the affected
 * line to detect type changes (e.g. `# ` → heading), and re-renders.
 * @param {EditOperations} ops
 * @param {string} text
 */
export async function insertTextAtCursor(ops, text) {
  ops.editor.syncCursorFromDOM();

  // If there is a non-collapsed selection, delete it first so the
  // typed text replaces the selection.
  /** @type {string | undefined} */
  let rangeDeleteBefore;
  /** @type {string[]} */
  let rangeRemovedIds = [];
  if (ops.editor.treeRange) {
    const rangeResult = ops.editor.rangeOperations.deleteSelectedRange();
    if (rangeResult) {
      rangeDeleteBefore = rangeResult.before;
      rangeRemovedIds = rangeResult.hints.removed ?? [];
      if (!text) {
        ops.editor.recordAndRender(rangeResult.before, rangeResult.hints);
        return;
      }
      // Fall through — treeCursor is at the join point and we
      // will insert the text there.  Use the pre-deletion
      // snapshot for the undo entry.
    }
  }

  const node = ops.editor.getCurrentBlockNode();
  if (!node || !ops.editor.syntaxTree || !ops.editor.syntaxTree.treeCursor) return;

  // Containers are structural (writing view).
  if (node.isContainer()) return;

  const before = rangeDeleteBefore ?? ops.editor.syntaxTree.toMarkdown();

  if (
    node.type === `table` &&
    ops.editor.syntaxTree.treeCursor.cellRow !== undefined &&
    ops.editor.syntaxTree.treeCursor.cellCol !== undefined
  ) {
    const { cellRow, cellCol, offset } = ops.editor.syntaxTree.treeCursor;
    const cellText = ops.editor.tableManager.getTableCellText(node, cellRow, cellCol);
    const right = cellText.substring(offset);
    const { left, text: inserted } = withCompletedEntity(
      cellText.substring(0, offset),
      text,
      right,
    );
    ops.editor.tableManager.setTableCellText(node, cellRow, cellCol, left + inserted + right);
    ops.editor.syntaxTree.treeCursor = {
      nodeId: node.id,
      offset: left.length + inserted.length,
      cellRow,
      cellCol,
    };
    ops.editor.recordAndRender(before, { updated: [node.id] });
    return;
  }

  const oldType = node.type;
  const oldPrefixLen = ops.editor.getPrefixLength(node);

  // Insert the text into the node's content at the cursor offset
  let left = node.content.substring(0, ops.editor.syntaxTree.treeCursor.offset);
  const right = node.content.substring(ops.editor.syntaxTree.treeCursor.offset);
  if (!node.isRawBlock()) ({ left, text } = withCompletedEntity(left, text, right));
  const newContent = left + text + right;

  // Code-block content is raw code, not markdown — skip re-parsing
  // to avoid misidentifying code lines as headings, lists, etc.
  if (node.isRawBlock()) {
    node.content = newContent;
    ops.editor.syntaxTree.treeCursor = {
      nodeId: node.id,
      offset: left.length + text.length,
    };
    ops.editor.recordAndRender(before, { updated: [node.id] });
    return;
  }

  if (await ops.replaceEditedToc(node, newContent, left.length + text.length)) {
    ops.editor.recordAndRender(before);
    return;
  }

  // When the inserted text contains newlines, we must rebuild the
  // affected portion of the tree: combine the current node's markdown
  // prefix + left half, the pasted text, and the right half, then
  // re-parse all resulting lines as separate nodes.
  // Normalize Windows \r\n to \n before checking.
  const normalizedText = text.replace(/\r\n/g, `\n`).replace(/\r/g, `\n`);
  if (normalizedText.includes(`\n`)) {
    const mdPrefix = ops.editor
      .buildMarkdownLine(oldType, ``, node.attributes)
      .substring(0, oldPrefixLen);
    const normalizedContent = left + normalizedText + right;
    const combined = mdPrefix + normalizedContent;

    // Parse into nodes via the currently active parser.
    const parsedNodes = await ops.editor.parseMultiLine(combined);

    if (parsedNodes.length === 0) {
      // Edge case: everything was blank lines — empty paragraph
      node.type = `paragraph`;
      node.content = ``;
      node.attributes = {};
      ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
      ops.editor.recordAndRender(before, { updated: [node.id] });
      return;
    }

    // A quote cannot take the current node's place in-place, so the
    // parsed nodes replace it.
    const first = parsedNodes[0];
    if (first.type === `blockquote`) {
      ops.editor.replaceBlock(node, parsedNodes);
      const last = parsedNodes[parsedNodes.length - 1].lastLeaf();
      ops.editor.syntaxTree.treeCursor = { nodeId: last.id, offset: last.content.length };
      ops.editor.recordAndRender(before);
      return;
    }

    // Update the current node in-place with the first parsed result.
    node.type = first.type;
    node.content = first.content;
    node.attributes = first.attributes;

    // Splice remaining parsed nodes as new siblings after the
    // current node.
    const siblings = ops.editor.getSiblings(node);
    const idx = siblings.indexOf(node);
    /** @type {string[]} */
    const addedIds = [];
    for (let j = 1; j < parsedNodes.length; j++) {
      const newNode = parsedNodes[j];
      if (node.parent) newNode.parent = node.parent;
      siblings.splice(idx + j, 0, newNode);
      addedIds.push(newNode.id);
    }

    // Place cursor at the end of the last node's content.
    const lastNode = parsedNodes[parsedNodes.length - 1];
    ops.editor.syntaxTree.treeCursor = {
      nodeId: lastNode.id,
      offset: lastNode.content.length,
    };

    /** @type {{ updated: string[], added?: string[], removed?: string[] }} */
    const hints = { updated: [node.id] };
    if (addedIds.length > 0) hints.added = addedIds;
    if (rangeRemovedIds.length > 0) hints.removed = rangeRemovedIds;
    ops.editor.recordAndRender(before, hints);
    return;
  }

  // Re-parse the full markdown line to detect type changes
  const previousAttributes = node.attributes;
  const fullLine = ops.editor.buildMarkdownLine(node.type, newContent, node.attributes);
  const parsed = await ops.editor.reparseLine(fullLine);

  // A line that starts with `> ` becomes a quote around what follows.
  if (parsed?.type === `blockquote` && fullLine.startsWith(`> `)) {
    await ops.replaceWithQuote(node, fullLine, oldPrefixLen + left.length + text.length);
    ops.editor.recordAndRender(before);
    return;
  }

  if (parsed) {
    // Suppress code-block fence conversion during typing — the
    // fence pattern (```) is converted on Enter instead.
    if (parsed.type === `code-block` && oldType !== `code-block`) {
      node.content = newContent;
    } else if (parsed.type === `blockquote`) {
      // A `>` with no space after it stays text until the space is typed.
      node.content = newContent;
    } else {
      node.type = parsed.type;
      node.content = parsed.content;
      node.attributes = parsed.attributes;
    }
  } else {
    node.content = newContent;
  }

  ops.keepLayoutAttributes(node, previousAttributes);

  const absorbed = ops.absorbKramdownLine(node);
  if (absorbed) {
    absorbed.removed.push(...rangeRemovedIds);
    ops.editor.recordAndRender(before, absorbed);
    return;
  }

  // Compute cursor position: the absolute position in the full
  // markdown line advances by the inserted text length.
  const absPos = oldPrefixLen + left.length + text.length;
  const newPrefixLen = ops.editor.getPrefixLength(node);
  ops.editor.syntaxTree.treeCursor = {
    nodeId: node.id,
    offset: Math.max(0, absPos - newPrefixLen),
  };

  /** @type {{ updated: string[], removed?: string[] }} */
  const hints = { updated: [node.id] };
  if (rangeRemovedIds.length > 0) hints.removed = rangeRemovedIds;
  ops.editor.recordAndRender(before, hints);
}
