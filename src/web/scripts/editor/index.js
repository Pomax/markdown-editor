/**
 * @fileoverview Main Editor class.
 * Manages the document, view modes, and user interactions.
 *
 * All edits flow through the parse tree: user input is intercepted at the
 * keydown level, applied to the tree, and then the DOM is re-rendered from
 * the tree. The DOM is never the source of truth for content.
 *
 * The heavy lifting is delegated to focused manager classes; this file
 * wires them together and exposes the public API consumed by the toolbar,
 * IPC handlers, and tests.
 */

/// <reference path="../../../types.d.ts" />

import { EditorData } from './types.js';
import { collectStyles, isTocSource, parser } from '../../../parser/dfa-parser.js';
import {
  collectScripts,
  deferredScript,
  documentScripts,
  relativeScripts,
  scriptSource,
  takeRejectedScripts,
} from '../../../parser/script-source.js';
import { INLINE_CONTENT_TYPES, SyntaxNode } from '../../../parser/syntax-node.js';
import { SyntaxTree } from '../../../parser/syntax-tree.js';
import { ClipboardHandler } from './handlers/clipboard-handler.js';
import { InputHandler } from './handlers/input-handler.js';
import { EventHandler } from './handlers/event-handler.js';
import { CursorManager } from './managers/cursor-manager.js';
import { SelectionManager } from './managers/selection-manager.js';
import { UndoManager, caretAfterRedo, caretAfterUndo } from './managers/undo-manager.js';
import { absoluteOffsetToCursor, cursorToAbsoluteOffset } from './managers/cursor-persistence.js';
import { rawOffsetToRenderedOffset, renderedOffsetToRawOffset } from './offset-mapping.js';
import { EditOperations } from './edit-operations/index.js';
import { RangeOperations } from './range-operations.js';
import { TableManager } from './content-types/table/table-manager.js';
import { ImageHelper } from './content-types/image/image-helper.js';
import { MediaHelper } from './content-types/media/media-helper.js';
import { LinkHelper } from './content-types/link/link-helper.js';
import { SourceRendererV2 } from './renderers/source/index.js';
import { applyDocumentStyle } from './renderers/writing/document-style.js';
import { WritingRenderer } from './renderers/writing/index.js';
import { TreeFormatter } from './formatters/tree-formatter.js';
import { SourceFormatter } from './formatters/source-formatter.js';

const { pageToBackendBridge } = window;

const VIEW_MODES = [`writing`, `source`];

/**
 * Main editor class that manages the markdown editing experience.
 */
export class Editor extends EditorData {
  /** @type {string | undefined} */
  #filePath;

  /**
   * The editor's handlers on the document, each with its event type and
   * whether it captures.
   * @type {[string, EventListener, boolean][]}
   */
  documentHandlers = [];
  /**
   * Takes the focus off the page when the space around it in its scroll
   * container is pressed.
   * @type {EventListener}
   */
  scrollerMouseDown = () => {};

  /**
   * The path of the document the editor holds, or undefined when it has
   * none.
   * @returns {string | undefined}
   */
  get currentFilePath() {
    return this.#filePath;
  }

  /**
   * Sets the path of the document the editor holds, and points the page's
   * `<base>` at the document's folder through the media protocol, so the
   * page resolves every relative URL against that folder. With no path, or
   * one that names no local file, the page has no `<base>`.
   * @param {string | undefined} filePath
   */
  set currentFilePath(filePath) {
    this.#filePath = filePath;
    this.applyBase();
  }

  /**
   * Points the page's `<base>` at the folder of the editor's document, or
   * takes it out of the page when that document has no local file.
   */
  applyBase() {
    const filePath = this.#filePath;
    const href = filePath ? pageToBackendBridge.toFolderUrl(filePath) : null;
    let base = document.head.querySelector(`base`);
    if (!href) {
      base?.remove();
      return;
    }
    if (!base) {
      base = document.createElement(`base`);
      document.head.prepend(base);
    }
    base.href = href;
  }

  /**
   * @param {HTMLElement} container - The editor container element
   * @param {AppSettings} [settings] - The app's settings, shared with the rest of the page
   * @param {ViewMode} [viewMode] - The view to start in, in place of the settings' default view
   */
  constructor(container, settings = {}, viewMode) {
    super();
    this.container = container;
    this.settings = settings;
    this.viewMode =
      viewMode ??
      /** @type {ViewMode} */ (settings.defaultView === `source` ? `source` : `writing`);
    this.container.dataset.viewMode = this.viewMode;
    if (this.viewMode === `source`) this.container.removeAttribute(`contenteditable`);
    this.readSettings();
    this.writingRenderer = new WritingRenderer(this);
    this.sourceRendererV2 = new SourceRendererV2(this);
    this.renderer = this.getRendererForMode(this.viewMode);
    this.treeFormatter = new TreeFormatter(this);
    this.sourceFormatter = new SourceFormatter(this.sourceRendererV2);
    this.undoManager = new UndoManager();
    this.selectionManager = new SelectionManager(this);
    this.cursorManager = new CursorManager(this);
    this.tableManager = new TableManager(this);
    this.inputHandler = new InputHandler(this);
    this.editOperations = new EditOperations(this);
    this.rangeOperations = new RangeOperations(this);
    this.clipboardHandler = new ClipboardHandler(this);
    this.eventHandler = new EventHandler(this);
    this.imageHelper = new ImageHelper(this);
    this.mediaHelper = new MediaHelper(this);
    this.linkHelper = new LinkHelper(this);
  }

  /**
   * Takes the editor's own options from the app's settings: those that
   * are not set keep their defaults.
   */
  readSettings() {
    const {
      ensureLocalPaths,
      detailsClosed,
      redoWithShiftZ,
      inlineToc,
      inlineTocDepth,
      inlineTocTitle,
      inlineTocHeading,
      inlineTocHeadingText,
    } = this.settings;
    if (ensureLocalPaths !== undefined) this.ensureLocalPaths = !!ensureLocalPaths;
    if (detailsClosed !== undefined) this.detailsClosed = !!detailsClosed;
    if (redoWithShiftZ !== undefined) this.redoWithShiftZ = !!redoWithShiftZ;
    const showsInlineToc = inlineToc === undefined ? true : !!inlineToc;
    this.inlineToc = showsInlineToc;
    parser.inlineToc = showsInlineToc;
    if ([1, 2, 3, 4, 5, 6].includes(inlineTocDepth)) this.inlineTocDepth = inlineTocDepth;
    this.inlineTocTitle = !!inlineTocTitle;
    if (inlineTocHeading === false) this.inlineTocHeading = ``;
    else if (typeof inlineTocHeadingText === `string`) this.inlineTocHeading = inlineTocHeadingText;
    else this.inlineTocHeading = `Table of contents`;
  }

  /**
   * Parses the document's markdown again and puts the blocks that differ in
   * place of the document's.  The writing view draws only those blocks
   * again, with the caret at the offset into the markdown it had; the
   * source view shows the markdown, which is as it was.  The change is not
   * recorded in the undo history.
   */
  async reparseDocument() {
    const current = this.syntaxTree;
    if (!current) return;
    const caret = this.caretOffset();
    const tree = await parser.parseDocument(current.toMarkdown());
    if (tree.children.length === 0) {
      tree.appendChild(new SyntaxNode(`paragraph`, ``));
    }
    const hints = current.replaceChangedChildren(tree);
    if (this.viewMode !== `writing`) return;
    current.treeCursor = this.cursorAtOffset(caret ?? 0);
    this.treeRange = undefined;
    this.renderNodesAndPlaceCursor(hints);
  }

