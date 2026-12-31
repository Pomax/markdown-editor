/// <reference path="../../../../types.d.ts" />

/**
 * Handles the Backspace key.
 * @param {EditOperations} ops
 */
export async function handleBackspace(ops) {
  ops.editor.syncCursorFromDOM();

  // If there is a non-collapsed selection, delete the entire range
  // instead of a single character.
  if (ops.editor.treeRange) {
    const rangeResult = ops.editor.rangeOperations.deleteSelectedRange();
    if (rangeResult) {
      ops.cleanupEmptyNodeAfterDelete(rangeResult);
      ops.editor.recordAndRender(rangeResult.before, rangeResult.hints);
      return;
    }
  }

  const node = ops.editor.getCurrentBlockNode();
  if (!node || !ops.editor.syntaxTree || !ops.editor.syntaxTree.treeCursor) return;

  // Containers are structural (writing view).
  if (node.isContainer()) return;

  // Table cell backspace
  if (
    node.type === `table` &&
    ops.editor.syntaxTree.treeCursor.cellRow !== undefined &&
    ops.editor.syntaxTree.treeCursor.cellCol !== undefined
  ) {
    const { cellRow, cellCol, offset } = ops.editor.syntaxTree.treeCursor;
    if (offset > 0) {
      const before = ops.editor.syntaxTree.toMarkdown();
      const cellText = ops.editor.tableManager.getTableCellText(node, cellRow, cellCol);
      const left = cellText.substring(0, offset - 1);
      const right = cellText.substring(offset);
      ops.editor.tableManager.setTableCellText(node, cellRow, cellCol, left + right);
      ops.editor.syntaxTree.treeCursor = {
        nodeId: node.id,
        offset: left.length,
        cellRow,
        cellCol,
      };
      ops.editor.recordAndRender(before, { updated: [node.id] });
    }
    // At offset 0 — no-op (don't merge cells or break table)
    return;
  }

  const before = ops.editor.syntaxTree.toMarkdown();
  /** @type {{ updated?: string[], added?: string[], removed?: string[] } | undefined} */
  let renderHints = { updated: [node.id] };

  if (ops.editor.syntaxTree.treeCursor.offset > 0) {
    // Delete one character before the cursor inside this node's content
    const left = node.content.substring(0, ops.editor.syntaxTree.treeCursor.offset - 1);
    const right = node.content.substring(ops.editor.syntaxTree.treeCursor.offset);
    const newContent = left + right;
    const oldPrefixLen = ops.editor.getPrefixLength(node);

    // Code-block content is raw code — skip re-parsing.
    if (node.isRawBlock()) {
      node.content = newContent;
      ops.editor.syntaxTree.treeCursor = {
        nodeId: node.id,
        offset: left.length,
      };
      ops.editor.recordAndRender(before, { updated: [node.id] });
      return;
    }

    if (await ops.replaceEditedToc(node, newContent, left.length)) {
      ops.editor.recordAndRender(before);
      return;
    }

    // Re-parse to detect type changes
    const previousAttributes = node.attributes;
    const fullLine = ops.editor.buildMarkdownLine(node.type, newContent, node.attributes);
    const parsed = await ops.editor.reparseLine(fullLine);

    // A line that starts with `> ` becomes a quote around what follows.
    if (parsed?.type === `blockquote` && fullLine.startsWith(`> `)) {
      await ops.replaceWithQuote(node, fullLine, oldPrefixLen + left.length);
      ops.editor.recordAndRender(before);
      return;
    }

    if (parsed && parsed.type !== `blockquote`) {
      node.type = parsed.type;
      node.content = parsed.content;
      node.attributes = parsed.attributes;
    } else {
      node.content = newContent;
    }

    ops.keepLayoutAttributes(node, previousAttributes);

    const absorbed = ops.absorbKramdownLine(node);
    if (absorbed) {
      ops.editor.recordAndRender(before, absorbed);
      return;
    }

    // Backspace removes one character before the cursor, so the
    // absolute position moves back by one (left is already trimmed).
    const absPos = oldPrefixLen + left.length;
    const newPrefixLen = ops.editor.getPrefixLength(node);
    ops.editor.syntaxTree.treeCursor = {
      nodeId: node.id,
      offset: Math.max(0, absPos - newPrefixLen),
    };
  } else {
    // Cursor is at the start of the node.

    // Code-block at offset 0: there is nothing before it to merge
    // into while still preserving the code-block structure, so this
    // is a no-op (consistent with html-block boundary behaviour).
    // With empty content, convert to paragraph.
    if (node.isRawBlock()) {
      if (node.content === ``) {
        node.type = `paragraph`;
        node.content = ``;
        node.attributes = {};
        ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
        ops.editor.recordAndRender(before, { updated: [node.id] });
        return;
      }
    }

    // At the start of a block, an empty paragraph or list item above it,
    // or above the quote or html block it is the first block of, is empty
    // space, which is removed, keeping this block.  Any other block above
    // gets the text of a heading, or of a list item with content, joined
    // to it, as a paragraph's is.
    const blockSiblings = ops.editor.getSiblings(node);
    const above = blockSiblings[blockSiblings.indexOf(node) - 1];
    let outer = node;
    while (outer.parent && ops.editor.getSiblings(outer)[0] === outer) {
      outer = outer.parent;
    }
    const outerSiblings = ops.editor.getSiblings(outer);
    const empty = outerSiblings[outerSiblings.indexOf(outer) - 1];
    const emptyAbove =
      empty !== undefined &&
      (empty.type === `paragraph` || empty.type === `list-item`) &&
      empty.content === ``;
    const joinsUp =
      above !== undefined &&
      (node.type.startsWith(`heading`) || (node.type === `list-item` && node.content !== ``));

    if (emptyAbove) {
      outerSiblings.splice(outerSiblings.indexOf(empty), 1);
      empty.parent = undefined;
      ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
      renderHints = { updated: [node.id], removed: [empty.id] };
    } else if (!joinsUp && node.type !== `paragraph` && node.content === ``) {
      // If this is a heading (or blockquote, list-item, etc.) with an
      // empty content, convert it back to an empty paragraph.
      node.type = `paragraph`;
      node.content = ``;
      node.attributes = {};
      ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
    } else if (!joinsUp && node.type !== `paragraph` && node.type !== `toc`) {
      // Non-paragraph with content and cursor at start: demote to paragraph,
      // keeping the content.  A table of contents block is its text, so it
      // joins the block above as a paragraph does.
      node.type = `paragraph`;
      node.attributes = {};
      ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
    } else {
      // Merge with the previous node (if any)
      const siblings = ops.editor.getSiblings(node);
      const idx = siblings.indexOf(node);
      if (idx === 0 && node.parent?.type === `blockquote`) {
        // The first block of a quote moves out of the quote.
        ops.editor.liftOutOfQuote(node);
        ops.editor.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
        renderHints = undefined;
      } else if (idx > 0) {
        const prev = siblings[idx - 1];

        if (prev.isContainer()) {
          // Previous sibling is a container: in writing view, merge
          // into the last block inside it.
          const lastChild = prev.lastLeaf();
          const lastChildLen = lastChild.content.length;
          lastChild.content += node.content;
          siblings.splice(idx, 1);
          node.parent = undefined;
          ops.editor.syntaxTree.treeCursor = {
            nodeId: lastChild.id,
            offset: lastChildLen,
          };
          renderHints = { updated: [lastChild.id], removed: [node.id] };
        } else {
          const prevLen = prev.content.length;
          prev.content += node.content;
          siblings.splice(idx, 1);
          node.parent = undefined;
          ops.editor.syntaxTree.treeCursor = {
            nodeId: prev.id,
            offset: prevLen,
          };
          renderHints = { updated: [prev.id], removed: [node.id] };
        }
      }
      // If idx === 0 there is nothing to merge into — do nothing.
    }
  }

  ops.editor.recordAndRender(before, renderHints);
}
