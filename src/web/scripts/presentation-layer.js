/**
 * @fileoverview The presentation layer of the page's document: all of that
 * document the user sees, in one wrapper element. It holds the document's
 * table of contents, its button bar and its page, and has the editor for the
 * page, an Edit Style window object for the document's CSS, and the
 * document's scripts.
 */

/// <reference path="../../types.d.ts" />

import { crc32 } from './editor/crc32.js';
import { Editor } from './editor/index.js';
import { cursorToAbsoluteOffset } from './editor/managers/cursor-persistence.js';
import { DocumentScripts } from './utility/scripts/document-scripts.js';
import { StyleEditorWindow } from './utility/style-editor/style-editor-window.js';
import { TableOfContents } from './utility/toc/toc.js';
import { Toolbar } from './utility/toolbar/toolbar.js';

/**
 * Where a document is at, for the list of open files.
 * @typedef {object} DocumentPlace
 * @property {number} cursorOffset - The cursor's offset in the document's markdown
 * @property {number} contentHash - The CRC32 of the document's markdown
 * @property {number} scrollTop - The scroll offset of the document's scroll container
 * @property {number[]} [cursorPath] - The path to the cursor in the syntax tree
 * @property {number[]} [tocHeadingPath] - The path to the heading the table of contents marks
 */

export class PresentationLayer {
  /**
   * @param {HTMLElement} wrapper - The layer's wrapper, with its sidebar, document area, scroll container and page in it
   * @param {AppSettings} settings - The app's settings, shared with the rest of the page
   * @param {ViewMode} [viewMode] - The view the document starts in, in place of the settings' default view
   */
  constructor(wrapper, settings, viewMode) {
    /** The element that holds the rest. */
    this.wrapper = wrapper;
    this.documentArea = /** @type {HTMLElement} */ (wrapper.querySelector(`.document-area`));
    /** The page's scroll container. */
    this.scrollContainer = /** @type {HTMLElement} */ (wrapper.querySelector(`.editor-container`));
    /** The page the editor draws the document in. */
    this.page = /** @type {HTMLElement} */ (wrapper.querySelector(`.editor`));
    this.editor = new Editor(this.page, settings, viewMode);
    /** The document's button bar. */
    this.toolbar = new Toolbar(this.documentArea, this.editor, settings);
    /** The document's table of contents. */
    this.toc = new TableOfContents(
      /** @type {HTMLElement} */ (wrapper.querySelector(`.toc-sidebar`)),
      this.editor,
      settings,
    );
    /** The Edit Style window, for this document's CSS. */
    this.styleEditor = new StyleEditorWindow(this.editor);
    /** The document's scripts, and which of them may run. */
    this.scripts = new DocumentScripts(this.editor);
  }

  /**
   * Starts the editor with an empty document, and builds the button bar
   * and the table of contents, which shows the heading an
   * `editor:showHeading` event from the page names.
   */
  async initialize() {
    await this.editor.initialize();
    this.toolbar.initialize();
    this.toc.widthLimit = () => this.toc.getWidth() + this.toolbar.spareWidth();
    this.toc.initialize();
    this.page.addEventListener(`editor:showHeading`, (event) =>
      this.toc.scrollToHeading(/** @type {CustomEvent} */ (event).detail.nodeId),
    );
  }

  /**
   * The cursor's offset in the document's markdown, and the hash of that
   * markdown.
   * @returns {{ cursorOffset: number, contentHash: number }}
   */
  measure() {
    const editor = this.editor;
    const tree = editor.syntaxTree;
    const cursorOffset = tree?.treeCursor
      ? cursorToAbsoluteOffset(
          tree,
          tree.treeCursor,
          editor.buildMarkdownLine.bind(editor),
          editor.getPrefixLength.bind(editor),
        )
      : 0;
    return { cursorOffset, contentHash: crc32(editor.getMarkdown()) };
  }

  /**
   * The heading the table of contents marks: the one it is locked to, or
   * else the one of its active link.
   * @returns {string | undefined}
   */
  markedHeadingId() {
    if (this.toc.lockedHeadingId) return this.toc.lockedHeadingId;
    const link = /** @type {HTMLElement | null} */ (
      this.toc.container.querySelector(`.toc-active`)
    );
    return link?.dataset.nodeId;
  }

  /**
   * Where the document is at, for the list of open files, as it is now.
   * @returns {DocumentPlace | undefined}
   */
  place() {
    const tree = this.editor.syntaxTree;
    if (!tree) return;
    const headingId = this.markedHeadingId();
    return {
      ...this.measure(),
      scrollTop: this.scrollContainer.scrollTop,
      cursorPath: tree.getPathToCursor() ?? undefined,
      tocHeadingPath: headingId ? (tree.getPathToNode(headingId) ?? undefined) : undefined,
    };
  }

  /**
   * Puts the cursor or selection back in the page and gives the page the
   * keyboard focus, once the page has been drawn, unless the selection is
   * in the page by then. The DOM and the syntax tree are as they were, so
   * only the browser selection is set, with selectionchange suppressed so
   * that the event handler does not render again.
   */
  show() {
    const { editor } = this;
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (this.page.contains(document.getSelection()?.anchorNode ?? null)) return;
        editor.isRendering = true;
        if (editor.treeRange) {
          editor.placeSelection();
        } else {
          editor.placeCursor();
        }
        this.page.focus({ preventScroll: true });
        editor.isRendering = false;
      }),
    );
  }

  /**
   * Takes up the app's settings after they change: the editor draws again
   * with them.
   */
  update() {
    this.editor.update();
  }

  /**
   * Stops the layer's parts and takes the layer off the page. Call this
   * when the layer's document closes.
   */
  destroy() {
    this.toc.destroy();
    this.toolbar.destroy();
    this.editor.destroy();
    this.wrapper.remove();
  }
}