  /**
   * Draws again with the app's settings after they change: the whole
   * document parsed again when tables of contents written in it were
   * turned on or off, and else those tables of contents, for their depth;
   * the details blocks, for their default state; and, while local paths are
   * to be ensured, the images whose paths that rewrites.
   */
  async update() {
    const hadInlineToc = this.inlineToc;
    this.readSettings();
    if (!this.syntaxTree) return;
    if (this.inlineToc !== hadInlineToc) {
      await this.reparseDocument();
    } else if (this.viewMode === `writing`) {
      this.writingRenderer.refreshTocs(this.container, this.syntaxTree);
    }
    const detailsIds = this.syntaxTree.children
      .filter((node) => node.type === `html-block` && node.attributes.tagName === `details`)
      .map((node) => node.id);
    if (detailsIds.length > 0) {
      this.renderNodesAndPlaceCursor({ updated: detailsIds });
    }
    if (this.ensureLocalPaths) {
      this.rewriteImagePaths().then((changedIds) => {
        if (changedIds && changedIds.length > 0) {
          this.renderNodesAndPlaceCursor({ updated: changedIds });
        }
      });
    }
  }

  /**
   * Re-parses a single markdown line to detect type changes during
   * editing.
   * @param {string} text
   * @returns {Promise<SyntaxNode | undefined>}
   */
  async reparseLine(text) {
    return (await parser.parse(text)).children[0] ?? undefined;
  }

  /**
   * Parses a multi-line markdown string (e.g. from a paste) into an
   * array of nodes. Delegates to the appropriate parser API.
   * @param {string} combined - The full markdown string to parse.
   * @returns {Promise<SyntaxNode[]>}
   */
  async parseMultiLine(combined) {
    return [...(await parser.parse(combined)).children];
  }

  /**
   * Initializes the editor.
   */
  async initialize() {
    // Set up initial empty document with one empty paragraph
    this.syntaxTree = new SyntaxTree();
    const initialNode = new SyntaxNode(`paragraph`, ``);
    this.syntaxTree.appendChild(initialNode);
    this.syntaxTree.treeCursor = { nodeId: initialNode.id, offset: 0 };

    // Set up event listeners
    this.setupEventListeners();

    // Render initial state
    this.fullRender();
    this.placeCursor();
  }

  /**
   * Sets up event listeners for the editor.
   */
  setupEventListeners() {
    // Store bound handlers so they can be removed again when the
    // editor's document closes.
    this.boundHandlers = {
      keydown: /** @type {EventListener} */ (
        /** @type {unknown} */ (this.inputHandler.handleKeyDown.bind(this.inputHandler))
      ),
      beforeinput: /** @type {EventListener} */ (
        /** @type {unknown} */ (this.inputHandler.handleBeforeInput.bind(this.inputHandler))
      ),
      mousedown: /** @type {EventListener} */ (
        this.eventHandler.handleMouseDown.bind(this.eventHandler)
      ),
      click: /** @type {EventListener} */ (
        /** @type {unknown} */ (this.eventHandler.handleClick.bind(this.eventHandler))
      ),
      dblclick: this.eventHandler.handleDoubleClick.bind(this.eventHandler),
      focus: /** @type {EventListener} */ (this.eventHandler.handleFocus.bind(this.eventHandler)),
      blur: /** @type {EventListener} */ (this.eventHandler.handleBlur.bind(this.eventHandler)),
      cut: /** @type {EventListener} */ (
        this.clipboardHandler.handleCut.bind(this.clipboardHandler)
      ),
      copy: /** @type {EventListener} */ (
        this.clipboardHandler.handleCopy.bind(this.clipboardHandler)
      ),
      paste: /** @type {EventListener} */ (
        /** @type {unknown} */ (this.clipboardHandler.handlePaste.bind(this.clipboardHandler))
      ),
      dragover: /** @type {EventListener} */ (
        this.eventHandler.handleDragOver.bind(this.eventHandler)
      ),
      drop: /** @type {EventListener} */ (
        /** @type {unknown} */ (this.eventHandler.handleDrop.bind(this.eventHandler))
      ),
    };

    // Clicking the padding area around the editor (inside its scroll
    // container but outside the page) doesn't move focus
    // away from the contenteditable, so blur never fires.
    // Explicitly blur when that happens, and keep the press from
    // putting the caret in the nearest editable text, which WebKit
    // does, focusing the editor again.
    this.scrollerMouseDown = (event) => {
      if (event.target === this.container.parentElement) {
        event.preventDefault();
        this.container.blur();
      }
    };

    this.attachContainerListeners();

    const handlePointerUp = this.eventHandler.handlePointerUp.bind(this.eventHandler);
    this.documentHandlers = [
      [`selectionchange`, this.eventHandler.handleSelectionChange.bind(this.eventHandler), false],
      [
        `pointerdown`,
        /** @type {EventListener} */ (
          /** @type {unknown} */ (this.eventHandler.handlePointerDown.bind(this.eventHandler))
        ),
        true,
      ],
      [`pointerup`, handlePointerUp, true],
      [`pointercancel`, handlePointerUp, true],
      [`error`, this.eventHandler.handleLoadError.bind(this.eventHandler), true],
      [`loadedmetadata`, this.eventHandler.handleMediaLoaded.bind(this.eventHandler), true],
    ];
    for (const [type, handler, capture] of this.documentHandlers) {
      document.addEventListener(type, handler, capture);
    }
  }

  /**
   * Attaches the stored event handlers to the current container, and to
   * its scroll container the one for a press on the space around it.
   */
  attachContainerListeners() {
    for (const [event, handler] of Object.entries(this.boundHandlers)) {
      this.container.addEventListener(event, handler);
    }
    this.container.parentElement?.addEventListener(`mousedown`, this.scrollerMouseDown);
  }

  /**
   * Detaches the stored event handlers from the current container and from
   * its scroll container.
   */
  detachContainerListeners() {
    for (const [event, handler] of Object.entries(this.boundHandlers)) {
      this.container.removeEventListener(event, handler);
    }
    this.container.parentElement?.removeEventListener(`mousedown`, this.scrollerMouseDown);
  }

  /**
   * Stops the editor: takes its event handlers off its container and off
   * the document, and stops its writing renderer. Call this when the
   * editor's document closes.
   */
  destroy() {
    this.detachContainerListeners();
    for (const [type, handler, capture] of this.documentHandlers) {
      document.removeEventListener(type, handler, capture);
    }
    this.writingRenderer.destroy();
  }

  /**
   * Returns the SyntaxNode that the tree cursor currently points at.
   * When the cursor is inside inline formatting, this returns the
   * inline child node.
   * @returns {SyntaxNode | undefined}
   */
  getCurrentNode() {
    if (!this.syntaxTree?.treeCursor) return undefined;
    return this.syntaxTree.findNodeById(this.syntaxTree.treeCursor.nodeId) ?? undefined;
  }

