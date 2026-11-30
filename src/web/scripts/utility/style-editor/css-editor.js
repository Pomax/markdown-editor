/**
 * @fileoverview The CSS editor in the Edit Style dialog's frame: a
 * CodeMirror editor with line numbers and CSS highlighting, which formats
 * the CSS on every edit but an undo or a redo.  The dialog reaches it
 * through `window.cssEditor`.
 */

import { css } from '@codemirror/lang-css';
import { redo, selectAll, undo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { minimalSetup } from 'codemirror';
import { formatCss } from './format-css.js';

/**
 * What the dialog uses the editor through.
 * @typedef {object} CssEditor
 * @property {() => string} value - The CSS.
 * @property {(css: string) => void} setValue - Shows other CSS, with the caret at its start and no undo history.
 * @property {(anchor: number, head?: number) => void} select - Selects from `anchor` to `head`.
 * @property {() => [number, number]} selection - The anchor and head of the selection.
 * @property {() => void} focus - Gives the editor the keyboard focus.
 * @property {() => void} undo - Undoes the last edit.
 * @property {() => void} redo - Redoes the last undone edit.
 * @property {() => void} selectAll - Selects all of the CSS.
 * @property {(css: string) => void} onChange - Called with the CSS after every edit.
 */

/**
 * Formats the CSS after an edit that types, pastes, cuts or deletes text,
 * in the same transaction, keeping the caret at the same text.
 */
const formatOnEdit = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged) return transaction;
  if (!transaction.isUserEvent(`input`) && !transaction.isUserEvent(`delete`)) return transaction;
  const before = transaction.newDoc.toString();
  const { text, caret } = formatCss(before, transaction.newSelection.main.head);
  if (text === before) return transaction;
  let start = 0;
  while (start < before.length && before[start] === text[start]) start++;
  let end = before.length;
  let formattedEnd = text.length;
  while (end > start && formattedEnd > start && before[end - 1] === text[formattedEnd - 1]) {
    end--;
    formattedEnd--;
  }
  return [
    transaction,
    {
      changes: { from: start, to: end, insert: text.slice(start, formattedEnd) },
      selection: EditorSelection.cursor(caret),
      sequential: true,
    },
  ];
});

/** @type {CssEditor} */
const cssEditor = {
  value: () => view.state.doc.toString(),
  setValue: (text) => view.setState(EditorState.create({ doc: text, extensions })),
  select: (anchor, head = anchor) => {
    view.dispatch({ selection: EditorSelection.single(anchor, head) });
  },
  selection: () => [view.state.selection.main.anchor, view.state.selection.main.head],
  focus: () => view.focus(),
  undo: () => {
    undo(view);
  },
  redo: () => {
    redo(view);
  },
  selectAll: () => {
    selectAll(view);
  },
  onChange: () => {},
};

const extensions = [
  minimalSetup,
  lineNumbers(),
  css(),
  formatOnEdit,
  EditorView.updateListener.of((update) => {
    if (update.docChanged) cssEditor.onChange(update.state.doc.toString());
  }),
  EditorView.theme({
    '&': { height: `100%`, fontSize: `var(--font-size-md)` },
    '.cm-scroller': { fontFamily: `var(--font-family-mono)` },
  }),
];

const view = new EditorView({ parent: document.body, state: EditorState.create({ extensions }) });

/** @type {any} */ (window).cssEditor = cssEditor;
