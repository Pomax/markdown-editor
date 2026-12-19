/// <reference path="../../types.d.ts" />

import { initPageResizeHandles } from './editor/page-resize.js';
import { KeyboardHandler } from './editor/handlers/keyboard-handler.js';
import { MenuHandler } from './editor/handlers/menu-handler.js';
import { PresentationLayer } from './presentation-layer.js';
import {
  applyColors,
  applyHighlightActiveElement,
  applyMargins,
  applyPageWidth,
} from './utility/preferences/preferences-modal.js';
import { SearchBar } from './utility/search/search-bar.js';
import { StyleEditorWindow } from './utility/style-editor/style-editor-window.js';
import { TabBar, getDisambiguatedLabels } from './utility/tab-bar/tab-bar.js';
import { AppData } from './editor/types.js';

/** @typedef {import('./editor/index.js').Editor} Editor */

const { pageToBackendBridge } = window;

/**
 * Main application class.
 * Coordinates all editor components.
 */
class App extends AppData {
  /** @type {Promise<void>} */
  fileActions = Promise.resolve();
  /** Whether the open files are to be sent once the page has been drawn. */
  notifyScheduled = false;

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

    // The wrapper the app's page starts with, which the presentation layer
    // of the first tab's document takes.
    const wrapper = /** @type {HTMLElement | null} */ (document.querySelector(`.content-wrapper`));

    if (!wrapper) {
      console.error(`Required container elements not found`);
      return;
    }

    this.trackWindowMinimum();

    // The presentation layer of the first tab's document, with its
    // editor, its button bar and its table of contents
    const firstTabId = this.nextTabId();
    this.shownLayer = await this.addLayer(firstTabId, wrapper);

    // Initialize page resize handles (writing mode only).
    // Store the retarget function so tab switches can update the handles.
    this.retargetResizeHandles = initPageResizeHandles(this.shownLayer.page);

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