  /**
   * Returns the block-level node ID from the tree cursor.
   * Uses `blockNodeId` when set (cursor is inside inline formatting),
   * otherwise falls back to `nodeId`.
   * @returns {string | undefined}
   */
  getBlockNodeId() {
    if (!this.syntaxTree?.treeCursor) return undefined;
    return this.syntaxTree.treeCursor.blockNodeId ?? this.syntaxTree.treeCursor.nodeId;
  }

  /**
   * Returns the focused block node ID, or undefined when the editor
   * does not have DOM focus.
   * @returns {string | undefined}
   */
  getFocusedNodeId() {
    if (!this.container.classList.contains(`focused`)) return undefined;
    return this.getBlockNodeId();
  }

  /**
   * Resolves an arbitrary node ID to its block-level parent ID.
   * If the node is already block-level, returns the same ID.
   * @param {string | undefined} nodeId
   * @returns {string | undefined}
   */
  resolveBlockId(nodeId) {
    if (!nodeId || !this.syntaxTree) return;
    const node = this.syntaxTree.findNodeById(nodeId);
    if (!node) return nodeId;
    return node.getBlockParent().id;
  }

  /**
   * Returns the block-level SyntaxNode for the current cursor position.
   * When the cursor is inside inline formatting, this resolves through
   * `blockNodeId` to return the paragraph/heading/list-item that owns
   * the raw content string.
   * @returns {SyntaxNode | undefined}
   */
  getCurrentBlockNode() {
    const blockId = this.getBlockNodeId();
    if (!blockId || !this.syntaxTree) return undefined;
    return this.syntaxTree.findNodeById(blockId) ?? undefined;
  }

  /**
   * Returns the sibling list that contains the given node.
   * For top-level nodes this is `syntaxTree.children`; for nodes
   * inside a container (e.g. html-block) it is `node.parent.children`.
   * @param {SyntaxNode} node
   * @returns {SyntaxNode[]}
   */
  getSiblings(node) {
    if (node.parent) return node.parent.children;
    return this.syntaxTree?.children ?? [];
  }

  /**
   * Returns the index of a node inside its sibling list.
   * Works for both top-level nodes and nodes nested inside containers.
   * @param {SyntaxNode} node
   * @returns {number}
   */
  getNodeIndex(node) {
    return this.getSiblings(node).indexOf(node);
  }

  /**
   * Puts blocks in the place of a block among its siblings.
   * @param {SyntaxNode} node
   * @param {SyntaxNode[]} blocks
   */
  replaceBlock(node, blocks) {
    const siblings = this.getSiblings(node);
    siblings.splice(siblings.indexOf(node), 1, ...blocks);
    for (const block of blocks) {
      block.parent = node.parent;
    }
    node.parent = undefined;
  }

  /**
   * Inserts blocks after the cursor's block, in its place when it is an
   * empty paragraph, or at the end of the document when there is no
   * cursor's block. Returns the render hints for the change.
   * @param {SyntaxNode[]} blocks
   * @returns {{ added: string[], removed?: string[] }}
   */
  insertBlocks(blocks) {
    const added = blocks.map((block) => block.id);
    const current = this.getCurrentBlockNode();
    if (!current) {
      for (const block of blocks) this.syntaxTree?.appendChild(block);
      return { added };
    }
    if (current.type === `paragraph` && current.content === ``) {
      this.replaceBlock(current, blocks);
      return { added, removed: [current.id] };
    }
    const siblings = this.getSiblings(current);
    siblings.splice(siblings.indexOf(current) + 1, 0, ...blocks);
    for (const block of blocks) {
      block.parent = current.parent;
    }
    return { added };
  }

  /**
   * Puts a block in a new quote, in the block's place among its siblings.
   * @param {SyntaxNode} node
   */
  wrapInQuote(node) {
    const quote = new SyntaxNode(`blockquote`, ``);
    this.replaceBlock(node, [quote]);
    quote.appendChild(node);
  }

  /**
   * Takes a block out of the quote it is in.  The blocks before it stay
   * in that quote, the blocks after it move into a new quote after it,
   * and a quote left with no blocks is removed.
   * @param {SyntaxNode} node - A block whose parent is a blockquote.
   */
  liftOutOfQuote(node) {
    const quote = /** @type {SyntaxNode} */ (node.parent);
    const following = quote.children.splice(quote.children.indexOf(node));
    following.shift();
    const siblings = this.getSiblings(quote);
    const place = siblings.indexOf(quote) + 1;
    node.parent = quote.parent;
    siblings.splice(place, 0, node);
    if (following.length > 0) {
      const rest = new SyntaxNode(`blockquote`, ``);
      for (const child of following) {
        rest.appendChild(child);
      }
      rest.parent = quote.parent;
      siblings.splice(place + 1, 0, rest);
    }
    this.removeEmptyQuotes(quote);
  }

  /**
   * Removes a quote that has no blocks left, and each quote around it
   * that removing it leaves with no blocks.
   * @param {SyntaxNode | undefined} quote
   * @returns {{ removed: string[], siblings: SyntaxNode[], index: number } | undefined}
   *     The ids of the removed quotes and where the outermost one was,
   *     or undefined when no quote was removed.
   */
  removeEmptyQuotes(quote) {
    /** @type {{ removed: string[], siblings: SyntaxNode[], index: number } | undefined} */
    let result;
    let current = quote;
    while (current && current.type === `blockquote` && current.children.length === 0) {
      const siblings = this.getSiblings(current);
      const index = siblings.indexOf(current);
      siblings.splice(index, 1);
      const parent = current.parent;
      current.parent = undefined;
      result = { removed: [...(result?.removed ?? []), current.id], siblings, index };
      current = parent;
    }
    return result;
  }

  /**
   * Syncs the tree cursor/range from the current DOM selection.
   * @param {{ preserveRange?: boolean }} [options]
   */
  syncCursorFromDOM({ preserveRange = false } = {}) {
    this.cursorManager.syncCursorFromDOM({ preserveRange });
  }

  /**
   * Places the DOM cursor at the position described by
   * `this.syntaxTree.treeCursor`.
   */
  placeCursor() {
    this.cursorManager.placeCursor();
  }

  /**
   * Rebuilds the DOM selection from the tree's treeRange (if set).
   * Called after operations (e.g. view-mode switch) that destroy and
   * re-create the DOM so the user's selection is visually restored.
   */
  placeSelection() {
    this.cursorManager.placeSelection();
  }

  /**
   * Checks whether the DOM selection is inside the phantom paragraph
   * (a view-only element appended after a trailing code block).  If so,
   * promotes it to a real SyntaxNode in the tree, re-renders it as a
   * normal paragraph, and places the cursor inside it.
   *
   * @returns {boolean} `true` if a phantom was promoted.
   */
  promotePhantomParagraph() {
    const phantom = this.container.querySelector(`[data-is-phantom]`);
    if (!phantom) return false;

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;

    // Is the selection anchor inside the phantom?
    let node = /** @type {Node | undefined} */ (selection.anchorNode);
    let inside = false;
    while (node) {
      if (node === phantom) {
        inside = true;
        break;
      }
      node = node.parentNode ?? undefined;
    }
    if (!inside) return false;

    // Create a real paragraph node and append it to the tree.
    const para = new SyntaxNode(`paragraph`, ``);
    this.syntaxTree?.appendChild(para);

    // Replace the phantom DOM element with a properly rendered node.
    const element = this.writingRenderer.renderNode(para, true);
    if (element) {
      phantom.replaceWith(element);
    }

    // Point the cursor at the new node.
    if (this.syntaxTree) {
      this.syntaxTree.treeCursor = { nodeId: para.id, offset: 0 };
    }
    this.placeCursor();

    return true;
  }

