/**
 * @fileoverview Tables for the writing view: the HTML table a markdown
 * table node is rendered as.
 */

import { SyntaxNode } from '../../../../../parser/syntax-node.js';
import { renderInlineString } from './inline.js';

/**
 * Renders a table node.
 * @param {Editor} editor
 * @param {SyntaxNode} node
 * @param {HTMLElement} element
 * @returns {HTMLElement}
 */
export function renderTable(editor, node, element) {
  parseTableToHTML(editor, node.content, /** @type {HTMLTableElement} */ (element));
  return element;
}

/**
 * Parses markdown table content into an HTML table.
 * @param {Editor} editor
 * @param {string} content - The table content
 * @param {HTMLTableElement} table - The table to fill
 * @returns {HTMLTableElement}
 */
function parseTableToHTML(editor, content, table) {
  for (const { head, cells } of SyntaxNode.tableRows(content)) {
    const row = document.createElement(`tr`);

    for (const cellContent of cells) {
      const cell = document.createElement(head ? `th` : `td`);
      renderInlineString(editor, cellContent, cell);
      row.appendChild(cell);
    }

    if (head) {
      const thead = document.createElement(`thead`);
      thead.appendChild(row);
      table.appendChild(thead);
    } else {
      let tbody = table.querySelector(`tbody`);
      if (!tbody) {
        tbody = document.createElement(`tbody`);
        table.appendChild(tbody);
      }
      tbody.appendChild(row);
    }
  }

  return table;
}
