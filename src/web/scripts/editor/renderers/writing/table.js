/**
 * @fileoverview Tables for the writing view: the HTML table a markdown
 * table node is rendered as.
 */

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
  const lines = content.split(`\n`).filter((line) => line.trim());

  for (let i = 0; i < lines.length; i++) {
    // Skip separator line (must contain at least one dash)
    if (/^[\s|:-]+$/.test(lines[i]) && lines[i].includes(`-`)) continue;

    const row = document.createElement(`tr`);
    const cells = lines[i].split(`|`).filter((_, idx, arr) => idx > 0 && idx < arr.length - 1);

    for (const cellContent of cells) {
      const cell = document.createElement(i === 0 ? `th` : `td`);
      renderInlineString(editor, cellContent.trim(), cell);
      row.appendChild(cell);
    }

    if (i === 0) {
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