  /**
   * Full re-render: tears down the entire DOM and rebuilds it from
   * the syntax tree.  Use only for operations that affect the whole
   * document (initial load, file open, view-mode switch, undo/redo).
   */
  fullRender() {
    if (!this.syntaxTree) return;

    this.isRendering = true;
    try {
      const renderer = this.viewMode === `source` ? this.sourceRendererV2 : this.writingRenderer;
      renderer.fullRender(this.syntaxTree, this.container);
      this.applyDocumentStyle();
    } finally {
      this.isRendering = false;
    }
    this.container.dispatchEvent(new CustomEvent(`editor:renderComplete`, { bubbles: true }));
  }

  /**
   * Puts the document's CSS in the page's head while the writing view
   * shows the document, and takes it out of the head in the source view.
   */
  applyDocumentStyle() {
    applyDocumentStyle(this.container, this.viewMode === `writing` ? this.documentStyle() : ``);
  }

  /**
   * The CSS of the document's style element.
   * @returns {string}
   */
  documentStyle() {
    return this.syntaxTree?.style.attributes.rawContent ?? ``;
  }

  /**
   * Sets the CSS of the document's style element, and applies it in a task
   * of its own, which applies every change made until then at once, keeping
   * the block in the middle of the viewport where it is on screen.  The
   * change is not recorded in the undo history.
   * @param {string} css
   */
  setDocumentStyle(css) {
    if (!this.syntaxTree || this.documentStyle() === css) return;
    this.syntaxTree.style.attributes.rawContent = css;
    this.hasUnsavedChanges = true;
    this.styleTimer ??= setTimeout(() => {
      this.styleTimer = undefined;
      const anchor = this.writingRenderer.viewportAnchor();
      this.applyDocumentStyle();
      this.writingRenderer.restoreViewportAnchor(anchor);
      this.setUnsavedChanges(this.hasUnsavedChanges);
    }, 0);
  }

  /**
   * Moves the CSS of every style block in the document into its style
   * element, as {@link collectStyles} does, and every script into the
   * document's scripts, as {@link collectScripts} does, keeping a block for
   * the cursor.
   * @returns {boolean} Whether the document held any style block or script.
   */
  collectDocumentStyles() {
    const tree = this.syntaxTree;
    if (!tree) return false;
    const cursorBlock = this.getCurrentBlockNode();
    const siblings = cursorBlock ? this.getSiblings(cursorBlock) : [];
    const index = cursorBlock ? siblings.indexOf(cursorBlock) : -1;
    const styles = collectStyles(tree);
    const scripts = collectScripts(tree);
    this.nameScriptsRelative();
    if (!styles && !scripts) return false;
    if (tree.children.length === 0) {
      tree.appendChild(new SyntaxNode(`paragraph`, ``));
    }
    if (cursorBlock && !tree.findNodeById(cursorBlock.id)) {
      const place =
        [siblings[index], siblings[index - 1]].find((node) => node && tree.findNodeById(node.id)) ??
        tree.children[0];
      tree.treeCursor = { nodeId: place.firstLeaf().id, offset: 0 };
    }
    return true;
  }

  /**
   * Names each of the document's scripts relative to the folder of the
   * document's file, as {@link relativeScripts} does: a script is never
   * named by the full path of a local file. When script elements were
   * rejected since this was last done, in reading the document or here, an
   * `editor:scriptsRejected` event says why each one was.
   */
  nameScriptsRelative() {
    if (this.syntaxTree) relativeScripts(this.syntaxTree, this.currentFilePath);
    const reasons = takeRejectedScripts();
    if (reasons.length === 0) return;
    this.container.dispatchEvent(
      new CustomEvent(`editor:scriptsRejected`, { bubbles: true, detail: { reasons } }),
    );
  }

  /**
   * Changes the document's scripts: takes the scripts with some `src` out
   * of them, and adds a `<script src defer>` for each other `src`, unless
   * the document has a script with it. The whole change is one entry in
   * the undo history.
   * @param {{ removed: string[], added: string[] }} change
   */
  changeScripts({ removed, added }) {
    const tree = this.syntaxTree;
    if (!tree) return;
    const before = tree.toMarkdown();
    tree.scripts = tree.scripts.filter(
      (node) => !removed.includes(scriptSource(node.attributes.openingTag ?? ``)),
    );
    const held = documentScripts(tree).map((script) => script.src);
    for (const src of added) {
      if (!held.includes(src)) tree.scripts.push(deferredScript(src));
    }
    if (tree.toMarkdown() !== before) this.recordAndRender(before);
  }

  /**
   * Incremental render: updates only the DOM elements for the nodes
   * listed in `hints`.
   *
   * @param {{ updated?: string[], added?: string[], removed?: string[] }} hints
   */
  renderNodes(hints) {
    if (!this.syntaxTree) return;

    if (this.viewMode === `source`) {
      this.fullRender();
      return;
    }

    const renderer = this.writingRenderer;
    this.isRendering = true;
    try {
      renderer.renderNodes(this.container, hints);
    } finally {
      this.isRendering = false;
    }
    this.container.dispatchEvent(new CustomEvent(`editor:renderComplete`, { bubbles: true }));
  }

  /**
   * Full render followed by cursor placement.
   */
  fullRenderAndPlaceCursor() {
    this.fullRender();
    this.lastRenderedNodeId = this.syntaxTree?.treeCursor?.nodeId;
    this.isRendering = true;
    this.placeCursor();
    this.isRendering = false;
  }

  /**
   * Incremental render followed by cursor placement.
   * @param {{ updated?: string[], added?: string[], removed?: string[] }} hints
   */
  renderNodesAndPlaceCursor(hints) {
    this.renderNodes(hints);
    this.isRendering = true;
    this.placeCursor();
    this.isRendering = false;
  }

  /**
   * Builds the full markdown source line for a node, including its syntax
   * prefix (e.g. `# ` for heading1).  This is fed to `parseSingleLine` so
   * the parser can detect type transitions.
   *
   * @param {string} type
   * @param {string} content
   * @param {NodeAttributes} attributes
   * @returns {string}
   */
  buildMarkdownLine(type, content, attributes) {
    switch (type) {
      case `heading1`:
        return `# ${content}`;
      case `heading2`:
        return `## ${content}`;
      case `heading3`:
        return `### ${content}`;
      case `heading4`:
        return `#### ${content}`;
      case `heading5`:
        return `##### ${content}`;
      case `heading6`:
        return `###### ${content}`;
      case `list-item`: {
        const indent = `  `.repeat(attributes?.indent || 0);
        const marker = attributes?.ordered ? `1. ` : `- `;
        const checkbox =
          typeof attributes?.checked === `boolean` ? (attributes.checked ? `[x] ` : `[ ] `) : ``;
        const lines = SyntaxNode.indentLines(
          content,
          SyntaxNode.listLineIndent(attributes?.indent),
        );
        return `${indent}${marker}${checkbox}${lines}`;
      }
      default:
        return content;
    }
  }

