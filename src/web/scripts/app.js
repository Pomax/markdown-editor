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
import { isMac } from './utility/toolbar/toolbar-button.js';
import { AppData } from './editor/types.js';
import { rejectionNotice } from '../../parser/script-source.js';

/** @typedef {import('./editor/index.js').Editor} Editor */

const { pageToBackendBridge } = window;

/**
 * How long, in milliseconds, a notice is in the page when it is not
 * dismissed.
 */
const NOTICE_TIME = 10_000;

/**
 * The text of the notice that the document's file was changed outside the
 * app, with the keys of Help > Reload written as the platform writes
 * shortcuts: Shift-Command-R on macOS, and Ctrl+Shift+R elsewhere.
 */
const CHANGED_NOTICE_TEXT = `This file was changed, press ${isMac ? `Shift-Command-R` : `Ctrl+Shift+R`} to reload it`;

/**
 * Main application class.
 * Coordinates all editor components.
 */
class App extends AppData {
  /** @type {Promise<void>} */
  fileActions = Promise.resolve();
  /** Whether the document is to be reported once the page has been drawn. */
  reportScheduled = false;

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

    // The wrapper in the page, which the presentation layer of the page's
    // document takes.
    const wrapper = /** @type {HTMLElement | null} */ (document.querySelector(`.content-wrapper`));

    if (!wrapper) {
      console.error(`Required container elements not found`);
      return;
    }

    this.trackWindowMinimum();

    // The presentation layer of the page's document, with its editor, its
    // button bar and its table of contents
    this.shownLayer = await this.addLayer(wrapper);

    // Initialize page resize handles (writing mode only).
    this.retargetResizeHandles = initPageResizeHandles(this.shownLayer.page);

    this.setViewMode();

    // The backend's actions for the Edit Style window, for this page's
    // document
    document.addEventListener(`style:show`, () => this.shownLayer?.styleEditor.show());
    document.addEventListener(`style:changed`, (e) => {
      const { css, id } = /** @type {CustomEvent} */ (e).detail ?? {};
      this.shownLayer?.styleEditor.changed(css, id);
    });
    document.addEventListener(`style:closed`, () => this.shownLayer?.styleEditor.closed());

    // The app's Allow Scripts button shows the document's scripts
    document.addEventListener(`scripts:show`, () => this.shownLayer?.scripts.show());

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

    this.showNumbering({
      toc: this.settings.tocNumbering !== false,
      sections: this.settings.sectionNumbering !== false,
    });

    document.addEventListener(`contextmenu`, (event) => this.keepContextMenuToDocument(event));

    // Keep the document's position in sync with the backend so that the
    // saved session always has a fresh offset.  Debounce to avoid excessive
    // IPC on rapid cursor movement.
    document.addEventListener(`selectionchange`, () => {
      if (this.cursorDebounce) clearTimeout(this.cursorDebounce);
      this.cursorDebounce = setTimeout(() => this.reportDocument(), 500);
    });

    // Report the document before the page unloads, so that the saved
    // session has the latest position.
    window.addEventListener(`beforeunload`, () => {
      if (this.cursorDebounce) {
        clearTimeout(this.cursorDebounce);
        this.cursorDebounce = undefined;
      }
      this.reportDocument();
    });

    // Report the document when its editor's file state changes, which the
    // backend draws its tab with
    document.addEventListener(`editor:fileStateChanged`, () => this.scheduleReport());

    // The backend's requests to load the document, to say the page is being
    // hidden or has been shown, and to say the document is closing, done
    // one at a time and each answered
    /** @type {Array<[string, (detail: DocumentRequest) => unknown]>} */
    const documentActions = [
      [`document:open`, (detail) => this.openDocument(detail)],
      [`document:hiding`, () => this.hidingDocument()],
      [`document:shown`, (detail) => this.shownDocument(detail)],
      [`document:closing`, () => this.closingDocument()],
    ];
    for (const [name, action] of documentActions) {
      document.addEventListener(name, (e) => {
        this.answerDocumentAction(action, /** @type {CustomEvent} */ (e).detail);
      });
    }

    // The backend's `file:changed`: the document's file was changed outside
    // the app. The notice shows at once when the page is on screen, and
    // otherwise once the page is shown
    document.addEventListener(`file:changed`, () => {
      if (this.shown) this.showChangedNotice();
      else this.changedWhileHidden = true;
    });

    // The editor's `editor:scriptsRejected`: script elements of the document
    // were rejected. The notice shows at once when the page is on screen,
    // and otherwise once the page is shown
    document.addEventListener(`editor:scriptsRejected`, (e) => {
      this.rejectedScripts.push(.../** @type {CustomEvent} */ (e).detail.reasons);
      if (this.shown) this.showRejectedNotice();
    });

    // Handle File → Save: save the active document
    document.addEventListener(`file:save`, () => {
      this.menuHandler?.handleSave();
    });

    document.addEventListener(`settings:changed`, () => this.update());

