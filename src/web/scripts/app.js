/// <reference path="../../types.d.ts" />

import { crc32 } from './editor/crc32.js';
import { cursorToAbsoluteOffset } from './editor/managers/cursor-persistence.js';
import { Editor } from './editor/index.js';
import { initPageResizeHandles } from './editor/page-resize.js';
import { KeyboardHandler } from './editor/handlers/keyboard-handler.js';
import { MenuHandler } from './editor/handlers/menu-handler.js';
import {
  applyColors,
  applyHighlightActiveElement,
  applyMargins,
  applyPageWidth,
} from './utility/preferences/preferences-modal.js';
import { SearchBar } from './utility/search/search-bar.js';
import { StyleEditorWindow } from './utility/style-editor/style-editor-window.js';
import { TabBar, getDisambiguatedLabels } from './utility/tab-bar/tab-bar.js';
import { TableOfContents } from './utility/toc/toc.js';
import { Toolbar } from './utility/toolbar/toolbar.js';
import { AppData } from './editor/types.js';

/** @typedef {import('./editor/types.js').DocumentParts} DocumentParts */

const { pageToBackendBridge } = window;

/**
 * Main application class.
 * Coordinates all editor components.
 */
class App extends AppData {
  constructor() {
    super();
    /** @type {AppSettings} */
    this.settings = {};
  }