  /**
   * Returns the character length of a node's syntax prefix.
   * E.g. heading1 → 2 (`# `), heading2 → 3 (`## `), paragraph → 0.
   *
   * @param {SyntaxNode} node
   * @returns {number}
   */
  getPrefixLength(node) {
    const { type, attributes } = node;
    switch (type) {
      case `heading1`:
        return 2;
      case `heading2`:
        return 3;
      case `heading3`:
        return 4;
      case `heading4`:
        return 5;
      case `heading5`:
        return 6;
      case `heading6`:
        return 7;
      case `list-item`: {
        const indent = `  `.repeat(attributes.indent || 0);
        const marker = attributes.ordered ? `1. ` : `- `;
        const checkbox = typeof attributes.checked === `boolean` ? `[ ] ` : ``;
        return indent.length + marker.length + checkbox.length;
      }
      case `code-block`: {
        const lang = attributes.language || ``;
        // Opening fence line: ```lang\n
        return node.fenceCount + lang.length + 1;
      }
      case `math-block`:
        // Opening line: \[\n
        return 3;
      default:
        return 0;
    }
  }

  /**
   * Records an undo entry, marks the document dirty, renders, and places
   * the cursor.
   * @param {string} before - The markdown content before the edit
   * @param {{ updated?: string[], added?: string[], removed?: string[] }} [hints]
   */
  recordAndRender(before, hints) {
    if (!this.syntaxTree) return;

    // Every style block's CSS belongs in the document's style element.
    if (this.collectDocumentStyles()) hints = undefined;

    // Quotes that follow one another are one quote.
    if (SyntaxNode.mergeAdjacentQuotes(this.syntaxTree.children)) hints = undefined;

    const demoted = this.demoteBrokenTocs();
    if (hints && demoted.length > 0) hints.updated = [...(hints.updated ?? []), ...demoted];

    const addedPara = this.ensureTrailingParagraph();
    if (addedPara && hints) {
      if (!hints.added) hints.added = [];
      hints.added.push(addedPara.id);
    }

    const after = this.syntaxTree.toMarkdown();
    if (before !== after) {
      this.undoManager.recordChange({ type: `input`, before, after, caret: this.caretOffset() });
      this.setUnsavedChanges(true);
    }

    if (hints) {
      this.renderNodesAndPlaceCursor(hints);
    } else {
      this.fullRenderAndPlaceCursor();
    }
    this.scrollCaretIntoView();
  }

  /**
   * Makes a paragraph of each table of contents block, at any depth, whose
   * text no longer writes a table of contents.
   * @returns {string[]} The ids of the blocks that became paragraphs.
   */
  demoteBrokenTocs() {
    const tree = this.syntaxTree;
    /** @type {string[]} */
    const demoted = [];
    /** @param {SyntaxNode[]} nodes */
    const visit = (nodes) => {
      for (const node of nodes) {
        if (node.type === `toc` && !isTocSource(node.content)) {
          tree.changeNodeType(node, `paragraph`);
          demoted.push(node.id);
        } else if (node.isContainer()) {
          visit(node.children);
        }
      }
    };
    visit(tree.children);
    return demoted;
  }

  /**
   * Scrolls the writing view as little as it takes to show the caret: its
   * line, or the block it is in where the caret has no box of its own.
   */
  scrollCaretIntoView() {
    if (this.viewMode !== `writing`) return;
    const scroller = this.container.parentElement;
    const selection = window.getSelection();
    if (!scroller || !selection || selection.rangeCount === 0) return;
    let rect = selection.getRangeAt(0).getBoundingClientRect();
    if (rect.height === 0) {
      const blockId = this.getBlockNodeId();
      const block = blockId ? this.container.querySelector(`[data-node-id="${blockId}"]`) : null;
      if (!block) return;
      rect = block.getBoundingClientRect();
    }
    const view = scroller.getBoundingClientRect();
    if (rect.bottom > view.bottom) {
      scroller.scrollTop += rect.bottom - view.bottom;
    } else if (rect.top < view.top) {
      scroller.scrollTop -= view.top - rect.top;
    }
  }

  /**
   * Ensures that the document does not end with an html-block container.
   * In writing view there is no way to place the cursor after a trailing
   * `</details>` block, so we append an empty paragraph whenever the last
   * top-level node is a container html-block.
   */
  ensureTrailingParagraph() {
    if (!this.syntaxTree) return undefined;
    const children = this.syntaxTree.children;
    if (children.length === 0) return undefined;
    const last = children[children.length - 1];
    if (last.type === `html-block` && last.children.length > 0) {
      const para = new SyntaxNode(`paragraph`, ``);
      this.syntaxTree.appendChild(para);
      return para;
    }
    return undefined;
  }

  /**
   * Loads markdown content into the editor.
   * @param {string} markdown - The markdown content to load
   * @param {number[]} [cursorPath] - Where to place the cursor, as
   *   {@link SyntaxTree.getPathToCursor} gives it, instead of at the start
   */
  async loadMarkdown(markdown, cursorPath) {
    // Normalise excessive blank lines so that toMarkdown() / toBareText()
    // always produce exactly one blank line between blocks.
    const normalised = markdown.replace(/\n{3,}/g, `\n\n`);
    this.syntaxTree = await parser.parseDocument(normalised);
    this.syntaxTree.convertHtmlEntities();
    this.nameScriptsRelative();

    // Ensure there is at least one node so the editor is never empty
    if (this.syntaxTree.children.length === 0) {
      const node = new SyntaxNode(`paragraph`, ``);
      this.syntaxTree.appendChild(node);
    }

    // Ensure the document doesn't end with a container html-block
    // (the user would have no way to place the cursor after it in
    // writing view).
    this.ensureTrailingParagraph();

    const first = this.syntaxTree.children[0];
    this.syntaxTree.treeCursor = { nodeId: first.id, offset: 0 };
    this.syntaxTree.setCursorPath(cursorPath ?? null);

    this.undoManager.clear();
    this.setUnsavedChanges(false);

    // Rewrite absolute image paths to relative when the setting is enabled,
    // then render.  Because the rewrite is async (IPC round-trip) we render
    // once immediately and incrementally update only the image nodes whose
    // paths changed after the rewrite completes.
    this.fullRenderAndPlaceCursor();
    this.container.focus();
    this.imageHelper.rewriteImagePaths().then((changedIds) => {
      if (changedIds.length > 0) {
        this.renderNodesAndPlaceCursor({ updated: changedIds });
      }
    });
  }

  /**
   * Gets the current document as markdown.
   * @returns {string}
   */
  getMarkdown() {
    return this.syntaxTree?.toMarkdown() ?? ``;
  }

  /**
   * Resets the editor to an empty document.
   */
  reset() {
    this.syntaxTree = new SyntaxTree();
    const node = new SyntaxNode(`paragraph`, ``);
    this.syntaxTree.appendChild(node);
    this.syntaxTree.treeCursor = { nodeId: node.id, offset: 0 };
    this.undoManager.clear();
    this.currentFilePath = undefined;
    this.setUnsavedChanges(false);
    this.fullRenderAndPlaceCursor();
  }