    // The backend's `view:numbering`: what the heading numbers display
    document.addEventListener(`view:numbering`, (e) =>
      this.showNumbering(/** @type {CustomEvent} */ (e).detail),
    );

    // Expose API for main process queries
    this.exposeEditorAPI();

    // Menu actions sent before now, such as a file named on the command
    // line, are delivered as soon as the handler registers, so it
    // registers once every listener they reach exists.
    this.menuHandler.initialize();
  }

  /**
   * Keeps the page from getting smaller than leaves the document area room
   * for its toolbar, as the document area and the toolbar change size.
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
    this.setViewMode();
  }

  /**
   * Reports the document, whose view mode the app's view switch, its Edit
   * Style button and the Edit Style window follow. Call this after the view
   * mode changes.
   */
  setViewMode() {
    this.reportDocument();
  }

  /**
   * The editor of the page's document.
   * @returns {Editor}
   */
  get editor() {
    return /** @type {Editor} */ (this.shownLayer?.editor);
  }

  /**
   * Gives the page's document its presentation layer, on the wrapper in the
   * page: its editor, its button bar and its table of contents.
   * @param {HTMLElement} wrapper
   * @returns {Promise<PresentationLayer>}
   */
  async addLayer(wrapper) {
    const layer = new PresentationLayer(wrapper, this.settings, undefined);
    await layer.initialize();
    layer.toc.setNumbered(this.numbering.toc);

    this.windowMinimum?.observe(layer.documentArea);
    this.windowMinimum?.observe(layer.toolbar.toolbarElement);
    return layer;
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
    const layer = this.shownLayer;
    if (layer) {
      layer.update();
      layer.toc.update();
      layer.toolbar.update();
    }
    if (this.editor) this.retargetResizeHandles?.(this.editor.container);
  }

  /**
   * Shows or hides the section numbers of the headings and of the table of
   * contents.
   * @param {{ toc: boolean, sections: boolean }} numbering
   */
  showNumbering(numbering) {
    this.numbering = { toc: !!numbering?.toc, sections: !!numbering?.sections };
    document.body.classList.toggle(`with-section-numbering`, this.numbering.sections);
    this.shownLayer?.toc.setNumbered(this.numbering.toc);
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
   * Does what one of the backend's document menu actions asks, after those
   * that came before it, and answers the backend with what it gave once it
   * has.
   * @param {(detail: DocumentRequest) => unknown} action
   * @param {DocumentRequest} detail
   */
  answerDocumentAction(action, detail) {
    this.queueFileAction(async () => {
      let answer;
      try {
        answer = await action(detail);
      } finally {
        pageToBackendBridge.answerDocumentRequest(detail.request, answer);
      }
    });
  }

  /**
   * `document:open`: loads content into the document, from a file or none,
   * in the view given, with the cursor at the cursor path given, if any,
   * and the block it is in at the top of the view, and with the table of
   * contents at the heading path given, if any. The document's allowed
   * scripts are run, and the user is asked about those nothing was chosen
   * for, now when the page is on screen and otherwise once it is shown.
   * @param {DocumentRequest} detail
   */
  async openDocument({ filePath, content, cursorPath, tocHeadingPath, viewMode }) {
    const layer = this.shownLayer;
    if (!layer) return;
    const { editor, toc } = layer;
    if (viewMode && editor.viewMode !== viewMode) await editor.setViewMode(viewMode);
    if (filePath) editor.currentFilePath = filePath;
    await editor.loadMarkdown(content ?? ``, cursorPath ?? undefined);
    toc.resume();
    const heading = tocHeadingPath ? editor.syntaxTree?.getNodeAtPath(tocHeadingPath) : undefined;
    if (heading) {
      toc.programmaticScroll = true;
      toc.lockedHeadingId = heading.id;
      toc.setActiveLink(heading.id);
    }
    if (cursorPath) this.scrollToCursor();
    if (heading) {
      // The scroll to the cursor runs in the next frame and its scroll
      // event comes in the frame after that; the table of contents takes
      // only a scroll after those for the user's, which unlocks it.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          toc.programmaticScroll = false;
        }),
      );
    }
    editor.updateWindowTitle();
    this.reportDocument();
    this.scriptsUnasked = !this.shown;
    layer.scripts.refresh({ ask: this.shown });
  }

  /**
   * `document:hiding`: the page is about to be hidden. Any open dialog is
   * closed without applying it, the document is reported with where it is
   * at, and the answer is the search bar's state, for the document shown
   * next.
   * @returns {SearchBarState | undefined}
   */
  hidingDocument() {
    for (const dialog of document.querySelectorAll(`dialog[open]`)) {
      dialog.dispatchEvent(new Event(`cancel`, { cancelable: true }));
      if (/** @type {HTMLDialogElement} */ (dialog).open) {
        /** @type {HTMLDialogElement} */ (dialog).close();
      }
    }
    this.shown = false;
    this.reportDocument();
    return this.searchBar?.state();
  }

  /**
   * `document:shown`: the page has been shown. It takes the search bar's
   * state of the document shown before, puts the keyboard focus and the
   * selection back in the editor once the page has been drawn, shows the
   * notice that the document's file was changed outside the app when it
   * was while the page was not on screen, and asks about the document's
   * scripts when it was loaded while the page was not on screen.
   * @param {DocumentRequest} detail
   */
  shownDocument({ search }) {
    this.shown = true;
    this.searchBar?.applyState(search);
    this.shownLayer?.show();
    if (this.changedWhileHidden) {
      this.changedWhileHidden = false;
      this.showChangedNotice();
    }
    if (this.scriptsUnasked) {
      this.scriptsUnasked = false;
      this.shownLayer?.scripts.refresh({ ask: true });
    }
    if (this.rejectedScripts.length > 0) this.showRejectedNotice();
    this.scheduleReport();
  }

  /**
   * Shows a notice: an element with an id, a text and a button that
   * dismisses it, put after the notices there are, of which the stylesheet
   * shows only the last. The notice is in the page until it is dismissed or
   * NOTICE_TIME has passed, and is then removed from it, which shows the
   * notice before it when that one is still there. A notice with the id
   * that is in the page is removed first, so there is one of a kind.
   * @param {string} id
   * @param {string} text
   */
  showNotice(id, text) {
    this.removeNotice(id);
    const notice = document.createElement(`div`);
    notice.id = id;
    const message = document.createElement(`span`);
    message.textContent = text;
    const dismiss = document.createElement(`button`);
    dismiss.type = `button`;
    dismiss.setAttribute(`aria-label`, `Dismiss`);
    dismiss.textContent = `×`;
    dismiss.addEventListener(`click`, () => this.removeNotice(id));
    notice.append(message, dismiss);
    document.getElementById(`notices`)?.append(notice);
    this.noticeTimers.set(
      id,
      setTimeout(() => this.removeNotice(id), NOTICE_TIME),
    );
  }

  /**
   * Removes the notice with an id from the page, when it is in it.
   * @param {string} id
   */
  removeNotice(id) {
    clearTimeout(this.noticeTimers.get(id));
    this.noticeTimers.delete(id);
    document.getElementById(id)?.remove();
  }

  /**
   * Shows the notice that script elements of the document were rejected,
   * saying why those not told of yet were.
   */
  showRejectedNotice() {
    this.showNotice(`script-rejected-notice`, rejectionNotice(this.rejectedScripts.splice(0)));
  }

  /**
   * Shows the notice that the document's file was changed outside the app.
   */
  showChangedNotice() {
    this.showNotice(`file-changed-notice`, CHANGED_NOTICE_TEXT);
  }

  /**
   * `document:closing`: the document is closing and its window is about to
   * be destroyed. The page's presentation layer is taken apart: its table
   * of contents, its button bar and its editor stop.
   */
  closingDocument() {
    const layer = this.shownLayer;
    this.shownLayer = undefined;
    layer?.destroy();
  }

  /**
   * Reports the document to the backend once the page has been drawn, once
   * for all the calls made before then.
   */
  scheduleReport() {
    if (this.reportScheduled) return;
    this.reportScheduled = true;
    requestAnimationFrame(() =>
      setTimeout(() => {
        this.reportScheduled = false;
        this.reportDocument();
      }),
    );
  }

  /**
   * Reports the document to the backend: its file path, whether it has
   * unsaved changes, its view, and where it is at, for the tab bar, the
   * View menu and the saved session.
   * @returns {Promise<unknown> | undefined}
   */
  reportDocument() {
    const layer = this.shownLayer;
    if (!layer) return;
    return pageToBackendBridge.reportDocument({
      filePath: layer.editor.currentFilePath,
      unsaved: layer.editor.hasUnsavedChanges,
      viewMode: layer.editor.viewMode,
      position: layer.place() ?? null,
    });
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
        this.setViewMode();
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
      return this.reportDocument();
    };

    // Expose how the document is, which the backend asks before it loads a
    // file into it and before it closes it: whether it has no content, and
    // whether it has unsaved changes.
    /** @type {any} */ (window).__documentState = () => {
      const editor = this.editor;
      if (!editor) return null;
      return {
        empty: editor.getMarkdown().trim() === ``,
        unsaved: editor.hasUnsavedChanges,
      };
    };

    // Expose the document as it is, undo history included, and a way to
    // put that history back, which the backend uses to move the document
    // into a new page without the scripts that ran in this one.
    /** @type {any} */ (window).__documentToKeep = () => {
      const editor = this.editor;
      if (!editor) return null;
      return {
        content: editor.getMarkdown(),
        unsaved: editor.hasUnsavedChanges,
        history: {
          undo: editor.undoManager.undoStack,
          redo: editor.undoManager.redoStack,
        },
      };
    };
    /** @type {any} */ (window).__keepUndoHistory = (
      /** @type {{ undo: Change[], redo: Change[] }} */ history,
    ) => {
      const manager = this.editor?.undoManager;
      if (!manager) return;
      manager.undoStack = history.undo;
      manager.redoStack = history.redo;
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
