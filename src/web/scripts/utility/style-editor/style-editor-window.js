/// <reference path="../../../../types.d.ts" />

/**
 * @fileoverview The Edit Style window as the document's page knows it: a
 * window of the app's own, opened by the backend, with a CSS editor for the
 * CSS of the document's style element, formatted when the window opens.
 * The backend passes each edit in it on, and the document takes it over.
 */

import { formatCss } from './format-css.js';

const { pageToBackendBridge } = window;

/**
 * Opens, fills and closes the Edit Style window, and gives the document the
 * CSS typed in it.
 */
export class StyleEditorWindow {
  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    /** @type {Editor} */
    this.editor = editor;
    this.isOpen = false;

    /**
     * The CSS the window shows, as far as this page knows, and the id it
     * was given with, which the window's edits carry.
     */
    this.css = ``;
    this.id = 0;

    /**
     * The document whose CSS the window shows, and the one whose CSS it
     * showed before that.
     * @type {{ current?: SyntaxTree | null, before?: SyntaxTree | null }}
     */
    this.trees = {};

    document.addEventListener(`editor:renderComplete`, (event) => {
      if (event.target === this.editor.container) this.refresh();
    });
  }

  /**
   * Takes the CSS for the window from the document, formatted, and puts the
   * formatted CSS in the document.
   */
  take() {
    this.css = formatCss(this.editor.documentStyle()).text;
    this.id += 1;
    this.trees = { current: this.editor.syntaxTree, before: this.trees.current };
    this.editor.setDocumentStyle(this.css);
  }

  /**
   * Opens the window on the document's CSS.
   */
  show() {
    if (!pageToBackendBridge) return;
    this.isOpen = true;
    this.take();
    pageToBackendBridge.openStyleEditor(this.css, this.id);
  }

  /**
   * Shows the CSS of the document the editor holds, when the window is open
   * and shows other CSS.
   */
  refresh() {
    if (!this.isOpen || this.css === this.editor.documentStyle()) return;
    this.take();
    pageToBackendBridge.loadStyleEditor(this.css, this.id);
  }

  /**
   * Takes over an edit made in the window. One made before the window got
   * the CSS it shows now belongs to the document it showed before that.
   * @param {string} css
   * @param {number} id - The id of the CSS that was edited.
   */
  changed(css, id) {
    if (id === this.id) {
      this.css = css;
      this.editor.setDocumentStyle(css);
      return;
    }
    const { current, before } = this.trees;
    if (id === this.id - 1 && before && before !== current) {
      before.style.attributes.rawContent = css;
    }
  }

  /**
   * Closes the window when it is open.
   */
  close() {
    if (this.isOpen) pageToBackendBridge.closeStyleEditor();
  }

  /**
   * The window has closed.
   */
  closed() {
    this.isOpen = false;
  }

  /**
   * Closes the window when it is open, and opens it when it is closed.
   */
  toggle() {
    if (this.isOpen) this.close();
    else this.show();
  }
}