  /**
   * Returns the renderer for a given view mode.
   * @param {ViewMode} mode
   * @returns {SourceRendererV2|WritingRenderer}
   */
  getRendererForMode(mode) {
    return mode === `source` ? this.sourceRendererV2 : this.writingRenderer;
  }

  /**
   * Sets the view mode.
   * @param {ViewMode} mode
   */
  async setViewMode(mode) {
    if (!VIEW_MODES.includes(mode)) {
      console.warn(`Invalid view mode: ${mode}`);
      return;
    }

    // Nothing to do if already in the requested mode.
    if (mode === this.viewMode) return;

    // Perform all steps related to leaving the current view.
    const switchData = await this.renderer.leaveView();

    // At this point, the old view is "dead"; perform any tasks
    // that should happen after "switching away from" the current
    // view, but before "switching to" the requested view.
    this.transitionView(mode, switchData);

    // At this point we have everything ready to switch over.
    this.renderer = this.getRendererForMode(mode);
    this.renderer.enterView(switchData);
  }

  /**
   * Hook for transition-specific work between leaving one view and
   * entering another.  Currently a no-op; exists so that future
   * cross-view transitions can be handled without touching renderers.
   * @param {ViewMode} _mode - the target view mode
   * @param {ViewSwitchData} _switchData
   */
  transitionView(_mode, _switchData) {
    // Nothing to do for the current set of view modes.
  }

  /**
   * Returns the formatter appropriate for the current view mode.
   * @returns {Formatter}
   */
  getFormatter() {
    if (this.viewMode === `source`) return this.sourceFormatter;
    return this.treeFormatter;
  }

  /**
   * The tree cursor's offset into the document's markdown.
   * @returns {number | undefined}
   */
  caretOffset() {
    if (!this.syntaxTree?.treeCursor) return undefined;
    const offset = cursorToAbsoluteOffset(
      this.syntaxTree,
      this.syntaxTree.treeCursor,
      this.buildMarkdownLine.bind(this),
      this.getPrefixLength.bind(this),
    );
    return offset < 0 ? undefined : offset;
  }

  /**
   * The tree cursor at an offset into the document's markdown, or the
   * start of the first node when the offset is out of range.
   * @param {number} offset
   * @returns {TreeCursor}
   */
  cursorAtOffset(offset) {
    const tree = /** @type {SyntaxTree} */ (this.syntaxTree);
    return (
      absoluteOffsetToCursor(tree, offset, this.getPrefixLength.bind(this)) ?? {
        nodeId: tree.children[0].id,
        offset: 0,
      }
    );
  }

  /** Undoes the last action. */
  async undo() {
    const change = this.undoManager.undo();
    if (change) await this.showFromHistory(change.before, caretAfterUndo(change));
  }

  /** Redoes the last undone action. */
  async redo() {
    const change = this.undoManager.redo();
    if (change) await this.showFromHistory(change.after, caretAfterRedo(change));
  }

  /**
   * Shows a document from the undo history, with the caret at an offset
   * into its markdown. The writing view parses it, puts its blocks in place
   * of the blocks that differ from it, draws only those again, and sets the
   * document's CSS to its CSS and the document's scripts to its scripts.
   * @param {string} markdown
   * @param {number} caret
   */
  async showFromHistory(markdown, caret) {
    if (this.viewMode === `source`) {
      this.sourceRendererV2.showContent(markdown, caret);
      this.setUnsavedChanges(true);
      return;
    }
    const tree = await parser.parseDocument(markdown);
    if (tree.children.length === 0) {
      tree.appendChild(new SyntaxNode(`paragraph`, ``));
    }
    const current = this.syntaxTree;
    if (!current) return;
    const hints = current.replaceChangedChildren(tree);
    this.setDocumentStyle(tree.style.attributes.rawContent ?? ``);
    current.scripts = tree.scripts;
    this.nameScriptsRelative();
    current.treeCursor = this.cursorAtOffset(caret);
    this.treeRange = undefined;
    this.renderNodesAndPlaceCursor(hints);
    this.setUnsavedChanges(true);
  }

  /**
   * Returns the shared ImageModal instance, creating it lazily.
   * Both the toolbar and editor use this to avoid duplicate dialogs.
   * @returns {ImageModal}
   */
  getImageModal() {
    return this.imageHelper.getImageModal();
  }

  /**
   * Inserts a new image node or updates the existing image node at the cursor.
   * @param {string} alt - Alt text
   * @param {string} src - Image source path or URL
   * @param {string} href - Optional link URL (empty string for no link)
   * @param {string} [style] - Optional inline style
   * @param {string} [className] - Optional class names
   */
  insertOrUpdateImage(alt, src, href, style = ``, className = ``) {
    this.imageHelper.insertOrUpdateImage(alt, src, href, style, className);
  }

  /**
   * Converts an absolute image path to a relative path.
   * @param {string} imagePath
   * @returns {Promise<string>}
   */
  async toRelativeImagePath(imagePath) {
    return this.imageHelper.toRelativeImagePath(imagePath);
  }

  /**
   * Rewrites absolute image paths to relative paths.
   * @returns {Promise<string[]>} IDs of nodes whose paths were rewritten.
   */
  async rewriteImagePaths() {
    return this.imageHelper.rewriteImagePaths();
  }

  /**
   * Inserts a new table node or updates the existing table node at the cursor.
   * @param {{rows: number, columns: number, cells: string[][]}} tableData
   */
  insertOrUpdateTable(tableData) {
    if (!this.syntaxTree) return;

    // Build markdown from the cells
    const markdown = this.tableManager.buildTableMarkdown(tableData);

    const before = this.syntaxTree.toMarkdown();
    const currentNode = this.getCurrentBlockNode();
    let renderHints;

    if (currentNode?.type === `table`) {
      // Update existing table
      currentNode.content = markdown;
      this.syntaxTree.treeCursor = { nodeId: currentNode.id, offset: 0 };
      renderHints = { updated: [currentNode.id] };
    } else {
      // Insert a new table node
      const tableNode = new SyntaxNode(`table`, markdown);

      if (currentNode) {
        const siblings = this.getSiblings(currentNode);
        const idx = siblings.indexOf(currentNode);
        if (currentNode.type === `paragraph` && currentNode.content === ``) {
          siblings.splice(idx, 1, tableNode);
          tableNode.parent = currentNode.parent;
          currentNode.parent = undefined;
          renderHints = { added: [tableNode.id], removed: [currentNode.id] };
        } else {
          siblings.splice(idx + 1, 0, tableNode);
          tableNode.parent = currentNode.parent;
          renderHints = { added: [tableNode.id] };
        }
      } else {
        this.syntaxTree.appendChild(tableNode);
        renderHints = { added: [tableNode.id] };
      }

      this.syntaxTree.treeCursor = { nodeId: tableNode.id, offset: 0 };
    }

    this.recordAndRender(before, renderHints);
  }