  /**
   * Initializes the application.
   */
  async initialize() {
    // WebView2, the webview on Windows, lets the stylesheet give an audio
    // element's play button pointer events of its own; the WebKit
    // webviews give its controls the element's.
    document.documentElement.toggleAttribute(
      `data-audio-play-button`,
      navigator.platform.startsWith(`Win`),
    );

    // WebKitGTK, the webview on Linux, has the rules of the page's `@scope`
    // rules written once more without `@scope`, by a module only it loads.
    if (navigator.platform.includes(`Linux`) && navigator.vendor.startsWith(`Apple`)) {
      const scopes = await import(`./editor/renderers/writing/webkitgtk-scopes.js`);
      scopes.repeatScopedRulesOfPage();
    }

    this.settings = pageToBackendBridge.settings ?? this.settings;
    this.applyPageSettings();

    // The page of the first tab's document, which the app's page starts
    // with, inside the wrapper of what that document has of its own.
    const editorContainer = /** @type {HTMLElement | null} */ (document.querySelector(`.editor`));

    if (!editorContainer) {
      console.error(`Required container elements not found`);
      return;
    }

    // Initialize editor with the original contenteditable div
    this.editor = new Editor(editorContainer, this.settings);
    await this.editor.initialize();

    // Initialize page resize handles (writing mode only).
    // Store the retarget function so tab switches can update the handles.
    this.retargetResizeHandles = initPageResizeHandles(editorContainer);

    // The window for the document's CSS, which the app's Edit Style button
    // opens and closes
    this.styleEditor = new StyleEditorWindow(this.editor);
    this.setViewMode(this.editor.viewMode);

    // The app's view switch and the view shortcut switch the view
    document.addEventListener(`view:toggle`, () => this.toggleViewMode());

    // Initialize handlers
    this.menuHandler = new MenuHandler(this.editor, this);

    this.keyboardHandler = new KeyboardHandler(this.editor);
    this.keyboardHandler.initialize();

    // Initialize search bar
    this.searchBar = new SearchBar(this.editor);
    this.searchBar.initialize();

    document.addEventListener(`search:open`, () => {
      this.searchBar?.open();
    });

    document.addEventListener(`search:close`, () => {
      if (this.searchBar?.isOpen) this.searchBar.close();
    });

    this.trackWindowMinimum();

    // Give the first tab's document, on the initial .editor element, its
    // button bar and its table of contents
    const firstTabId = this.nextTabId();
    this.addDocument(firstTabId, editorContainer);
    this.applyNumbering();

    // Initialize the tabs, which the app draws in its tab bar
    this.tabBar = new TabBar();
    this.tabBar.addTab(firstTabId, undefined, true);

    // Handle a tab dragged to another place in the app's tab bar
    document.addEventListener(`tab:move`, (e) => {
      const detail = /** @type {CustomEvent} */ (e).detail;
      this.tabBar?.moveTab(detail.tabId, detail.index);
      this.notifyOpenFiles();
    });

    document.addEventListener(`contextmenu`, (event) => this.keepContextMenuToDocument(event));

    // Keep cursor position in sync with the main process so that
    // saveOpenFiles() always has a fresh offset.  Debounce to avoid
    // excessive IPC on rapid cursor movement.
    document.addEventListener(`selectionchange`, () => {
      if (this.cursorDebounce) clearTimeout(this.cursorDebounce);
      this.cursorDebounce = setTimeout(() => this.notifyOpenFiles(), 500);
    });

    // Flush any pending cursor update before the window closes so
    // that saveOpenFiles() in main always has the latest offset.
    window.addEventListener(`beforeunload`, () => {
      if (this.cursorDebounce) {
        clearTimeout(this.cursorDebounce);
        this.cursorDebounce = undefined;
      }
      this.notifyOpenFiles();
    });

    // Keep tab bar in sync with editor file state
    document.addEventListener(`editor:fileStateChanged`, (e) => {
      const detail = /** @type {CustomEvent} */ (e).detail;
      if (this.tabBar?.activeTabId && detail) {
        this.tabBar.updateTabPath(this.tabBar.activeTabId, detail.filePath);
        this.tabBar.setModified(this.tabBar.activeTabId, detail.modified);
        this.scheduleNotifyOpenFiles();
      }
    });

    // Handle session restore after close-and-reopen: wait for
    // the document and ToC to be fully loaded, then restore the
    // cursor position and ToC heading highlight.
    document.addEventListener(`session:restore`, (e) => {
      const detail = /** @type {CustomEvent} */ (e).detail;
      if (detail) {
        this.queueFileAction(() => this.restoreSession(detail));
      }
    });

    // Handle file switching from the View menu
    document.addEventListener(`view:switchFile`, (e) => {
      const detail = /** @type {CustomEvent} */ (e).detail;
      this.queueFileAction(() => {
        if (detail?.tabId) {
          this.switchToTab(detail.tabId);
        } else if (detail?.filePath && this.tabBar) {
          const tab = this.tabBar.tabs.find((t) => t.filePath === detail.filePath);
          if (tab) {
            this.switchToTab(tab.id);
          }
        }
      });
    });

    // Handle File → New: create a new tab with an empty document
    document.addEventListener(`file:new`, async () => {
      await this.createNewTab(undefined, ``);
    });

    // Handle File → Load / Open Recent: open in a new tab (or switch
    // to an existing tab if the file is already open)
    document.addEventListener(`file:loaded`, (e) => {
      const detail = /** @type {CustomEvent} */ (e).detail;
      if (!detail) return;
      this.queueFileAction(async () => {
        const filePath = detail.filePath || undefined;
        // If this file is already open in another tab, switch to it
        if (filePath && this.tabBar) {
          const existing = this.tabBar.tabs.find((t) => t.filePath === filePath);
          if (existing) {
            this.switchToTab(existing.id);
            return;
          }
        }

        // If the active tab is a pristine empty document, reuse it
        // instead of opening a new tab alongside it
        if (this.isActiveTabPristine()) {
          await this.loadIntoCurrentTab(filePath, detail.content ?? ``, detail.cursorPath);
        } else {
          await this.createNewTab(filePath, detail.content ?? ``, detail.cursorPath);
        }
      });
    });

    // Handle File → Save: save the active document
    document.addEventListener(`file:save`, () => {
      this.menuHandler?.handleSave();
    });

    // Handle File → Close: close the active tab, and the close button of
    // a tab in the app's tab bar: close that tab
    document.addEventListener(`file:close`, (e) => {
      const tabId = /** @type {CustomEvent} */ (e).detail?.tabId ?? this.tabBar?.activeTabId;
      if (tabId) {
        this.closeTab(tabId);
      }
    });

    document.addEventListener(`settings:changed`, () => this.update());

    document.addEventListener(`view:toggleTocNumbering`, () =>
      this.toggleNumbering(`tocNumbering`),
    );
    document.addEventListener(`view:toggleSectionNumbering`, () =>
      this.toggleNumbering(`sectionNumbering`),
    );

    // Expose API for main process queries
    this.exposeEditorAPI();

    // Menu actions sent before now, such as a file named on the command
    // line, are delivered as soon as the handler registers, so it
    // registers once every listener they reach exists.
    this.menuHandler.initialize();
  }

