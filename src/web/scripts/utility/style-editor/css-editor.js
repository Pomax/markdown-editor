/**
 * @fileoverview The CSS editor in the Edit Style window: a CodeMirror
 * editor with line numbers and CSS highlighting, which formats the CSS on
 * every edit but an undo or a redo, and sends it to the backend, which
 * passes it on to the document's page.  The backend reaches it through
 * `window.cssEditor`.
 */

import { css } from '@codemirror/lang-css';
import { redo, selectAll, undo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { minimalSetup } from 'codemirror';
import { formatCss } from './format-css.js';

/**
 * What the backend and the tests use the editor through.
 * @typedef {object} CssEditor
 * @property {() => string} value - The CSS.
 * @property {(css: string, id: number) => void} load - Shows other CSS, with the caret at its start and no undo history; edits to it are sent with its id.
 * @property {(anchor: number, head?: number) => void} select - Selects from `anchor` to `head`.
 * @property {() => [number, number]} selection - The anchor and head of the selection.
 * @property {() => void} focus - Gives the editor the keyboard focus.
 * @property {() => void} undo - Undoes the last edit.
 * @property {() => void} redo - Redoes the last undone edit.
 * @property {() => void} selectAll - Selects all of the CSS.
 */

const { invoke } = /** @type {any} */ (window).__TAURI_INTERNALS__;

/**
 * The id of the CSS the editor was last given.
 */
let loadId = 0;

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
  load: (text, id) => {
    loadId = id;
    view.setState(EditorState.create({ doc: text, extensions }));
  },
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
};

const extensions = [
  minimalSetup,
  lineNumbers(),
  css(),
  formatOnEdit,
  EditorView.updateListener.of((update) => {
    if (!update.docChanged) return;
    invoke(`style_editor_changed`, { css: update.state.doc.toString(), id: loadId });
  }),
  EditorView.theme({
    '&': { height: `100%`, fontSize: `var(--font-size-md)` },
    '.cm-scroller': { fontFamily: `var(--font-family-mono)` },
  }),
];

const view = new EditorView({ parent: document.body, state: EditorState.create({ extensions }) });

/** @type {any} */ (window).cssEditor = cssEditor;

const shown = await invoke(`style_editor_ready`);
cssEditor.load(shown.css, shown.id);
cssEditor.focus();