    // Keep the tab bar in sync with the file state of each document's
    // editor, which reports it from its page
    document.addEventListener(`editor:fileStateChanged`, (e) => {
      const detail = /** @type {CustomEvent} */ (e).detail;
      const tabId = this.tabOf(e.target);
      if (this.tabBar && tabId && detail) {
        this.tabBar.updateTabPath(tabId, detail.filePath);
        this.tabBar.setModified(tabId, detail.modified);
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
      const toolbar = this.shownLayer?.toolbar;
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
   * The editor of the document that is shown.
   * @returns {Editor}
   */
  get editor() {
    return /** @type {Editor} */ (this.shownLayer?.editor);
  }

  /**
   * The tab whose document's presentation layer an event came from.
   * @param {EventTarget | null} target
   * @returns {string | undefined}
   */
  tabOf(target) {
    if (!(target instanceof Node)) return;
    for (const [tabId, layer] of this.layers) {
      if (layer.wrapper.contains(target)) return tabId;
    }
  }

  /**
   * Adds the wrapper of a new presentation layer to the page, after those
   * of the layers it has.
   * @returns {HTMLElement} The wrapper.
   */
  placeWrapper() {
    const wrapper = PresentationLayer.createWrapper();
    const last = [...this.layers.values()].pop();
    if (last) last.wrapper.after(wrapper);
    else document.getElementById(`app`)?.prepend(wrapper);
    return wrapper;
  }

  /**
   * Gives a tab's document its presentation layer, on a wrapper in the
   * page: its editor, its button bar and its table of contents. The
   * document starts in the view of the document that is shown, unless a
   * view is given.
   * @param {string} tabId
   * @param {HTMLElement} wrapper
   * @param {ViewMode} [viewMode]
   * @returns {Promise<PresentationLayer>}
   */
  async addLayer(tabId, wrapper, viewMode = this.shownLayer?.editor.viewMode) {
    const layer = new PresentationLayer(wrapper, this.settings, viewMode);
    await layer.initialize();
    layer.toc.setNumbered(this.numberingShown(`tocNumbering`));

    this.windowMinimum?.observe(layer.documentArea);
    this.windowMinimum?.observe(layer.toolbar.toolbarElement);

    this.layers.set(tabId, layer);
    return layer;
  }

  /**
   * Takes the presentation layer of a tab's document off the page.
   * @param {string} tabId
   */
  removeLayer(tabId) {
    const layer = this.layers.get(tabId);
    if (!layer) return;
    this.windowMinimum?.unobserve(layer.documentArea);
    this.windowMinimum?.unobserve(layer.toolbar.toolbarElement);
    layer.destroy();
    this.layers.delete(tabId);
    if (this.shownLayer === layer) this.shownLayer = undefined;
  }

  /**
   * Shows a presentation layer in place of the one that is shown, which is
   * moved out of the way, and has the app's own parts work with its editor.
   * @param {PresentationLayer} layer
   */
  showLayer(layer) {
    const previous = this.shownLayer;
    if (previous && previous !== layer) previous.hide();
    this.shownLayer = layer;

    for (const part of [this.styleEditor, this.menuHandler, this.keyboardHandler, this.searchBar]) {
      if (part) part.editor = layer.editor;
    }
    this.retargetResizeHandles?.(layer.page);

    layer.show();
    this.styleEditor?.refresh();
    if (previous && previous.editor.viewMode !== layer.editor.viewMode) {
      this.setViewMode(layer.editor.viewMode);
    }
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
    for (const layer of this.layers.values()) layer.update();
    for (const layer of this.layers.values()) layer.toc.update();
    this.applyNumbering();
    for (const layer of this.layers.values()) layer.toolbar.update();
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
    for (const layer of this.layers.values()) layer.toc.setNumbered(toc);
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
   * Returns true when the active tab is an untouched empty document:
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
   * For the active tab, restores live. For background tabs, sets the
   * cursor and the heading their presentation layer is shown with.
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
      const toc = this.shownLayer?.toc;
      const tocLinks = toc?.container.querySelectorAll(`.toc-link`);
      if (!tocLinks?.length) {
        requestAnimationFrame(tryRestore);
        return;
      }

      // Restore background tabs in their presentation layers
      for (const entry of entries) {
        if (entry.active) continue;

        // Find the tab for this file
        const tab = this.tabBar?.tabs.find((t) => t.filePath === entry.filePath);
        if (!tab) continue;

        const layer = this.layers.get(tab.id);
        const tree = layer?.editor.syntaxTree;
        if (!layer || !tree) continue;

        // Restore cursor on the background tab's syntax tree
        if (entry.cursorPath) tree.setCursorPath(entry.cursorPath);

        // Restore ToC heading for the background tab
        if (entry.tocHeadingPath) {
          const node = tree.getNodeAtPath(entry.tocHeadingPath);
          if (node) layer.tocHeadingId = node.id;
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

    // Move the shown document's presentation layer out of the way, which
    // the new tab's document starts in the view of
    const viewMode = this.editor.viewMode;
    this.shownLayer?.hide();

    const tabId = this.nextTabId();
    this.tabBar.addTab(tabId, filePath, true);

    // Give this tab's document a presentation layer, and show it
    const added = await this.addLayer(tabId, this.placeWrapper(), viewMode);
    this.showLayer(added);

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
   * Switches to a different tab: shows the presentation layer of its
   * document, and moves the one that is shown out of the way.
   * @param {string} tabId
   */
  switchToTab(tabId) {
    if (!this.editor || !this.tabBar) return;
    if (tabId === this.tabBar.activeTabId) {
      // Already on this tab: just ensure the ToC is up to date with
      // the document (needed after multi-file restore).
      this.shownLayer?.toc.resume();
      return;
    }

    const layer = this.layers.get(tabId);
    if (!layer) return;

    this.tabBar.setActiveTab(tabId);
    this.showLayer(layer);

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

    // Check whether this tab's document has unsaved changes, which its
    // own editor knows.
    const isActive = tabId === this.tabBar.activeTabId;
    const isModified = this.layers.get(tabId)?.editor.hasUnsavedChanges ?? false;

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

    // Take the presentation layer of the tab's document off the page
    const viewMode = this.editor.viewMode;
    this.removeLayer(tabId);

    // Re-check active state: it may have changed if we switched above
    const wasActive = tabId === this.tabBar.activeTabId;
    this.tabBar.removeTab(tabId);

    if (this.tabBar.tabs.length === 0) {
      // Last tab was closed: create a fresh untitled tab
      const newId = this.nextTabId();
      this.tabBar.addTab(newId, undefined, true);

      // Give the fresh tab's document a presentation layer, and show it
      const added = await this.addLayer(newId, this.placeWrapper(), viewMode);
      this.showLayer(added);

      this.editor.reset();
      added.toc.resume();
    } else if (wasActive && this.tabBar.activeTabId) {
      // removeTab already picked a new active tab; show its document
      const next = this.layers.get(this.tabBar.activeTabId);
      if (next) this.showLayer(next);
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

    const files = this.tabBar.tabs.map((tab) => ({
      id: tab.id,
      filePath: tab.filePath,
      label: labels.get(tab.id) ?? tab.label,
      active: tab.active,
      cursorOffset: 0,
      contentHash: 0,
      scrollTop: 0,
      cursorPath: /** @type {number[] | undefined} */ (undefined),
      tocHeadingPath: /** @type {number[] | undefined} */ (undefined),
      ...this.layers.get(tab.id)?.place(),
    }));

    return pageToBackendBridge.notifyOpenFiles(files);
  }

  /**
   * Exposes the editor API to the main process.
   */
  exposeEditorAPI() {
    Object.defineProperty(window, `__editor`, {
      get: () => this.editor,
      configurable: true,
    });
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