  /**
   * Keeps the page from getting smaller than leaves the document area of
   * the active tab's document room for its toolbar, as the document area
   * and the toolbar of any document change size.
   */
  trackWindowMinimum() {
    let sent = ``;
    this.windowMinimum = new ResizeObserver(() => {
      const toolbar = this.activeDocument?.toolbar;
      if (!toolbar) return;
      const { documentArea } = toolbar;
      const needed = toolbar.requiredArea();
      const width = Math.ceil(window.innerWidth - documentArea.clientWidth + needed.width);
      const height = Math.ceil(window.innerHeight - documentArea.clientHeight + needed.height);
      if (`${width}x${height}` === sent) return;
      sent = `${width}x${height}`;
      pageToBackendBridge.setWindowMinimum(width, height, window.innerWidth, window.innerHeight);
    });
  }

  /**
   * The order in which modes cycle when the view is switched.
   * @type {ViewMode[]}
   */
  static VIEW_MODE_CYCLE = [`writing`, `source`];

  /**
   * The mode the view switches to from a mode.
   * @param {string} mode
   * @returns {ViewMode}
   */
  static nextViewMode(mode) {
    const cycle = App.VIEW_MODE_CYCLE;
    return cycle[(cycle.indexOf(/** @type {ViewMode} */ (mode)) + 1) % cycle.length];
  }

  /**
   * Switches the editor to the view after the one it shows.
   */
  async toggleViewMode() {
    const newMode = App.nextViewMode(this.editor.viewMode);
    await this.editor.setViewMode(newMode);
    this.setViewMode(newMode);
  }

  /**
   * Tells the app the view mode, which its view switch and its Edit Style
   * button follow, and closes the Edit Style window in any view but the
   * writing view. Call this after the view mode changes.
   * @param {string} mode
   */
  setViewMode(mode) {
    pageToBackendBridge.notifyViewMode(mode);
    if (mode !== `writing`) this.styleEditor.close();
  }

  /**
   * What the active tab's document has of its own in the page.
   * @returns {DocumentParts | undefined}
   */
  get activeDocument() {
    return this.documents.get(this.tabBar?.activeTabId ?? ``);
  }

  /**
   * Adds the elements of a new document to the page, after those of the
   * documents it has: a wrapper that holds the document's table of contents
   * sidebar and its document area, in which its scroll container holds its
   * page.
   * @returns {HTMLElement} The document's page.
   */
  createPage() {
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
    page.dataset.viewMode = this.editor.viewMode;
    scrollContainer.appendChild(page);
    documentArea.appendChild(scrollContainer);
    wrapper.append(sidebar, documentArea);

    const last = [...this.documents.values()].pop();
    if (last) last.wrapper.after(wrapper);
    else document.getElementById(`app`)?.prepend(wrapper);
    return page;
  }

  /**
   * Makes a page the page of a tab's document: has the editor draw in it,
   * and gives the document a button bar and a table of contents of its
   * own, in the wrapper the page is in.
   * @param {string} tabId
   * @param {HTMLElement} page
   * @returns {DocumentParts}
   */
  addDocument(tabId, page) {
    const scrollContainer = /** @type {HTMLElement} */ (page.parentElement);
    const documentArea = /** @type {HTMLElement} */ (scrollContainer.parentElement);
    const wrapper = /** @type {HTMLElement} */ (documentArea.parentElement);
    const sidebar = /** @type {HTMLElement} */ (wrapper.querySelector(`.toc-sidebar`));

    this.editor.swapContainer(page);
    this.retargetResizeHandles?.(page);

    const toolbar = new Toolbar(documentArea, this.editor, this.settings);
    toolbar.initialize();

    const toc = new TableOfContents(sidebar, this.editor, this.settings);
    toc.widthLimit = () => toc.getWidth() + toolbar.spareWidth();
    toc.initialize();
    toc.setNumbered(this.numberingShown(`tocNumbering`));

    this.windowMinimum?.observe(documentArea);
    this.windowMinimum?.observe(toolbar.toolbarElement);

    const parts = { wrapper, page, scrollContainer, toolbar, toc };
    this.documents.set(tabId, parts);
    return parts;
  }

  /**
   * Takes what a tab's document has of its own off the page.
   * @param {string} tabId
   */
  removeDocument(tabId) {
    const parts = this.documents.get(tabId);
    if (!parts) return;
    this.windowMinimum?.unobserve(parts.toolbar.documentArea);
    this.windowMinimum?.unobserve(parts.toolbar.toolbarElement);
    parts.toc.destroy();
    parts.toolbar.destroy();
    parts.wrapper.remove();
    this.documents.delete(tabId);
  }

