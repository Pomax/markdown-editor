/**
 * @fileoverview The presentation layer of one document: all of that document
 * the user sees, in one wrapper element. It holds the document's table of
 * contents, its button bar and its page, and has an editor of its own for the
 * page, so that it shares nothing with the layer of another document. A layer
 * is moved out of the way as one when another document is shown, and stays as
 * it is until it is shown again.
 */

/// <reference path="../../types.d.ts" />

import { crc32 } from './editor/crc32.js';
import { Editor } from './editor/index.js';
import { cursorToAbsoluteOffset } from './editor/managers/cursor-persistence.js';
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
   * Makes the elements of a presentation layer: a wrapper that holds the
   * table of contents sidebar and the document area, in which the scroll
   * container holds the page.
   * @returns {HTMLElement} The wrapper.
   */
  static createWrapper() {
    const wrapper = document.createElement(`div`);
    wrapper.className = `content-wrapper`;
    const sidebar = document.createElement(`div`);
    sidebar.className = `toc-sidebar`;
    const documentArea = document.createElement(`div`);
    documentArea.className = `document-area`;
    const scrollContainer = document.createElement(`div`);
    scrollContainer.className = `editor-container`;
    const page = document.createElement(`div`);
    page.className = `editor`;
    page.contentEditable = `true`;
    page.spellcheck = false;
    scrollContainer.appendChild(page);
    documentArea.appendChild(scrollContainer);
    wrapper.append(sidebar, documentArea);
    return wrapper;
  }

  /**
   * @param {HTMLElement} wrapper - The layer's wrapper, with its sidebar, document area, scroll container and page in it
   * @param {AppSettings} settings - The app's settings, shared with the rest of the page
   * @param {ViewMode} [viewMode] - The view the document starts in, in place of the settings' default view
   */
  constructor(wrapper, settings, viewMode) {
    /** The element that holds the rest, which is moved out of the way as one. */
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
    /** Whether the layer is the one the user sees. */
    this.shown = true;
    /** The scroll offset of the scroll container when the layer was moved out of the way. */
    this.scrollTop = 0;
    /**
     * The heading the table of contents marks when the layer is shown again.
     * @type {string | undefined}
     */
    this.tocHeadingId = undefined;
    /** The cursor's offset and the hash of the markdown when the layer was moved out of the way. */
    this.resting = { cursorOffset: 0, contentHash: 0 };
  }

  /**
   * Starts the editor with an empty document, and builds the button bar
   * and the table of contents.
   */
  async initialize() {
    await this.editor.initialize();
    this.toolbar.initialize();
    this.toc.widthLimit = () => this.toc.getWidth() + this.toolbar.spareWidth();
    this.toc.initialize();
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
   * Where the document is at, for the list of open files: as it is now for
   * the layer that is shown, while its document has a cursor, and as it was
   * when it was last moved out of the way for any other.
   * @returns {DocumentPlace | undefined}
   */
  place() {
    const tree = this.editor.syntaxTree;
    if (!tree) return;
    const live = this.shown && !!tree.treeCursor;
    const headingId = live ? this.markedHeadingId() : this.tocHeadingId;
    return {
      ...(live ? this.measure() : this.resting),
      scrollTop: live ? this.scrollContainer.scrollTop : this.scrollTop,
      cursorPath: tree.getPathToCursor() ?? undefined,
      tocHeadingPath: headingId ? (tree.getPathToNode(headingId) ?? undefined) : undefined,
    };
  }

  /**
   * Moves the layer out of the way, as one: everything in it stays as it
   * is, and its editor leaves the page's selection, title and `<base>` to
   * the layer that is shown.
   */
  hide() {
    if (!this.shown) return;
    this.resting = this.measure();
    this.tocHeadingId = this.markedHeadingId();
    this.scrollTop = this.scrollContainer.scrollTop;
    this.shown = false;
    this.editor.setShown(false);
    this.page.blur();
    this.wrapper.classList.add(`tab-hidden`);
  }

  /**
   * Shows the layer again, as it was when it was moved out of the way:
   * scrolled where it was, or to the heading its table of contents marks
   * when it was never scrolled, with that heading marked, and with its
   * cursor or selection in the page once the page has been drawn.
   */
  show() {
    if (this.shown) return;
    const { editor, toc } = this;
    this.shown = true;

    // Suppress the ToC's scroll handler while the layer is put back
    toc.programmaticScroll = true;

    editor.setShown(true);
    this.wrapper.classList.remove(`tab-hidden`);
    editor.lastRenderedNodeId = editor.syntaxTree?.treeCursor?.nodeId;
    editor.applyDocumentStyle();

    if (this.scrollTop) {
      this.scrollContainer.scrollTop = this.scrollTop;
    } else if (this.tocHeadingId) {
      this.page
        .querySelector(`[data-node-id="${this.tocHeadingId}"]`)
        ?.scrollIntoView({ block: `start` });
    }

    // The DOM and the syntax tree are as they were, so only the browser
    // selection is set, with selectionchange suppressed so that the event
    // handler does not render again. The selection is put in the page once
    // the page has been drawn, unless it is in the page by then.
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (!this.shown) return;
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

    // Lock the ToC to the heading it marked when the layer was moved out
    // of the way, so that it is not worked out again from what is in view.
    toc.lockedHeadingId = this.tocHeadingId;
    toc.resume();
    // The scroll events of the scrolling and the cursor placement above
    // are dispatched later, and would clear the locked heading.
    requestAnimationFrame(() => {
      toc.programmaticScroll = false;
    });
  }

  /**
   * Takes up the app's settings after they change: the shown layer's
   * editor draws again with them, any other only reads them, and draws
   * with them from then on.
   */
  update() {
    if (this.shown) this.editor.update();
    else this.editor.readSettings();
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
