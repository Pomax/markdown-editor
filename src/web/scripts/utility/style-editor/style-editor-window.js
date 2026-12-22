/// <reference path="../../../../types.d.ts" />

/**
 * @fileoverview The Edit Style window as one document's page knows it: a
 * window of the app's own, opened by the backend, with a CSS editor for the
 * CSS of the document's style element, formatted when the window opens.
 * The backend decides when the window is on this document, numbers the CSS
 * it is given, and passes each edit made in it back to the document it came
 * from, which takes it over.
 */

import { formatCss } from './format-css.js';

const { pageToBackendBridge } = window;

/**
 * Fills the Edit Style window with one document's CSS, and gives the
 * document the CSS typed in it.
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
     * The CSS the window shows, as far as this document knows, and the id
     * this document gave it, which the backend gives back with each edit.
     */
    this.css = ``;
    this.id = 0;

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
    this.editor.setDocumentStyle(this.css);
  }

  /**
   * Opens the window on the document's CSS, or shows that CSS in it.
   */
  show() {
    if (!pageToBackendBridge) return;
    this.isOpen = true;
    this.take();
    pageToBackendBridge.openStyleEditor(this.css, this.id);
  }

  /**
   * Shows the CSS of the document the editor holds, when the window is on
   * this document and shows other CSS.
   */
  refresh() {
    if (!this.isOpen || this.css === this.editor.documentStyle()) return;
    this.take();
    pageToBackendBridge.loadStyleEditor(this.css, this.id);
  }

  /**
   * Takes over an edit made in the window, of the CSS this document gave
   * it under an id. An edit of CSS the document gave before the CSS it
   * gave last is left out.
   * @param {string} css
   * @param {number} id - The id this document gave the CSS that was edited.
   */
  changed(css, id) {
    if (id !== this.id) return;
    this.css = css;
    this.editor.setDocumentStyle(css);
  }

  /**
   * Closes the window when it is on this document.
   */
  close() {
    if (this.isOpen) pageToBackendBridge.closeStyleEditor();
  }

  /**
   * The window has closed, or has moved to another document.
   */
  closed() {
    this.isOpen = false;
  }
}