  /**
   * Gives the page the page width, margins, colors and highlight of the
   * active element that the app's settings ask for.
   */
  applyPageSettings() {
    const { pageWidth, margins, colors, highlightActiveElement } = this.settings;
    if (pageWidth) applyPageWidth(pageWidth);
    if (margins) applyMargins(margins);
    if (colors) applyColors(colors);
    if (highlightActiveElement !== undefined) {
      applyHighlightActiveElement(!!highlightActiveElement);
    }
  }

  /**
   * Draws the page again with the app's settings after they change.
   */
  update() {
    this.applyPageSettings();
    this.editor?.update();
    for (const parts of this.documents.values()) parts.toc.update();
    this.applyNumbering();
    for (const parts of this.documents.values()) parts.toolbar.update();
    if (this.editor) this.retargetResizeHandles?.(this.editor.container);
  }

  /**
   * Whether the numbers of a numbering setting show: as the View menu last
   * chose, or else as the setting says, which is on unless it is off.
   * @param {string} key
   * @returns {boolean}
   */
  numberingShown(key) {
    return this.numberingChoices[key] ?? this.settings[key] !== false;
  }

  /**
   * Shows the numbers of a numbering setting if they are hidden, and hides
   * them if they show, leaving the setting as it is.
   * @param {string} key
   */
  toggleNumbering(key) {
    this.numberingChoices[key] = !this.numberingShown(key);
    this.applyNumbering();
  }

  /**
   * Shows or hides the section numbers of the headings and of the table of
   * contents, and reports which show for the View menu.
   */
  applyNumbering() {
    const sections = this.numberingShown(`sectionNumbering`);
    const toc = this.numberingShown(`tocNumbering`);
    document.body.classList.toggle(`with-section-numbering`, sections);
    for (const parts of this.documents.values()) parts.toc.setNumbered(toc);
    pageToBackendBridge.notifyNumbering(toc, sections);
  }

  /**
   * Shows no menu for a right-click outside the document: the app's UI has
   * no document menu, and the webview's own menu never shows. A right-click
   * in the document is left to the document's menu.
   * @param {MouseEvent} event
   */
  keepContextMenuToDocument(event) {
    const target = event.target;
    if (target instanceof Element && target.closest(`.editor`)) return;
    event.preventDefault();
  }

  /**
   * Generates a unique tab identifier.
   * @returns {string}
   */
  nextTabId() {
    this.tabCounter++;
    return `tab-${this.tabCounter}`;
  }

  /**
   * Saves the current editor state for the active tab.
   */
  saveCurrentState() {
    const tabId = this.tabBar?.activeTabId;
    const shown = this.activeDocument;
    if (!tabId || !shown || !this.editor) return;

    const md = this.editor.getMarkdown();
    let absOffset = 0;
    if (this.editor.syntaxTree?.treeCursor) {
      absOffset = cursorToAbsoluteOffset(
        this.editor.syntaxTree,
        this.editor.syntaxTree.treeCursor,
        this.editor.buildMarkdownLine.bind(this.editor),
        this.editor.getPrefixLength.bind(this.editor),
      );
    }

    const hash = crc32(md);

    // Capture the currently highlighted ToC heading so it can be
    // restored without recomputing viewport-based highlighting.
    let tocHeadingId = shown.toc.lockedHeadingId;
    if (!tocHeadingId) {
      const activeLink = shown.toc.container.querySelector(`.toc-active`);
      if (activeLink) {
        tocHeadingId = /** @type {HTMLElement} */ (activeLink).dataset.nodeId;
      }
    }

    this.documentStates.set(tabId, {
      content: md,
      filePath: this.editor.currentFilePath,
      modified: this.editor.hasUnsavedChanges,
      cursor: this.editor.syntaxTree?.treeCursor
        ? { ...this.editor.syntaxTree.treeCursor }
        : undefined,
      cursorOffset: absOffset,
      contentHash: hash,
      syntaxTree: this.editor.syntaxTree,
      treeRange: this.editor.treeRange ? { ...this.editor.treeRange } : undefined,
      scrollTop: shown.scrollContainer.scrollTop,
      tocActiveHeadingId: tocHeadingId,
      undoStack: [...this.editor.undoManager.undoStack],
      redoStack: [...this.editor.undoManager.redoStack],
    });

    shown.wrapper.classList.add(`tab-hidden`);
  }

