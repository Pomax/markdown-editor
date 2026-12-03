/**
 * @fileoverview The CSS editor in the Edit Style window: a CodeMirror
 * editor with line numbers and CSS highlighting, which formats the CSS on
 * every edit but an undo or a redo, and sends it to the backend, which
 * passes it on to the document's page.  The backend reaches it through
 * `window.cssEditor`.
 */

import { css } from '@codemirror/lang-css';
import { defaultKeymap, history, historyKeymap, redo, selectAll, undo } from '@codemirror/commands';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { formatCss } from './format-css.js';
import { trackMetaKey } from '../../editor/handlers/keyboard-handler.js';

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
 * @property {(withShiftZ: boolean) => void} setRedoWithShiftZ - Sets whether Shift+Z redoes, rather than Y.
 */

const { invoke } = /** @type {any} */ (window).__TAURI_INTERNALS__;

/**
 * The id of the CSS the editor was last given.
 */
let loadId = 0;

/**
 * Whether Shift+Z redoes, rather than Y.
 */
let redoWithShiftZ = true;

trackMetaKey(window);

/**
 * Gives the letter of a shortcut the case that CodeMirror looks it up by: a
 * capital with Shift held, and lower case without.
 */
window.addEventListener(
  `keydown`,
  (event) => {
    const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
    if (!(altKey || ctrlKey || metaKey) || !/^[a-z]$/i.test(key)) return;
    const value = shiftKey ? key.toUpperCase() : key.toLowerCase();
    Object.defineProperty(event, `key`, { value });
  },
  true,
);

/**
 * Holds the redo key, so that it can follow the setting.
 */
const redoKey = new Compartment();

/**
 * The redo key that the setting chose, Ctrl+Shift+Z or Ctrl+Y, with Cmd for
 * Ctrl on macOS. A shifted letter is named by its capital.
 * @param {boolean} withShiftZ
 */
function redoKeymap(withShiftZ) {
  // `Mod-Z`, with a capital Z, is Ctrl+Shift+Z: CodeMirror's key names are case-sensitive, and
  // the keydown listener above gives a letter typed with Shift held as its capital. `Mod-z`,
  // with a small z, is Ctrl+Z, which `historyKeymap` binds to undo.
  return keymap.of([{ key: withShiftZ ? `Mod-Z` : `Mod-y`, run: redo, preventDefault: true }]);
}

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
    view.setState(EditorState.create({ doc: text, extensions: extensions() }));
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
  setRedoWithShiftZ: (withShiftZ) => {
    redoWithShiftZ = withShiftZ;
    view.dispatch({ effects: redoKey.reconfigure(redoKeymap(withShiftZ)) });
  },
};

/**
 * The editor's extensions, with the redo key that the setting chose in place
 * of the redo keys of `historyKeymap`.
 */
function extensions() {
  return [
    highlightSpecialChars(),
    history(),
    drawSelection(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    redoKey.of(redoKeymap(redoWithShiftZ)),
    keymap.of([...defaultKeymap, ...historyKeymap.filter((binding) => binding.run !== redo)]),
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
}

const view = new EditorView({
  parent: document.body,
  state: EditorState.create({ extensions: extensions() }),
});

/** @type {any} */ (window).cssEditor = cssEditor;

const shown = await invoke(`style_editor_ready`);
cssEditor.setRedoWithShiftZ(shown.redoWithShiftZ);
cssEditor.load(shown.css, shown.id);
cssEditor.focus();
