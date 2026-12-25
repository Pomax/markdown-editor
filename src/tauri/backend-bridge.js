/// <reference path="../../src/types.d.ts" />

/**
 * @fileoverview Tauri bridge. Recreates window.pageToBackendBridge on the app's
 * own pages, using window.__TAURI_INTERNALS__ directly because
 * withGlobalTauri is off. Injected as an initialization script so it runs
 * before page scripts on every load, and only on the app's own origin.
 *
 * This is a classic script, not a module: initialization scripts cannot
 * be modules. It also provides
 * toDisplayUrl and fromDisplayUrl, which turn local file references into
 * media protocol URLs and back, and toFolderUrl, which turns a local file's
 * path into the media protocol URL of its folder. It also reports
 * `document.title` to the backend, shows the app's context menu on a
 * right-click, and turns files dropped on the window into a DOM drop event.
 * It listens only for the backend's events sent to its own window. It also
 * holds the app's settings, which the backend writes in, as the one
 * settings object the page draws with, keeps a setting the page sets in it
 * for the page's next load, and takes in the settings other documents'
 * pages save.
 */

(() => {
  const internals = /** @type {any} */ (window).__TAURI_INTERNALS__;
  if (!internals) return;

  const appOrigins = [
    `http://tauri.localhost`,
    `https://tauri.localhost`,
    `tauri://localhost`,
    `http://localhost:1420`,
  ];
  if (!appOrigins.includes(window.location.origin)) return;

  /**
   * Invokes a backend command.
   * @param {string} command
   * @param {Record<string, unknown>} [args]
   * @returns {Promise<any>}
   */
  const invoke = (command, args) => internals.invoke(command, args ?? {});

  /**
   * Per-channel delivery state: a queue for events that arrive before the
   * renderer registers its handler, and the handler once it does.
   * @type {Record<string, { queue: { action: string, args: any[] }[], callback: ((name: string, ...args: any[]) => void) | null }>}
   */
  const channels = {
    'menu:action': { queue: [], callback: null },
  };

  /**
   * Returns a backend-event handler that forwards to the channel's
   * registered callback, or queues the event until one is registered.
   * @param {string} channel
   * @returns {(raw: any) => void}
   */
  const deliver = (channel) => (raw) => {
    const payload = raw?.payload ?? {};
    const entry = { action: payload.action, args: payload.args ?? [] };
    if (channel === `menu:action` && entry.action === `settings:apply`) {
      applySetting(entry.args[0]);
      return;
    }
    const state = channels[channel];
    if (state.callback) state.callback(entry.action, ...entry.args);
    else state.queue.push(entry);
  };

  /** The label of the window the page is in. */
  const label = internals.metadata?.currentWindow?.label;

  /**
   * Subscribes a handler to a backend event sent to the window the page is
   * in.
   * @param {string} event
   * @param {(raw: any) => void} handler
   * @returns {Promise<unknown>} resolves once the listener is registered.
   */
  const listen = (event, handler) =>
    invoke(`plugin:event|listen`, {
      event,
      target: { kind: `WebviewWindow`, label },
      handler: internals.transformCallback(handler),
    });

  /** Whether a `settings:changed` is to be fired for settings applied. */
  let settingsChangePending = false;

  /**
   * `settings:apply`: a setting another document's page saved, which this
   * page takes into its settings, keeps for its next load, and draws with,
   * firing `settings:changed` once for the settings that arrive together.
   * @param {{ key?: string, value?: unknown } | undefined} setting
   */
  const applySetting = (setting) => {
    if (!setting?.key) return;
    settings[setting.key] = setting.value;
    window.sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    if (settingsChangePending) return;
    settingsChangePending = true;
    setTimeout(() => {
      settingsChangePending = false;
      document.dispatchEvent(new CustomEvent(`settings:changed`));
    });
  };

  /**
   * Subscribes a channel to its backend event at injection time.
   * @param {string} channel
   * @returns {Promise<unknown>} resolves once the listener is registered.
   */
  const subscribe = (channel) => listen(channel, deliver(channel));

  /**
   * The media protocol's origin on this platform, written in by the
   * backend when it injects the bridge.
   */
  const mediaOrigin = `__MEDIA_ORIGIN__`;

  /** The sessionStorage key the settings are kept under for the next load of the page. */
  const SETTINGS_KEY = `appSettings`;

  /**
   * The app's settings, one object shared by everything on the page: the
   * ones kept from the page's last load, or else the ones the backend
   * loaded, written in by the backend when it injects the bridge.
   * @type {Record<string, unknown>}
   */
  const settings = JSON.parse(window.sessionStorage.getItem(SETTINGS_KEY) ?? `__SETTINGS__`);

  /**
   * The original of each display URL made, so it can be turned back.
   * @type {Map<string, string>}
   */
  const displayOriginals = new Map();

  /**
   * The local file a value names: a Windows drive path in either slash
   * style, with or without the `\\?\` prefix, or an absolute POSIX path;
   * null for anything else.
   * @param {string} value
   * @returns {string | null}
   */
  const localPath = (value) => {
    if (value.startsWith(`\\\\?\\`)) return localPath(value.slice(4));
    if (/^[A-Za-z]:[\\/]/.test(value)) return value;
    if (value.startsWith(`/`) && !value.startsWith(`//`)) return value;
    return null;
  };

  /**
   * The URL the page loads a local file through: a media protocol URL for
   * a value that names a local file, and the value itself otherwise.
   * @param {string} url
   * @returns {string}
   */
  const toDisplayUrl = (url) => {
    const path = typeof url === `string` ? localPath(url) : null;
    if (path === null) return url;
    const display = `${mediaOrigin}/${encodeURIComponent(path)}`;
    displayOriginals.set(display, url);
    return display;
  };

  /**
   * The value a display URL was made from, or the URL itself when it was
   * not made by toDisplayUrl.
   * @param {string} url
   * @returns {string}
   */
  const fromDisplayUrl = (url) => displayOriginals.get(url) ?? url;

  /**
   * The media protocol URL of the folder holding a local file, ending in
   * `/`, with each path segment percent-encoded, so relative URLs resolve
   * against it; null for a value that names no local file.
   * @param {string} filePath
   * @returns {string | null}
   */
  const toFolderUrl = (filePath) => {
    const path = typeof filePath === `string` ? localPath(filePath) : null;
    if (path === null) return null;
    const folder = path.replace(/\\/g, `/`).replace(/\/[^/]*$/, ``);
    return `${mediaOrigin}/${folder.split(`/`).map(encodeURIComponent).join(`/`)}/`;
  };

  /**
   * The path of each file made for a drop, which getPathForFile returns.
   * @type {WeakMap<object, string>}
   */
  const droppedPaths = new WeakMap();

  /**
   * Turns Tauri's drag-drop event, whose position is in physical pixels,
   * into a DOM drop event at that point of the page, carrying a File for
   * each dropped path.
   * @param {any} raw
   */
  const dropFiles = (raw) => {
    /** @type {{ paths?: string[], position?: { x: number, y: number } }} */
    const { paths = [], position = { x: 0, y: 0 } } = raw?.payload ?? {};
    const x = position.x / window.devicePixelRatio;
    const y = position.y / window.devicePixelRatio;
    const dataTransfer = new DataTransfer();
    for (const path of paths) {
      const file = new File([], path.split(/[\\/]/).pop() ?? path);
      droppedPaths.set(file, path);
      dataTransfer.items.add(file);
    }
    document.elementFromPoint(x, y)?.dispatchEvent(
      new DragEvent(`drop`, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        dataTransfer,
      }),
    );
  };

  /**
   * Registers the renderer's handler for a channel, delivering any queued
   * events in order, and returns a cleanup function.
   * @param {string} channel
   * @param {(name: string, ...args: any[]) => void} callback
   * @returns {() => void}
   */
  const register = (channel, callback) => {
    const state = channels[channel];
    state.callback = callback;
    for (const entry of state.queue.splice(0)) callback(entry.action, ...entry.args);
    return () => {
      state.callback = null;
    };
  };

  const pageToBackendBridge = {
    version: `1.0.0`,
    toDisplayUrl,
    fromDisplayUrl,
    toFolderUrl,
    newDocument: () => invoke(`file_new`),
    loadFilePath: (/** @type {string} */ filePath) => invoke(`file_load_path`, { filePath }),
    loadRelativeDocument: (/** @type {string} */ documentPath, /** @type {string} */ href) =>
      invoke(`file_load_relative`, { documentPath, href }),
    openUrl: (/** @type {string} */ url) => invoke(`url_open`, { url }),
    saveFile: (/** @type {string} */ content) => invoke(`file_save`, { content }),
    saveFileAs: (/** @type {string} */ content) => invoke(`file_save_as`, { content }),
    exportHtml: (/** @type {string} */ html) => invoke(`file_export_html`, { html }),
    setUnsavedChanges: (/** @type {boolean} */ hasChanges) =>
      invoke(`file_set_unsaved_changes`, { hasChanges }),
    reportDocument: (/** @type {unknown} */ document) => invoke(`document_changed`, { document }),
    answerDocumentRequest: (/** @type {number} */ request, /** @type {unknown} */ answer) =>
      invoke(`document_answer`, { request, answer: answer ?? null }),
    reportTitle: (/** @type {string} */ title) => invoke(`document_title_changed`, { title }),
    drawMermaid: (/** @type {string} */ source) => invoke(`mermaid_draw`, { source }),
    undo: () => invoke(`document_undo`),
    redo: () => invoke(`document_redo`),
    setWritingView: () => invoke(`view_writing`),
    setSourceView: () => invoke(`view_source`),
    confirmDialog: (/** @type {unknown} */ options) => invoke(`dialog_confirm`, { options }),
    reload: () => invoke(`app_reload`),
    getRecentFiles: () => invoke(`file_get_recent_files`),
    getSettings: () => invoke(`settings_get_all`),
    getSetting: (/** @type {string} */ key) => invoke(`settings_get`, { key }),
    setSetting: (/** @type {string} */ key, /** @type {unknown} */ value) => {
      settings[key] = value;
      window.sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      return invoke(`settings_set`, { key, value });
    },
    settings,
    browseForImage: () => invoke(`image_browse`),
    browseForMedia: (/** @type {'video' | 'audio'} */ kind) => invoke(`media_browse`, { kind }),
    getPathForFile: (/** @type {File} */ file) => droppedPaths.get(file) ?? ``,
    renameImage: (
      /** @type {string} */ src,
      /** @type {string} */ newName,
      /** @type {string} */ documentPath,
    ) => invoke(`image_rename`, { src, newName, documentPath }),
    pasteImage: (
      /** @type {string} */ documentPath,
      /** @type {string} */ fileName,
      /** @type {number[]} */ bytes,
    ) => invoke(`image_paste`, { documentPath, fileName, bytes }),
    pasteClipboardImage: (/** @type {string} */ documentPath, /** @type {string} */ fileName) =>
      invoke(`image_paste_clipboard`, { documentPath, fileName }),
    deleteImage: (/** @type {string} */ src, /** @type {string} */ documentPath) =>
      invoke(`image_delete`, { src, documentPath }),
    toRelativeImagePath: (/** @type {string} */ imagePath, /** @type {string} */ documentPath) =>
      invoke(`path_to_relative`, { imagePath, documentPath }),
    setWindowMinimum: (
      /** @type {number} */ width,
      /** @type {number} */ height,
      /** @type {number} */ viewportWidth,
      /** @type {number} */ viewportHeight,
    ) => invoke(`window_minimum`, { width, height, viewportWidth, viewportHeight }),
    changeElementType: (/** @type {string} */ elementType) =>
      invoke(`element_change_type`, { elementType }),
    applyFormat: (/** @type {string} */ format) => invoke(`element_format`, { format }),
    onMenuAction: (/** @type {(name: string, ...args: any[]) => void} */ callback) =>
      register(`menu:action`, callback),
    openStyleEditor: (/** @type {string} */ css, /** @type {number} */ id) =>
      invoke(`style_editor_open`, { css, id }),
    loadStyleEditor: (/** @type {string} */ css, /** @type {number} */ id) =>
      invoke(`style_editor_load`, { css, id }),
    closeStyleEditor: () => invoke(`style_editor_close`),
    scriptPermissions: (/** @type {string[]} */ scripts) =>
      invoke(`scripts_permissions`, { scripts }),
    decideScript: (/** @type {string} */ src, /** @type {string} */ choice) =>
      invoke(`scripts_decide`, { src, choice }),
    scrubScripts: () => invoke(`scripts_scrub`),
    browseForScript: () => invoke(`script_browse`),
  };

  Object.defineProperty(window, `pageToBackendBridge`, {
    value: Object.freeze(pageToBackendBridge),
    writable: false,
    configurable: false,
  });

  /**
   * Reports `document.title` to the backend now and whenever it changes,
   * for the main window's title.
   */
  const mirrorTitle = () => {
    let shown = ``;
    const update = () => {
      if (document.title === shown) return;
      shown = document.title;
      invoke(`document_title_changed`, { title: shown }).catch(() => {});
    };
    update();
    new MutationObserver(update).observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  };
  document.addEventListener(`DOMContentLoaded`, mirrorTitle, { once: true });

  // A right-click the page did not prevent shows the app's context menu at
  // the pointer instead of the webview's own. The right-click the backend
  // sends for Inspect Element, announced by the flag, is let through to
  // the webview, which inspects the element under it.
  window.addEventListener(`contextmenu`, (event) => {
    if (event.defaultPrevented) return;
    const own = /** @type {any} */ (window);
    if (own.__inspectNextContextMenu) {
      own.__inspectNextContextMenu = false;
      return;
    }
    event.preventDefault();
    invoke(`context_menu`, { x: event.clientX, y: event.clientY }).catch(() => {});
  });

  // Subscribe to backend events, then tell the backend the bridge is ready
  // so it can flush anything queued for this page.
  Promise.all([subscribe(`menu:action`), listen(`tauri://drag-drop`, dropFiles)])
    .then(() => invoke(`bridge_ready`))
    .catch(() => {});
})();