  /**
   * Restores the editor state for a given tab.
   * @param {string} tabId
   */
  restoreState(tabId) {
    if (!this.editor) return;

    const target = this.documents.get(tabId);
    const state = this.documentStates.get(tabId);

    if (target) {
      const targetContainer = target.page;
      const toc = target.toc;

      // Suppress the ToC's scroll handler while we swap containers
      toc.programmaticScroll = true;

      // Swap the editor to the target tab's page, and show all that is
      // the tab's document's own
      const previousContainer = this.editor.container;
      this.editor.swapContainer(targetContainer);
      if (previousContainer !== targetContainer) previousContainer.blur();
      target.wrapper.classList.remove(`tab-hidden`);

      // Re-target resize handles to the new container
      if (this.retargetResizeHandles) {
        this.retargetResizeHandles(targetContainer);
      }

      // Restore editor state
      if (state) {
        this.editor.currentFilePath = state.filePath;
        this.editor.syntaxTree = state.syntaxTree;
        if (this.editor.syntaxTree)
          this.editor.syntaxTree.treeCursor = state.cursor ? { ...state.cursor } : null;
        this.editor.lastRenderedNodeId = this.editor.syntaxTree?.treeCursor?.nodeId;
        this.editor.undoManager.undoStack = [...state.undoStack];
        this.editor.undoManager.redoStack = [...state.redoStack];
        this.editor.setUnsavedChanges(state.modified);
      }
      this.editor.applyDocumentStyle();
      this.styleEditor.refresh();

      // Restore scroll position on the document's scroll container.
      // If scrollTop is 0 but we have a saved ToC heading, scroll
      // to that heading instead — this happens after a session
      // restore where the tab was loaded fresh (scrollTop reset
      // to 0) but the heading was preserved.
      if (state) {
        if (state.scrollTop) {
          target.scrollContainer.scrollTop = state.scrollTop;
        } else if (state.tocActiveHeadingId) {
          const el = this.editor.container.querySelector(
            `[data-node-id="${state.tocActiveHeadingId}"]`,
          );
          if (el) {
            el.scrollIntoView({ block: `start` });
          }
        }
      }

      // Place cursor/selection and focus.  The DOM and syntax
      // tree are identical — nothing changed — so just set the
      // browser selection.  Suppress selectionchange so the event
      // handler doesn't trigger a spurious re-render.
      // The selection is put in the tab once the tab has been drawn,
      // unless it is in the tab by then.
      this.editor.treeRange = state?.treeRange ? { ...state.treeRange } : undefined;
      requestAnimationFrame(() =>
        setTimeout(() => {
          const editor = this.editor;
          if (!editor || editor.container !== targetContainer) return;
          if (targetContainer.contains(document.getSelection()?.anchorNode ?? null)) return;
          editor.isRendering = true;
          if (editor.treeRange) {
            editor.placeSelection();
          } else {
            editor.placeCursor();
          }
          editor.container.focus({ preventScroll: true });
          editor.isRendering = false;
        }),
      );

      // Lock the ToC to the heading that was active when we
      // left this tab so refresh() doesn't recompute it from
      // viewport geometry.
      toc.lockedHeadingId = state?.tocActiveHeadingId;
      toc.resume();
      // Keep the programmatic-scroll flag active until the
      // next frame: scroll events from scrollTop / placeCursor
      // are dispatched asynchronously and would otherwise clear
      // the locked heading.
      requestAnimationFrame(() => {
        toc.programmaticScroll = false;
      });
    } else {
      this.editor.reset();
    }
  }

  /**
   * Returns true when the active tab is an untouched empty document —
   * no file path, no unsaved changes, and no content.  Loading a file
   * into such a tab should reuse it rather than opening a second tab.
   * @returns {boolean}
   */
  isActiveTabPristine() {
    if (!this.editor || !this.tabBar?.activeTabId) return false;

    const tab = this.tabBar.tabs.find((t) => t.id === this.tabBar?.activeTabId);
    if (!tab) return false;

    return (
      !tab.filePath && !this.editor.hasUnsavedChanges && this.editor.getMarkdown().trim() === ``
    );
  }

  /**
   * Runs a file action once every file action queued before it has
   * finished, so that files loaded, switched to and restored by menu
   * actions are handled one after the other, in the order they arrived.
   * @param {() => void | Promise<void>} action
   */
  queueFileAction(action) {
    this.fileActions = this.fileActions.then(action).catch((error) => {
      console.error(error);
    });
  }