  /**
   * Changes the type of the current element.
   * @param {string} elementType
   */
  changeElementType(elementType) {
    const currentNode = this.getCurrentBlockNode();
    if (!currentNode || !this.syntaxTree) return;

    // Containers are structural nodes, not type-changeable.
    if (currentNode.isContainer()) return;

    // The Quote action takes the block out of its quote, or puts it in one.
    if (elementType === `blockquote`) {
      const before = this.getMarkdown();
      if (currentNode.parent?.type === `blockquote`) {
        this.liftOutOfQuote(currentNode);
      } else {
        this.wrapInQuote(currentNode);
      }
      SyntaxNode.mergeAdjacentQuotes(this.syntaxTree.children);
      this.undoManager.recordChange({ type: `changeType`, before, after: this.getMarkdown() });
      this.fullRenderAndPlaceCursor();
      this.setUnsavedChanges(true);
      return;
    }

    const beforeContent = this.getMarkdown();
    this.syntaxTree.changeNodeType(currentNode, elementType);

    this.undoManager.recordChange({
      type: `changeType`,
      before: beforeContent,
      after: this.getMarkdown(),
    });

    this.renderNodesAndPlaceCursor({ updated: [currentNode.id] });
    this.setUnsavedChanges(true);
  }

  /**
   * Toggles list formatting on the current node.
   *
   * - Non-list → list-item (of the requested kind)
   * - List-item of same kind → paragraph (toggle off)
   * - List-item of different kind → switch to new kind
   *
   * The three list kinds are:
   * - `'unordered'` — bullet list (`- text`)
   * - `'ordered'`   — numbered list (`1. text`)
   * - `'checklist'` — checklist (`- [ ] text` / `- [x] text`)
   *
   * @param {'unordered' | 'ordered' | 'checklist'} kind
   */
  async toggleList(kind) {
    const currentNode = this.getCurrentBlockNode();
    if (!currentNode || !this.syntaxTree) return;

    // Containers are structural nodes, not convertible.
    if (currentNode.isContainer()) return;

    const before = this.getMarkdown();

    /**
     * Returns the list kind for a list-item node.
     * @param {SyntaxNode} n
     * @returns {'unordered' | 'ordered' | 'checklist'}
     */
    const getListKind = (n) => {
      if (typeof n.attributes.checked === `boolean`) return `checklist`;
      return n.attributes.ordered ? `ordered` : `unordered`;
    };

    /**
     * Applies list-item attributes for a given kind.
     * @param {SyntaxNode} n
     * @param {'unordered' | 'ordered' | 'checklist'} k
     */
    const applyKind = (n, k) => {
      n.type = `list-item`;
      switch (k) {
        case `ordered`:
          n.attributes = {
            ordered: true,
            indent: n.attributes.indent || 0,
          };
          break;
        case `checklist`:
          n.attributes = {
            ordered: false,
            indent: n.attributes.indent || 0,
            checked: false,
          };
          break;
        default:
          n.attributes = { ordered: false, indent: n.attributes.indent || 0 };
          break;
      }
    };

    // Multi-node selection: convert each node in the range to a list item.
    if (this.treeRange && this.treeRange.startNodeId !== this.treeRange.endNodeId) {
      const nodes = this.getNodesInRange(this.treeRange.startNodeId, this.treeRange.endNodeId);

      // Detect nodes that live inside html-block containers.
      // Converting them requires dissolving their parent wrapper.
      const htmlBlockParents = new Set();
      for (const n of nodes) {
        if (n.parent && n.parent.type === `html-block`) {
          htmlBlockParents.add(n.parent);
        }
      }

      if (htmlBlockParents.size > 0) {
        const tagNames = [...htmlBlockParents]
          .map((p) => `<${/** @type {SyntaxNode} */ (p).attributes.tagName ?? `html`}>`)
          .join(`, `);
        const result = await /** @type {any} */ (globalThis).pageToBackendBridge?.confirmDialog({
          type: `warning`,
          title: `Destructive Conversion`,
          message: `This selection includes content inside HTML block elements (${tagNames}) that will be removed by this conversion.`,
          detail: `The HTML wrapper tags will be permanently lost. Do you want to proceed?`,
          buttons: [`Convert`, `Cancel`],
          defaultId: 0,
          cancelId: 1,
        });
        if (!result || result.response !== 0) return;

        for (const htmlBlock of htmlBlockParents) {
          const parent = /** @type {SyntaxNode} */ (htmlBlock);
          const treeChildren = this.syntaxTree.children;
          const idx = treeChildren.indexOf(parent);
          if (idx === -1) continue;
          const lifted = parent.children.slice();
          // Splice the children into the tree at the html-block's position
          treeChildren.splice(idx, 1, ...lifted);
          for (const child of lifted) {
            child.parent = undefined;
          }
        }
      }

      const updatedIds = [];
      for (const n of nodes) {
        if (n.isContainer()) continue;
        if (n.type === `table`) continue;
        applyKind(n, kind);
        updatedIds.push(n.id);
      }
      if (updatedIds.length === 0) return;

      this.treeRange = undefined;
      this.syntaxTree.treeCursor = {
        nodeId: updatedIds[0],
        blockNodeId: updatedIds[0],
        offset: 0,
      };
      this.undoManager.recordChange({
        type: `changeType`,
        before,
        after: this.getMarkdown(),
      });
      this.container.focus();
      this.renderNodesAndPlaceCursor({ updated: updatedIds });

      // Scroll the first converted node into view so the top of
      // the list is visible after a large multi-node conversion.
      const firstEl = this.container.querySelector(`[data-node-id="${updatedIds[0]}"]`);
      if (firstEl) {
        firstEl.scrollIntoView({ block: `nearest`, behavior: `instant` });
      }

      this.setUnsavedChanges(true);
      return;
    }

    // Single node toggle — when on a list item, affect the entire
    // contiguous run of list items (the "list").
    if (currentNode.type === `list-item`) {
      const siblings = this.getSiblings(currentNode);
      const run = this.getContiguousListRun(siblings, currentNode);
      const currentKind = getListKind(currentNode);

      if (currentKind === kind) {
        // Same list kind → convert entire run back to paragraphs
        for (const n of run) {
          n.type = `paragraph`;
          n.attributes = {};
        }
      } else {
        for (const n of run) {
          applyKind(n, kind);
        }
      }

      this.syntaxTree.treeCursor = {
        nodeId: currentNode.id,
        blockNodeId: currentNode.id,
        offset: this.syntaxTree.treeCursor?.offset ?? 0,
      };
      this.undoManager.recordChange({
        type: `changeType`,
        before,
        after: this.getMarkdown(),
      });
      this.container.focus();
      this.renderNodesAndPlaceCursor({ updated: run.map((n) => n.id) });
      this.setUnsavedChanges(true);
      return;
    }
    applyKind(currentNode, kind);

    this.syntaxTree.treeCursor = {
      nodeId: currentNode.id,
      blockNodeId: currentNode.id,
      offset: this.syntaxTree.treeCursor?.offset ?? 0,
    };
    this.undoManager.recordChange({
      type: `changeType`,
      before,
      after: this.getMarkdown(),
    });
    this.container.focus();
    this.renderNodesAndPlaceCursor({ updated: [currentNode.id] });
    this.setUnsavedChanges(true);
  }

