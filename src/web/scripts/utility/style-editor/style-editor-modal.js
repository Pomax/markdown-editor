/**
 * @fileoverview The Edit Style dialog: a frame holding a CSS editor with
 * the CSS of the document's style element, formatted when the dialog
 * opens, which applies to the document as it is typed.
 */

import { BaseModal } from '../modal/base-modal.js';
import { formatCss } from './format-css.js';

/**
 * The page of the dialog's frame, which holds the CSS editor.
 */
const EDITOR_PAGE = new URL(`../../../style-editor.html`, import.meta.url).href;

/**
 * A dialog that leaves the document usable, with a CSS editor of its own
 * for the document's CSS.
 */
export class StyleEditorModal extends BaseModal {
  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    super();
    /** @type {Editor} */
    this.editor = editor;
    /** @type {Promise<void> | undefined} */
    this.ready = undefined;
    document.addEventListener(`editor:renderComplete`, () => this.refresh());
    document.addEventListener(`edit:selectAll`, (event) => {
      if (!this.hasFocus()) return;
      event.preventDefault();
      this.cssEditor().selectAll();
    });
  }

  get prefix() {
    return `style-editor`;
  }

  get ariaLabel() {
    return `Edit Style`;
  }

  getTemplate() {
    return `
            <header class="style-editor-dialog-header">
                <h2>Edit Style</h2>
                <button type="button" class="style-editor-dialog-close" aria-label="Close">&times;</button>
            </header>
            <iframe class="style-editor-frame" title="CSS"></iframe>
        `;
  }

  afterBuild() {
    const frame = this.frame();
    this.ready = new Promise((resolve) => {
      frame.addEventListener(`load`, () => resolve(), { once: true });
    });
    frame.src = EDITOR_PAGE;
  }

  populateFields() {
    this.load();
  }

  /**
   * Puts the document's CSS, formatted, in the CSS editor, with the caret
   * at its start, and the formatted CSS in the document.
   */
  load() {
    const css = formatCss(this.editor.documentStyle()).text;
    this.cssEditor().setValue(css);
    this.editor.setDocumentStyle(css);
  }

  /**
   * Whether the CSS editor has the keyboard focus.
   * @returns {boolean}
   */
  hasFocus() {
    return !!this.dialog?.open && document.activeElement === this.frame();
  }

  /**
   * Undoes the last edit in the CSS editor.
   */
  undo() {
    this.cssEditor().undo();
  }

  /**
   * Redoes the last undone edit in the CSS editor.
   */
  redo() {
    this.cssEditor().redo();
  }

  getFocusTarget() {
    return this.frame();
  }

  submit() {
    this.closeWithResult(undefined);
  }

  /**
   * Opens the dialog without blocking the document, with the keyboard
   * focus in the CSS editor.
   */
  async show() {
    this.build();
    await this.ready;
    this.cssEditor().onChange = (css) => this.editor.setDocumentStyle(css);
    this.open(undefined, { modal: false });
    this.cssEditor().focus();
  }

  /**
   * Shows the CSS of the document the editor holds, when the dialog is
   * open and shows other CSS.
   */
  refresh() {
    if (!this.dialog?.open) return;
    if (this.cssEditor().value() !== this.editor.documentStyle()) this.load();
  }

  /**
   * Closes the dialog when it is open.
   */
  close() {
    if (this.dialog?.open) this.cancel();
  }

  /**
   * Closes the dialog when it is open, and opens it when it is closed.
   */
  toggle() {
    if (this.dialog?.open) this.close();
    else this.show();
  }

  /**
   * The dialog's frame.
   * @returns {HTMLIFrameElement}
   */
  frame() {
    return /** @type {HTMLIFrameElement} */ (this.dialog?.querySelector(`.style-editor-frame`));
  }

  /**
   * The CSS editor in the dialog's frame.
   * @returns {import('./css-editor.js').CssEditor}
   */
  cssEditor() {
    return /** @type {any} */ (this.frame().contentWindow).cssEditor;
  }
}