  /**
   * Restores the ToC heading after a session restore, and the cursor of
   * background tabs; the active tab's file was loaded at its cursor.
   * Waits for the document and ToC to be fully loaded before applying.
   * For the active tab, restores live. For background tabs, patches
   * their saved document state.
   * @param {Array<{filePath: string, active: boolean, cursorPath?: number[], tocHeadingPath?: number[]}>} entries
   */
  restoreSession(entries) {
    const tryRestore = () => {
      // Wait for the syntax tree to be parsed
      if (!this.editor?.syntaxTree?.children?.length) {
        requestAnimationFrame(tryRestore);
        return;
      }

      // Wait for the ToC to have rendered its links
      const toc = this.activeDocument?.toc;
      const tocLinks = toc?.container.querySelectorAll(`.toc-link`);
      if (!tocLinks?.length) {
        requestAnimationFrame(tryRestore);
        return;
      }

      // Restore background tabs by patching their document states
      for (const entry of entries) {
        if (entry.active) continue;

        // Find the tab for this file
        const tab = this.tabBar?.tabs.find((t) => t.filePath === entry.filePath);
        if (!tab) continue;

        const state = this.documentStates.get(tab.id);
        if (!state?.syntaxTree) continue;

        // Restore cursor on the background tab's syntax tree
        if (entry.cursorPath) {
          state.syntaxTree.setCursorPath(entry.cursorPath);
          state.cursor = state.syntaxTree.treeCursor
            ? { ...state.syntaxTree.treeCursor }
            : undefined;
        }

        // Restore ToC heading for the background tab
        if (entry.tocHeadingPath) {
          const node = state.syntaxTree.getNodeAtPath(entry.tocHeadingPath);
          if (node) {
            state.tocActiveHeadingId = node.id;
          }
        }
      }

      // Restore the active tab live
      const activeEntry = entries.find((e) => e.active) ?? entries[0];
      if (!activeEntry) return;

      // Lock the ToC heading BEFORE any re-render so that
      // MutationObserver-triggered refresh() respects it.
      let tocNode;
      if (activeEntry.tocHeadingPath && toc) {
        tocNode = this.editor.syntaxTree.getNodeAtPath(activeEntry.tocHeadingPath);
        if (tocNode) {
          toc.programmaticScroll = true;
          toc.lockedHeadingId = tocNode.id;
          toc.setActiveLink(tocNode.id);
        }
      }

      // The active tab's file was loaded with its cursor at the saved
      // path and the view scrolled to it.
      requestAnimationFrame(() => {
        if (toc) {
          toc.programmaticScroll = false;
        }
      });
    };

    requestAnimationFrame(tryRestore);
  }

  /**
   * Scrolls the element for the given tree node into view within the
   * scroll container.
   * @param {string} nodeId
   */
  scrollToNode(nodeId) {
    if (!this.editor) return;
    requestAnimationFrame(() => {
      const el = this.editor?.container.querySelector(`[data-node-id="${nodeId}"]`);
      if (el) {
        el.scrollIntoView({ block: `start` });
      }
    });
  }

  /**
   * Scrolls the element for the node the cursor is in to the top of the
   * scroll container.
   */
  scrollToCursor() {
    const nodeId = this.editor?.syntaxTree?.treeCursor?.nodeId;
    if (nodeId) this.scrollToNode(nodeId);
  }

  /**
   * Loads a file into the current (active) tab, replacing its content
   * without creating a new tab, with the cursor at the path given, if any,
   * and the block it is in at the top of the view.
   * @param {string} filePath
   * @param {string} content
   * @param {number[]} [cursorPath]
   */
  async loadIntoCurrentTab(filePath, content, cursorPath) {
    if (!this.editor || !this.tabBar?.activeTabId) return;

    this.tabBar.updateTabPath(this.tabBar.activeTabId, filePath);

    this.editor.currentFilePath = filePath;
    await this.editor.loadMarkdown(content, cursorPath);
    if (cursorPath) this.scrollToCursor();

    this.editor.updateWindowTitle();

    this.notifyOpenFiles();
  }

