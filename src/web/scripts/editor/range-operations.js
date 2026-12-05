/**
 * @fileoverview Range (selection) operations: deleting a selected range
 * and handling Ctrl+A (select all within context).
 */

/// <reference path="../../../types.d.ts" />

import { SyntaxNode } from '../../../parsers/old/syntax-node.js';
import { endOfOwnContent, getContentElement } from './managers/cursor-manager.js';
import { RangeOperationsData } from './types.js';

/**
 * Handles selection-range operations on the syntax tree.
 */
export class RangeOperations extends RangeOperationsData {
  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    super();
    this.editor = editor;
  }

  /**
   * Resets the select-all cycling level. Call this whenever the cursor
   * moves, content changes, or any non-select-all action occurs.
   */
  resetSelectAllLevel() {
    this.selectAllLevel = 0;
    this.selectAllNode = undefined;
  }

  /**
   * Returns an ordered flat list of leaf nodes within the given sibling
   * list, optionally restricted to the range between `startId` and `endId`.
   * Both endpoints are inclusive.  Only considers nodes at the same
   * nesting level (siblings).
   *
   * @param {SyntaxNode[]} siblings
   * @param {string} startId
   * @param {string} endId
   * @returns {SyntaxNode[]}
   */
  getNodesBetween(siblings, startId, endId) {
    const result = [];
    let collecting = false;
    for (const node of siblings) {
      if (node.id === startId) {
        collecting = true;
      }
      if (collecting) {
        result.push(node);
      }
      if (node.id === endId) {
        break;
      }
    }
    return result;
  }

  /**
   * Deletes the currently selected range (stored in `editor.treeRange`)
   * from the syntax tree.  Handles same-node and cross-node selections.
   *
   * After deletion the cursor is placed at the join point and
   * `editor.treeRange` is cleared.
   *
   * @returns {{ before: string, hints: { updated?: string[], added?: string[], removed?: string[] } } | undefined}
   *     The markdown snapshot before the edit and render hints, or undefined
   *     if there was no range to delete.
   */
  deleteSelectedRange() {
    if (!this.editor.treeRange || !this.editor.syntaxTree) return undefined;

    const { startNodeId, startOffset, endNodeId, endOffset } = this.editor.treeRange;
    const startNode = this.editor.syntaxTree.findNodeById(startNodeId);
    const endNode = this.editor.syntaxTree.findNodeById(endNodeId);
    if (!startNode || !endNode) return undefined;

    const before = this.editor.syntaxTree.toMarkdown();

    if (startNodeId === endNodeId) {
      const left = startNode.content.substring(0, startOffset);
      const right = startNode.content.substring(endOffset);
      startNode.content = left + right;
      this.editor.syntaxTree.treeCursor = {
        nodeId: startNode.id,
        offset: startOffset,
      };
      this.editor.treeRange = undefined;
      return { before, hints: { updated: [startNode.id] } };
    }

    // Both nodes must share the same parent (sibling list).
    const siblings = this.editor.getSiblings(startNode);
    const startIdx = siblings.indexOf(startNode);
    const endIdx = siblings.indexOf(endNode);

    // Safety: if nodes are not in the same sibling list, bail.
    if (startIdx === -1 || endIdx === -1) return undefined;

    // Ensure correct ordering (startIdx should be < endIdx).
    // The DOM selection direction is always start < end in document
    // order, so this should hold, but guard just in case.
    const [firstIdx, firstNode, firstOffset, lastIdx, lastNode, lastOffset] =
      startIdx <= endIdx
        ? [startIdx, startNode, startOffset, endIdx, endNode, endOffset]
        : [endIdx, endNode, endOffset, startIdx, startNode, startOffset];

    // Trim the first node: keep content before the selection start.
    const leftContent = firstNode.content.substring(0, firstOffset);

    // Trim the last node: keep content after the selection end.
    const rightContent = lastNode.content.substring(lastOffset);

    // Merge: first node gets left + right content
    firstNode.content = leftContent + rightContent;

    // Collect IDs of intermediate and end nodes to remove.
    /** @type {string[]} */
    const removedIds = [];
    for (let i = firstIdx + 1; i <= lastIdx; i++) {
      removedIds.push(siblings[i].id);
      siblings[i].parent = undefined;
    }
    // Remove them from the siblings array.
    siblings.splice(firstIdx + 1, lastIdx - firstIdx);

    this.editor.syntaxTree.treeCursor = {
      nodeId: firstNode.id,
      offset: firstOffset,
    };
    this.editor.treeRange = undefined;
    return { before, hints: { updated: [firstNode.id], removed: removedIds } };
  }

  /**
   * Handles Ctrl+A: the first press selects the current node's content,
   * and each further press selects the next block up from that node, as
   * listed by `selectionLevels`, ending at the entire document.
   *
   * The cycling level resets whenever the cursor moves or an edit occurs.
   */
  handleSelectAll() {
    this.editor.syncCursorFromDOM();
    const node = this.selectAllNode ?? this.editor.getCurrentBlockNode();
    if (!node) return;

    this.selectAllNode = node;
    const levels = this.selectionLevels(node);
    this.selectAllLevel = Math.min(this.selectAllLevel + 1, levels.length);

    if (this.selectAllLevel === 1) {
      this.selectNode(node);
      return;
    }
    const [first, last] = levels[this.selectAllLevel - 1];
    this.selectNodeRange(first, last);
  }

  /**
   * Returns the selections that repeated Ctrl+A presses step through,
   * each as its first and last node: the node itself, then for a list
   * item each item above it at a lower indent together with its
   * sub-items, then its whole list, then each container it sits in, then
   * its section, from the closest heading above it down to the last block
   * before the next heading, then the entire document.  A selection of
   * the same nodes as the one before it is left out.  The first press in a table cell selects only
   * that cell, so its entry holds no nodes and nothing matches it.
   * @param {SyntaxNode} node
   * @returns {SyntaxNode[][]}
   */
  selectionLevels(node) {
    /** @type {SyntaxNode[][]} */
    const levels = [this.tableCellOf(node) ? [] : [node, node]];

    /**
     * @param {SyntaxNode} first
     * @param {SyntaxNode} last
     */
    const add = (first, last) => {
      const [previousFirst, previousLast] = levels[levels.length - 1];
      if (first !== previousFirst || last !== previousLast) levels.push([first, last]);
    };

    if (node.type === `list-item`) {
      const run = this.editor.getContiguousListRun(this.editor.getSiblings(node), node);
      const indentOf = (/** @type {SyntaxNode} */ item) => item.attributes.indent || 0;
      let index = run.indexOf(node);
      while (index >= 0) {
        const indent = indentOf(run[index]);
        let end = index;
        while (end + 1 < run.length && indentOf(run[end + 1]) > indent) end++;
        add(run[index], run[end]);
        while (index >= 0 && indentOf(run[index]) >= indent) index--;
      }
      add(run[0], run[run.length - 1]);
    }

    for (let parent = node.parent; parent?.isContainer(); parent = parent.parent) {
      add(parent.firstLeaf(), parent.lastLeaf());
    }

    const blocks = this.editor.syntaxTree?.children ?? [];
    if (blocks.length === 0) return levels;
    const documentFirst = blocks[0].firstLeaf();
    const documentLast = blocks[blocks.length - 1].lastLeaf();

    const leaves = this.editor.getNodesInRange(documentFirst.id, documentLast.id);
    const previous = levels[levels.length - 1];
    const [first, last] = previous.length > 0 ? previous : [node, node];
    let start = leaves.indexOf(first);
    let end = leaves.indexOf(last);
    if (start >= 0 && end >= 0) {
      const isHeading = (/** @type {SyntaxNode} */ leaf) => leaf.type.startsWith(`heading`);
      while (start > 0 && !isHeading(leaves[start])) start--;
      while (end + 1 < leaves.length && !isHeading(leaves[end + 1])) end++;
      add(leaves[start], leaves[end]);
    }

    add(documentFirst, documentLast);
    return levels;
  }

  /**
   * Returns the table cell that the first Ctrl+A press selects on its
   * own: the cursor's cell, when the node is a table in writing view.
   * @param {SyntaxNode} node
   * @returns {{ row: number, col: number } | undefined}
   */
  tableCellOf(node) {
    if (node.type !== `table` || this.editor.viewMode !== `writing`) return undefined;
    const row = this.editor.syntaxTree?.treeCursor?.cellRow;
    const col = this.editor.syntaxTree?.treeCursor?.cellCol;
    if (row === undefined || col === undefined) return undefined;
    return { row, col };
  }

  /**
   * Selects the content of a single node (level 1).
   * For table cells in writing mode, selects only the cell content.
   * @param {SyntaxNode} node
   */
  selectNode(node) {
    const cell = this.tableCellOf(node);
    if (cell) {
      const cellText = this.editor.tableManager.getTableCellText(node, cell.row, cell.col);
      const nodeEl = this.editor.container.querySelector(`[data-node-id="${node.id}"]`);
      if (nodeEl) {
        this.editor.tableManager.placeTableCellCursor(
          /** @type {HTMLElement} */ (nodeEl),
          cell.row,
          cell.col,
          0,
        );
        const sel = window.getSelection();
        if (sel && cellText.length > 0) {
          const range = sel.getRangeAt(0);
          const contentEl = range.startContainer.parentElement?.closest(`td, th`);
          if (contentEl) {
            const domRange = document.createRange();
            domRange.selectNodeContents(contentEl);
            sel.removeAllRanges();
            sel.addRange(domRange);
          }
        }
      }
      this.editor.syncCursorFromDOM();
      return;
    }

    // For all other block-level nodes, select the entire node content.
    const nodeEl = this.editor.container.querySelector(`[data-node-id="${node.id}"]`);
    if (!nodeEl) return;

    const contentEl = getContentElement(nodeEl);
    const sel = window.getSelection();
    if (!sel) return;

    const end = endOfOwnContent(contentEl);
    const domRange = document.createRange();
    domRange.setStart(contentEl, 0);
    domRange.setEnd(end.node, end.offset);
    sel.removeAllRanges();
    sel.addRange(domRange);

    this.editor.syncCursorFromDOM();
  }

  /**
   * Sets a DOM selection spanning from the start of `firstNode` to
   * the end of `lastNode`, then syncs back to tree coordinates.
   * @param {SyntaxNode} firstNode
   * @param {SyntaxNode} lastNode
   */
  selectNodeRange(firstNode, lastNode) {
    const firstEl = this.editor.container.querySelector(`[data-node-id="${firstNode.id}"]`);
    const lastEl = this.editor.container.querySelector(`[data-node-id="${lastNode.id}"]`);
    if (!firstEl || !lastEl) return;

    const firstContent = getContentElement(firstEl);
    const lastContent = getContentElement(lastEl);

    const sel = window.getSelection();
    if (!sel) return;

    const end = endOfOwnContent(lastContent);
    const domRange = document.createRange();
    domRange.setStart(firstContent, 0);
    domRange.setEnd(end.node, end.offset);
    sel.removeAllRanges();
    sel.addRange(domRange);

    this.editor.syncCursorFromDOM();
  }
}