  /**
   * Returns the contiguous run of `list-item` nodes surrounding `node`
   * within the given sibling list.
   *
   * @param {SyntaxNode[]} siblings
   * @param {SyntaxNode} node
   * @returns {SyntaxNode[]}
   */
  getContiguousListRun(siblings, node) {
    const idx = siblings.indexOf(node);
    let start = idx;
    let end = idx;
    while (start > 0 && siblings[start - 1].type === `list-item`) start--;
    while (end < siblings.length - 1 && siblings[end + 1].type === `list-item`) end++;
    return siblings.slice(start, end + 1);
  }

  /**
   * Gets all nodes between two node IDs (inclusive), walking the flat
   * top-level children of the syntax tree.
   *
   * @param {string} startId
   * @param {string} endId
   * @returns {SyntaxNode[]}
   */
  getNodesInRange(startId, endId) {
    if (!this.syntaxTree) return [];

    /**
     * Walks children (recursing into containers) and collects all leaf
     * block nodes between startId and endId.
     * @param {SyntaxNode[]} children
     * @param {{collecting: boolean, done: boolean}} state
     * @param {SyntaxNode[]} result
     */
    const walk = (children, state, result) => {
      for (const child of children) {
        if (state.done) break;
        if (child.isContainer()) {
          walk(child.children, state, result);
          continue;
        }
        if (child.id === startId) state.collecting = true;
        if (state.collecting) result.push(child);
        if (child.id === endId) {
          state.done = true;
          break;
        }
      }
    };

    const state = { collecting: false, done: false };
    /** @type {SyntaxNode[]} */
    const result = [];
    walk(this.syntaxTree.children, state, result);
    return result;
  }

  /**
   * The blocks with inline markup that the selection has text of, with the
   * offsets of the selected part of each.
   * @returns {{ node: SyntaxNode, start: number, end: number }[]}
   */
  getSelectedParts() {
    if (!this.treeRange) return [];
    const { startNodeId, startOffset, endNodeId, endOffset } = this.treeRange;
    return this.getNodesInRange(startNodeId, endNodeId)
      .filter((node) => INLINE_CONTENT_TYPES.has(node.type))
      .map((node) => ({
        node,
        start: node.id === startNodeId ? startOffset : 0,
        end: node.id === endNodeId ? endOffset : node.content.length,
      }))
      .filter(({ node, start, end }) => this.syntaxTree.hasText(node.content, start, end));
  }

  /**
   * Whether all of the selected text has a format.
   * @param {string} format
   * @returns {boolean}
   */
  selectionHasFormat(format) {
    const parts = this.getSelectedParts();
    return (
      parts.length > 0 &&
      parts.every(({ node, start, end }) =>
        this.syntaxTree.isFormatted(node.content, start, end, format),
      )
    );
  }

  /**
   * Applies formatting to the current selection, which stays selected.
   * @param {string} format
   */
  applyFormat(format) {
    if (!this.syntaxTree) return;

    // Use tree-coordinate selection (treeCursor / treeRange) — never
    // DOM-derived line/column data.
    const nodeId = this.getBlockNodeId();
    const node = this.getCurrentBlockNode();
    if (!nodeId || !node || !this.syntaxTree?.treeCursor) return;
    const beforeContent = this.getMarkdown();
    const updated = [];
    const { treeRange } = this;
    const severalBlocks =
      treeRange && (treeRange.startNodeId !== nodeId || treeRange.endNodeId !== nodeId);

    // Formatting does not change the text that is shown, so the selection
    // is kept by its place in that text.
    const shownRange =
      treeRange && (severalBlocks || INLINE_CONTENT_TYPES.has(node.type))
        ? this.cursorManager.convertRange(treeRange, rawOffsetToRenderedOffset)
        : undefined;

    if (severalBlocks) {
      const toggleOff = this.selectionHasFormat(format);
      for (const { node, start, end } of this.getSelectedParts()) {
        this.syntaxTree.applyFormat(node, start, end, format, toggleOff);
        updated.push(node.id);
      }
      if (updated.length === 0) return;
    } else {
      // Without a selection, pass the cursor position; applyFormat will
      // detect the word boundaries or existing format span.
      const { treeCursor } = this.syntaxTree;
      const startOffset = treeRange?.startOffset ?? treeCursor.offset;
      const endOffset = treeRange?.endOffset ?? treeCursor.offset;
      treeCursor.offset = this.syntaxTree.applyFormat(node, startOffset, endOffset, format);
      updated.push(nodeId);
    }

    this.undoManager.recordChange({
      type: `format`,
      before: beforeContent,
      after: this.getMarkdown(),
    });

    this.treeRange =
      shownRange && this.cursorManager.convertRange(shownRange, renderedOffsetToRawOffset);
    if (this.treeRange) {
      const { startNodeId, startOffset } = this.treeRange;
      this.syntaxTree.treeCursor = {
        nodeId: startNodeId,
        blockNodeId: startNodeId,
        offset: startOffset,
      };
    }

    this.renderNodes({ updated });
    this.isRendering = true;
    this.placeSelection();
    this.isRendering = false;
    this.setUnsavedChanges(true);
  }

  /**
   * Promotes all headings so that the top-most level becomes `#`.
   * E.g. if the shallowest heading is `###`, every heading loses two
   * leading `#` characters.
   */
  restructureHeadings() {
    if (!this.syntaxTree) return;

    const headingRe = /^heading(\d)$/;
    const headings = [];
    for (const node of this.syntaxTree.children) {
      const m = headingRe.exec(node.type);
      if (m) headings.push({ node, level: Number(m[1]) });
    }

    if (headings.length === 0) return;

    const minLevel = Math.min(...headings.map((h) => h.level));
    if (minLevel === 1) return;

    const before = this.getMarkdown();
    const shift = minLevel - 1;
    const updatedIds = [];

    for (const { node, level } of headings) {
      this.syntaxTree.changeNodeType(node, `heading${level - shift}`);
      updatedIds.push(node.id);
    }

    this.undoManager.recordChange({
      type: `restructureHeadings`,
      before,
      after: this.getMarkdown(),
    });

    this.renderNodesAndPlaceCursor({ updated: updatedIds });
    this.setUnsavedChanges(true);
  }

  /**
   * Sets whether there are unsaved changes.
   * @param {boolean} hasChanges
   */
  setUnsavedChanges(hasChanges) {
    this.hasUnsavedChanges = hasChanges;
    if (pageToBackendBridge) {
      pageToBackendBridge.setUnsavedChanges(hasChanges);
    }
    this.updateWindowTitle();
  }

  /**
   * Updates the window title to reflect the current state. Dispatches an
   * 'editor:fileStateChanged' event from the editor's container for other
   * components.
   */
  updateWindowTitle() {
    const fileName = this.currentFilePath ? this.currentFilePath.split(/[\\/]/).pop() : `Untitled`;
    const modified = this.hasUnsavedChanges ? ` •` : ``;
    document.title = `${fileName}${modified} - Markdown Editor`;

    this.container.dispatchEvent(
      new CustomEvent(`editor:fileStateChanged`, {
        bubbles: true,
        detail: {
          filePath: this.currentFilePath,
          modified: this.hasUnsavedChanges,
        },
      }),
    );
  }
}