  /**
   * Creates a new tab and loads content into it, with the cursor at the
   * path given, if any, and the block it is in at the top of the view.
   * @param {string | undefined} filePath
   * @param {string} content
   * @param {number[]} [cursorPath]
   */
  async createNewTab(filePath, content, cursorPath) {
    if (!this.editor || !this.tabBar) return;

    // Save the current tab's state before switching
    this.saveCurrentState();

    const tabId = this.nextTabId();
    this.tabBar.addTab(tabId, filePath, true);

    // Add a page for this tab's document, with a button bar and a table
    // of contents of its own, and swap the editor to it
    const added = this.addDocument(tabId, this.createPage());

    // Load the new content into the editor
    this.editor.currentFilePath = filePath;
    await this.editor.loadMarkdown(content, cursorPath);

    // Have the document's ToC pick up the freshly rendered content.
    added.toc.resume();

    // Reset scroll for the new tab
    added.scrollContainer.scrollTop = 0;
    if (cursorPath) this.scrollToCursor();

    this.editor.updateWindowTitle();

    this.notifyOpenFiles();
  }

  /**
   * Switches to a different tab, saving and restoring state.
   * @param {string} tabId
   */
  switchToTab(tabId) {
    if (!this.editor || !this.tabBar) return;
    if (tabId === this.tabBar.activeTabId) {
      // Already on this tab — just ensure the ToC reflects
      // the current container (needed after multi-file restore).
      this.activeDocument?.toc.resume();
      return;
    }

    // Save current tab's state
    this.saveCurrentState();

    // Activate the new tab
    this.tabBar.setActiveTab(tabId);

    // Restore the target tab's state
    this.restoreState(tabId);

    this.scheduleNotifyOpenFiles();
  }

  /**
   * Closes a tab. If the document has unsaved changes, prompts the
   * user to save, discard, or cancel before closing.
   * If it's the last tab, resets to a fresh untitled document.
   * @param {string} tabId
   */
  async closeTab(tabId) {
    if (!this.tabBar || !this.editor) return;

    const tab = this.tabBar.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    // Check whether this tab has unsaved changes.  For the active
    // tab we ask the editor directly; for background tabs we check
    // the saved document-state snapshot.
    const isActive = tabId === this.tabBar.activeTabId;
    const isModified = isActive
      ? this.editor.hasUnsavedChanges
      : (this.documentStates.get(tabId)?.modified ?? false);

    if (isModified && pageToBackendBridge) {
      // If we're closing a background tab, switch to it first so
      // the user can see what they're being asked about.
      if (!isActive) {
        this.switchToTab(tabId);
      }

      const { action } = await pageToBackendBridge.confirmClose();

      if (action === `cancel`) return;

      if (action === `save`) {
        const content = this.editor.getMarkdown();
        const result = await pageToBackendBridge.saveFile(content);
        if (!result.success) return; // save dialog was cancelled
      }
      // 'discard' falls through to the removal below
    }

    this.documentStates.delete(tabId);

    // Remove all that is the tab's document's own from the DOM
    this.removeDocument(tabId);

    // Re-check active state — it may have changed if we switched above
    const wasActive = tabId === this.tabBar.activeTabId;
    this.tabBar.removeTab(tabId);

    if (this.tabBar.tabs.length === 0) {
      // Last tab was closed — create a fresh untitled tab
      const newId = this.nextTabId();
      this.tabBar.addTab(newId, undefined, true);

      // Add a page for the fresh tab's document, with a button bar and a
      // table of contents of its own, and swap the editor to it
      const added = this.addDocument(newId, this.createPage());

      this.editor.reset();
      added.toc.resume();
    } else if (wasActive && this.tabBar.activeTabId) {
      // removeTab already picked a new active tab; restore its state
      this.restoreState(this.tabBar.activeTabId);
    }

    this.notifyOpenFiles();
  }

  /**
   * Sends the list of open files to the main process once the page has
   * been drawn, once for all the calls made before then.
   */
  scheduleNotifyOpenFiles() {
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    requestAnimationFrame(() =>
      setTimeout(() => {
        this.notifyScheduled = false;
        this.notifyOpenFiles();
      }),
    );
  }

  /**
   * Sends the current list of open files to the main process
   * so the View menu can be rebuilt.  Includes cursor position and
   * content hash for session restore.
   */
  notifyOpenFiles() {
    if (!this.tabBar || !pageToBackendBridge) return;

    const labels = getDisambiguatedLabels(this.tabBar.tabs);
    const activeTabId = this.tabBar.activeTabId;

    const files = this.tabBar.tabs.map((tab) => {
      const entry = {
        id: tab.id,
        filePath: tab.filePath,
        label: labels.get(tab.id) ?? tab.label,
        active: tab.active,
        cursorOffset: 0,
        contentHash: 0,
        scrollTop: 0,
        cursorPath: /** @type {number[] | undefined} */ (undefined),
        tocHeadingPath: /** @type {number[] | undefined} */ (undefined),
      };

      if (tab.id === activeTabId && this.editor?.syntaxTree?.treeCursor) {
        // Active tab — read live state from the editor
        const md = this.editor.getMarkdown();
        entry.contentHash = crc32(md);
        entry.cursorOffset = cursorToAbsoluteOffset(
          this.editor.syntaxTree,
          this.editor.syntaxTree.treeCursor,
          this.editor.buildMarkdownLine.bind(this.editor),
          this.editor.getPrefixLength.bind(this.editor),
        );
        entry.cursorPath = this.editor.syntaxTree.getPathToCursor() ?? undefined;
        entry.scrollTop = this.activeDocument?.scrollContainer.scrollTop ?? 0;
        const toc = this.activeDocument?.toc;
        const tocId =
          toc?.lockedHeadingId ??
          /** @type {HTMLElement} */ (toc?.container.querySelector(`.toc-active`))?.dataset?.nodeId;
        if (tocId && this.editor.syntaxTree) {
          entry.tocHeadingPath = this.editor.syntaxTree.getPathToNode(tocId) ?? undefined;
        }
      } else {
        // Background tab — read from cached document state
        const state = this.documentStates.get(tab.id);
        if (state) {
          entry.cursorOffset = state.cursorOffset;
          entry.contentHash = state.contentHash;
          entry.scrollTop = state.scrollTop ?? 0;
          entry.cursorPath = state.syntaxTree?.getPathToCursor() ?? undefined;
          const bgTocId = state.tocActiveHeadingId;
          if (bgTocId && state.syntaxTree) {
            entry.tocHeadingPath = state.syntaxTree.getPathToNode(bgTocId) ?? undefined;
          }
        }
      }

      return entry;
    });

    return pageToBackendBridge.notifyOpenFiles(files);
  }

  /**
   * Exposes the editor API to the main process.
   */
  exposeEditorAPI() {
    /** @type {any} */ (window).__editor = this.editor;
    window.editorAPI = {
      hasUnsavedChanges: () => this.editor?.hasUnsavedChanges ?? false,
      getContent: () => this.editor?.getMarkdown() ?? ``,
      setContent: async (content) => {
        await this.editor?.loadMarkdown(content);
      },
      getViewMode: () => this.editor?.viewMode ?? `writing`,
      setViewMode: async (/** @type {string} */ mode) => {
        await this.editor?.setViewMode(/** @type {ViewMode} */ (mode));
        this.setViewMode(mode);
      },
      setUnsavedChanges: (v) => this.editor?.setUnsavedChanges(v),
      placeCursorAtNode: (/** @type {string} */ nodeId, /** @type {number} */ offset) => {
        if (this.editor) {
          if (this.editor.syntaxTree)
            this.editor.syntaxTree.treeCursor = { nodeId, offset: offset ?? 0 };
          this.editor.fullRenderAndPlaceCursor();
          this.scrollToNode(nodeId);
        }
      },
    };

    // Expose a flush function the main process can call via
    // executeJavaScript before persisting open-files state.
    /** @type {any} */ (window).__flushOpenFiles = () => {
      if (this.cursorDebounce) {
        clearTimeout(this.cursorDebounce);
        this.cursorDebounce = undefined;
      }
      return this.notifyOpenFiles();
    };

    // Expose file path and cursor info as globals so integration tests
    // (and other tooling) can inspect editor state.
    Object.defineProperty(window, `__editorFilePath`, {
      get: () => this.editor?.currentFilePath,
      set: (v) => {
        if (this.editor) this.editor.currentFilePath = v;
      },
      configurable: true,
    });

    Object.defineProperty(window, `__editorCursorNodeId`, {
      get: () => this.editor?.syntaxTree?.treeCursor?.nodeId,
      configurable: true,
    });

    Object.defineProperty(window, `__editorCursorOffset`, {
      get: () => this.editor?.syntaxTree?.treeCursor?.offset ?? 0,
      configurable: true,
    });
  }
}

// Initialize the application when the DOM is ready
document.addEventListener(`DOMContentLoaded`, async () => {
  const app = new App();
  await app.initialize();
});
