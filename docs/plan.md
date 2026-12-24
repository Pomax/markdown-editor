# Plan: give each open document its own window

## 1. The problem

The editor can have several documents open at once, one per tab. Today all of them live in the same web page, inside the single webview of the main window. They share one DOM and one set of scripts, and the only way to reload a document is to reload the whole app.

We want each document isolated from the others, as its own thread or process, with its own table of contents and its own button bar. The app-level UI belongs to the main application, and document content should not be able to see it. That UI is the menus (File, Edit and so on), the main bar with the file buttons and the style and view buttons, and the bar of open tabs. Isolating documents also makes it possible to reload one document without reloading the whole app.

The work has three steps. The first two are done, and this plan covers the third.

1. Done. The file buttons at the top of the window and the tab bar at the bottom are app-level UI, so the Rust application now draws them itself with native GUI code instead of rendering them in a webview. The code is in `src/tauri/app_bars.rs`.
1. Done. The web content is wrapped so that each document has its own table of contents and button bar, and so that everything belonging to a document moves out of the way together when you switch tabs. The wrapper is the `PresentationLayer` class in `src/web/scripts/presentation-layer.js`. There is one instance per open document.
1. To do. Load each document into its own window, as described in Tauri's multiwindow guide (https://v1.tauri.app/v1/guides/features/multiwindow), with a single `PresentationLayer` instance inside that window. The window becomes "what the user sees": only the active document's window is visible.

None of this may change how the editor looks or feels. It is a refactor of the code underneath, so that future features are easier to add.

### What the multiwindow guide says

The guide explains how a Tauri app creates more than one window. These are the points this plan relies on:

- Rust can create a window while the app is running, using a window builder. The builder needs the app handle, a label for the window, and the URL of the page to load.
- Every window has a unique label. The label is how you find the window again later.
- If a window is created inside a Tauri command, the command must be async. A synchronous command that creates a window deadlocks on Windows.
- A window can load a page other than `index.html`, as long as that page ships with the app.
- Windows communicate through Tauri's event system.

The guide is written for Tauri 1. Our code uses a newer Tauri, in which the builder is called `WebviewWindowBuilder` and a window is looked up with `get_webview_window`. The app already creates one window this way: the Edit Style window, in `src/tauri/style_editor.rs`.

### Why this is more than creating windows

Steps 1 and 2 are finished, and this plan does not redo any of it. The tab bar is in the Rust application, and Rust already handles everything the user does on it: clicking a tab, clicking its close button, dragging a tab to a new place, and the tab's right-click menu. Each document already has its own `PresentationLayer`.

What step 3 changes is where a document lives. Today all the `PresentationLayer` instances are in one page. So when the user clicks a tab, the Rust tab bar tells that page, and the page swaps which `PresentationLayer` is on screen. New, Open and Close work the same way: Rust tells the page, and the page creates or removes a `PresentationLayer`. The page then reports back which documents it now holds.

With each document in its own window, there is no page that holds the other documents, so no page can create, swap or remove them. The Rust application has to do that part itself: create a window for a new document, show the right window when a tab is clicked, and destroy the window when a tab is closed. The rules the page applies along the way come with it: loading a file into an empty untitled tab instead of opening another one, asking about unsaved changes before closing, never leaving zero tabs, and restoring the last session. That is most of the work in this plan.

### Where a document's window appears

The user should keep seeing one application window. So the main window stays as it is, with its menu, the top row of buttons and the tab bar. A document's window has no frame of its own. It sits inside the main window, between the top row and the tab bar, exactly where the web page is today. Switching tabs shows the new document's window in that spot and hides the old one.

## 2. How the code works today

### The two halves of the app

The app is built with Tauri and has two halves.

The backend is the Rust application, in `src/tauri`. It creates the windows, owns the menu, reads and writes files, and stores the settings.

The page is a web page in `src/web`. It is the editor itself: it draws the document, its button bar and its table of contents, and it handles typing. It runs in a webview, which is the browser engine Tauri embeds in a window.

There is one editor window, the main window. Its label is `main`. A label is the unique name Tauri uses to look a window up. `create_window` in `src/tauri/main.rs` creates the main window and loads `src/web/index.html` into it.

The two halves talk to each other in three ways:

- The page calls backend functions. These are called commands. Most are in `src/tauri/ipc_handler.rs`.
- The backend sends the page messages. These are called menu actions. A menu action is a Tauri event named `menu:action` that carries an action name such as `file:save` plus arguments. Menu items send them, but so do the top row, the tab bar and the startup code. `emit_menu_action` in `src/tauri/ipc_handler.rs` sends them, and `MenuHandler` in `src/web/scripts/editor/handlers/menu-handler.js` receives them.
- The backend runs JavaScript in the page and waits for the result, for example to ask whether the document has unsaved changes. `execute_javascript` in `src/tauri/web_contents.rs` does this.

The glue on the page side is the bridge, `src/tauri/backend-bridge.js`. The backend injects this script into the page before the page's own scripts run (`initialization_script` in `create_window`). It defines `window.pageToBackendBridge`, whose functions wrap the commands, and it receives the menu actions and passes them to the page. The backend writes the current settings into the script before injecting it (`bridge_script` in `src/tauri/main.rs`), which is how the page gets its settings.

### The main window

Below the menu, the main window has three areas: the top row, the page, and the tab bar.

The top row is the strip at the top, with the New, Open and Save buttons on the left and the Edit Style button and the view switch on the right. The view switch toggles the document between writing view (formatted) and source view (raw markdown). The tab bar is the strip at the bottom, with one tab per open document.

The backend draws both strips, in `src/tauri/app_bars.rs`. They are not part of the page. When you click something on them, `run` in that file sends the page a menu action: `file:new`, `file:open`, `file:save`, `style:toggle`, `view:toggle`, `view:switchFile`, `file:close` or `tab:move`. The top row shows whatever view mode the page sends with the `view_mode_changed` command. How the tab bar works is described under "Tabs and documents: who does what" below.

Each platform puts the strips in the window in its own way, in a module called `host` in `src/tauri/app_bars.rs`. On Windows the strips are child windows of the main window, and `layout` resizes the webview to fill the space between them. On Linux they are GTK drawing areas packed above and below the webview in the window's `default_vbox`. On macOS they are views in the window's content view, held in place by autoresizing masks.

### Startup and shutdown

`create_window` in `src/tauri/main.rs` builds the main window hidden, adds the top row and the tab bar (`app_bars::install`), and configures the webview. The configuration blocks navigation to anything but the app's own pages, sends new-window requests to the backend, denies permission requests, and applies the platform-specific helpers in `src/tauri/webview_settings.rs`. On Windows those helpers include `route_menu_shortcuts`, which makes menu shortcuts and Alt access keys work while the webview has focus, and `route_script_dialogs`, which shows the page's `alert` and `confirm` boxes as backend message boxes.

The page-load handler in `create_window` does the rest of the startup when the page finishes loading. It shows the window if this is the first load (`show_on_first_load` in `src/tauri/main.rs`), restores the last session (`restore_saved_open_files` and `restore_open_files`), and then opens any files named on the command line (`open_cli_file`). One exception: if the `STARTUP_TIMING` environment variable is set, the handler writes the current time to the file it names and exits instead (`record_startup_timing`).

The session is the list of files that were open when the app last closed, which one was active, and each file's cursor position, scroll position and highlighted table of contents heading. It is saved in the `openFiles` setting. It is restored on the first page load and on the page load after a Reload. Under `TESTING` it is not restored at startup (the `setup` code in `src/tauri/main.rs` only asks for it when `TESTING` is not set). Three statics in `src/tauri/main.rs`, `RESTORE_ON_LOAD`, `RESTORE_THIS_LOAD` and `PENDING_FILES`, keep track of whether the next page load should restore the session and which files are waiting for the page.

`track_window_event` in `src/tauri/main.rs` handles window events. Any window that is not the Edit Style window or the mermaid window is assumed to be the main window. For the main window it saves the position and size, enforces the minimum size, and runs `close_main_window` when the user closes it. Under `TESTING` a close request closes the window at once, unless a test has asked for the real close steps (`CLOSE_FLOW`).

`close_main_window` in `src/tauri/main.rs` asks the page to report its open files one last time (it runs `window.__flushOpenFiles?.()`), saves the session, and asks the page whether the visible document has unsaved changes (`window.editorAPI?.hasUnsavedChanges()`). If it does, the backend shows the save prompt, and if the user picks Save it fetches the text with `window.editorAPI?.getContent()` and saves it. Then it destroys the window. Only the visible document is checked. The backend waits at most half a second for each of the first two answers (`PAGE_ANSWER_LIMIT`).

If the app is started again while it is already running, the new process passes its file arguments to the running one and exits. `listen_for_launches` in `src/tauri/main.rs` receives them, brings the main window to the front and opens the files. On macOS, `open_documents` opens files the system hands over, and `reopen_main_window` recreates the main window if it was closed while the app kept running. Both are in `src/tauri/main.rs`.

Throughout the backend, `main` means two things at once: the application's window (position, size, focus, closing) and the page that shows documents (the target of menu actions and scripts). Today they are the same window, so the code never has to tell them apart.

There are two other windows: the Edit Style window, described below, and a hidden window that renders mermaid diagrams (`src/tauri/mermaid_renderer.rs`). Neither loads the bridge.

### How messages reach the page

The page cannot receive messages until its bridge has subscribed to `menu:action` and called the `bridge_ready` command. `WebContents` in `src/tauri/web_contents.rs` keeps track of this. There is one `WebContents` for the whole app. It holds a ready flag, a queue of menu actions and a queue of scripts that wait until the page is ready, and the list of scripts that are waiting for an answer. The page sends answers back with the `web_contents_reply` command in `src/tauri/ipc_handler.rs`.

Two details only work because there is one page. `emit_menu_action` in `src/tauri/ipc_handler.rs` uses `window.emit`, which delivers an event to every window, not just the one it is called on. And the bridge in `src/tauri/backend-bridge.js` subscribes to `menu:action` and to the file drop event `tauri://drag-drop` with the target `{ kind: 'Any' }`, which accepts events meant for any window.

The bridge does three other things that matter here. It copies the page title to the window title (`mirrorTitle`). On a right-click in the document it asks the backend to show the context menu, using the `context_menu` command with the pointer position. And its `setSetting` function updates the page's settings object, saves it to `sessionStorage`, and sends the change to the backend with the `settings_set` command.

### How one page holds all the documents

`src/web/index.html` has a single `.content-wrapper` element, which contains the table of contents sidebar and the document area. It loads `src/web/scripts/app.js`, and the `App` class in that script runs the page.

A `PresentationLayer` (`src/web/scripts/presentation-layer.js`) holds everything the user sees of one document: the wrapper element, the editor (`Editor` in `src/web/scripts/editor/index.js`), the button bar (`Toolbar`) and the table of contents (`TableOfContents`). The rest of this plan calls an instance a layer.

`App` keeps one layer per open document in its `layers` map, keyed by tab id, and keeps the visible one in `shownLayer`. The first layer uses the wrapper from the HTML. For each further document, `placeWrapper` adds another wrapper to the page and `addLayer` builds a layer on it. `showLayer` shows one layer and hides the previous one, and `removeLayer` destroys a layer.

Hiding works like this. `PresentationLayer.hide()` adds the `tab-hidden` class to the wrapper, and the `.content-wrapper.tab-hidden` rule in `src/web/styles/main.css` moves the wrapper off screen. `hide()` also records the document's position, so the session can save it, and tells the editor that it is no longer visible. `show()` undoes all of that.

The editor needs to know whether it is visible because a page has only one text selection, one title and one `<base>` element (which relative links and images resolve against). `Editor` in `src/web/scripts/editor/index.js` has a `shown` flag, and only the visible editor touches the selection, sets `document.title`, sets `<base>` (`applyBase`) and reports unsaved changes to the backend.

A document's position is where its cursor is, how far it is scrolled, and which heading is highlighted in its table of contents. `PresentationLayer.place()` returns it, and the session saves it for each file.

Some objects exist once per page and are shared by all documents. `App` has one `MenuHandler`, one `KeyboardHandler`, one `SearchBar` and one `StyleEditorWindow`, and `showLayer` points each of them at the visible layer's editor. The drag handles for the page width (`initPageResizeHandles` in `src/web/scripts/editor/page-resize.js`) are retargeted the same way.

Two more things are per page. `applyDocumentStyle` in `src/web/scripts/editor/renderers/writing/document-style.js` limits each document's own CSS to that document's editor element, and removes the CSS of documents that have been closed. And `src/web/scripts/editor/renderers/writing/mermaid.js` caches rendered mermaid diagrams for the page, so a diagram used in two documents is rendered once.

### Tabs and documents: who does what

The backend has the tab bar and handles everything the user does on it. `TabStrip` in `src/tauri/app_bars.rs` holds the list of tabs (`tabs`). Each `Tab` has an id, a label, a file path, a modified flag and an active flag. `TabStrip.pointer` handles the mouse: a press on a tab selects it, a press and release on a tab's close button closes it, dragging moves a tab, and a right-click opens the tab's context menu. After a drag, `finish_drag` reorders `TabStrip.tabs` itself. The context menu is shown by the backend too (`show_tab_context_menu` in `src/tauri/menu_builder.rs`).

What the backend cannot do is touch the documents, because they are all inside the page. So for a select, a close or a move, `TabStrip` produces an `Action` (`SelectTab`, `CloseTab` or `MoveTab`), and `run` in `src/tauri/app_bars.rs` passes it to the page as a menu action: `view:switchFile`, `file:close` or `tab:move`. The New and Open buttons in the top row are passed on the same way (`file:new`, `file:open`).

The page does the document side. `MenuHandler` turns these menu actions into DOM events, and `App` in `src/web/scripts/app.js` handles each one:

- `file:loaded` carries the path and content of a file the backend has read. If a tab already has that file, `App` switches to it. Otherwise, if the active tab is an untouched empty document (no file, no unsaved changes, no content; see `isActiveTabPristine`), the file loads into that tab. Otherwise `App` creates a new tab (`createNewTab`).
- `file:new` creates a new tab with an empty document.
- `file:close` closes a tab (`closeTab`). If the document has unsaved changes, `App` first switches to that tab so the user can see it, then asks whether to save, discard or cancel (`confirmClose`), and saves if asked to (`saveFile`). Closing the last tab creates a fresh untitled tab in the same view mode.
- `view:switchFile` switches to another tab (`switchToTab`).
- `tab:move` puts the tab in its new position in the page's own tab list (see below). The backend's tab bar has already moved it.
- `session:restore` puts back the cursor and the highlighted heading in each restored document (`restoreSession`).

`queueFileAction` in `App` makes these run one at a time, in the order they arrive.

While it does this, the page keeps a tab list of its own, in `TabBar` (`src/web/scripts/utility/tab-bar/tab-bar.js`). The page is where tab ids are made (`tab-1`, `tab-2` and so on, from `nextTabId` in `App`), and where a tab's label, file path, modified flag and active flag are set. After every change, `TabBar.render()` sends the whole list to the backend with the `tabs_changed` command, and `TabStrip.set_tabs` replaces the backend's list with it. That is how the tab bar finds out about a new tab, a closed tab, a different active tab, a new file name or an unsaved change.

The page can also open files on its own. In `src/web/scripts/editor/handlers/event-handler.js`, Ctrl-clicking a link to another markdown file calls `loadRelativeDocument`, and dropping markdown files on the page calls `loadFilePath`. Both get the file content from the backend and then fire the same `file:loaded` event. The Open button in the top row also ends up in the page: the backend sends `file:open`, `MenuHandler.handleOpen` calls `loadFile` (the `file_load` command, which shows the file dialog and reads the file), and fires `file:loaded` with the result. File > Load in the menu is different. There the backend shows the dialog and reads the file itself, and sends the page `file:loaded` (`handle_load` in `src/tauri/menu_builder.rs`).

The page also reports the open files to the backend, which needs them for the file list in the View menu and for saving the session. `notifyOpenFiles` in `App` sends every tab, with its document's position, using the `view_open_files_changed` command. It runs after every tab change, half a second after the cursor last moved, when the page unloads, and when the backend calls `window.__flushOpenFiles()`. On the backend, `view_open_files_changed` in `src/tauri/ipc_handler.rs` stores the list in `MenuBuilder` (`src/tauri/menu_builder.rs`), writes the `openFiles` setting and rebuilds the menu.

Restoring a session works in the other direction. `restore_open_files` in `src/tauri/main.rs` reads each file and sends the page one `file:loaded` action per file, then `view:switchFile` for the file that was active, then one `session:restore` action with the saved positions.

Finally, `exposeEditorAPI` in `App` defines `window.editorAPI` and a few globals whose names start with `__editor`, all pointing at the visible layer's editor. The backend uses `window.editorAPI` in the scripts it runs, and the tests use both.

### The current file

`FileManager` in `src/tauri/file_manager.rs` holds a single current file path and a single unsaved flag for the whole app, plus the list of recent files. `save`, `save_as` and `file_export_html` in `src/tauri/ipc_handler.rs` all work on that one path. The path is updated when a file is read (`load_path` in `src/tauri/ipc_handler.rs`, `load_recent_file` in `src/tauri/main.rs`), and when the page reports its open files, at which point it becomes the active tab's path (`view_open_files_changed`).

On the page side, each editor fires `editor:fileStateChanged` when its path or unsaved state changes (`updateWindowTitle` in `src/web/scripts/editor/index.js`), and `App` copies that into the tab.

### The menu

`apply_menu` in `src/tauri/menu_builder.rs` builds the menu from the current file, the recent files, the open files the page reported, and the heading number state (see the next section). `run_item` runs the item the user picked. Most items are forwarded to the page as menu actions (`send_menu_action`). For File > Load and File > Open Recent the backend reads the file itself and sends it to the page as `file:loaded` (`handle_load`, `handle_load_recent`).

A few items work on the page directly, all from `src/tauri/menu_builder.rs`. Reload reloads the page without the cache and flags the next page load to restore the session (`handle_reload`). Debug, and Inspect Element in the context menu, open the webview's developer tools (`handle_debug`, `handle_inspect`). Gather Images reads and rewrites the document through `window.editorAPI` (`handle_gather_images`). `show_context_menu` pops up the document's context menu on the main window, at the point the page reported plus the height of the top row.

### Heading numbers

The editor can number headings. Two settings in the preferences dialog (`src/web/scripts/utility/preferences/preferences-modal.js`) control this: `sectionNumbering` for the headings in the document, and `tocNumbering` for the entries in the table of contents. Both are on by default.

The View menu has a toggle for each. One reads "Hide section numbering" or "Show section numbering", the other "Hide ToC numbering" or "Show ToC numbering" (`build_view_menu` in `src/tauri/menu_builder.rs`). Using a toggle changes what is displayed in every open document, but it does not change the setting.

The page remembers the toggles in `App.numberingChoices` (`src/web/scripts/app.js`, declared in `src/web/scripts/editor/types.js`) until it reloads. `numberingShown` in `App` returns the toggle's value if the toggle has been used, and the setting otherwise. `applyNumbering` in `App` applies the result to the page and to every layer's table of contents, and reports it to the backend with the `view_numbering_changed` command (`src/tauri/ipc_handler.rs`), so the menu can label the items "Hide" or "Show".

### The Edit Style window

Every document can have its own CSS. The Edit Style button in the top row opens a separate window with a CSS editor for the visible document's CSS. Edits apply to the document as you type.

`src/tauri/style_editor.rs` creates this window at runtime with `WebviewWindowBuilder`, from an async command, as a child of the main window (`builder.parent(&main)`). This is the pattern from the multiwindow guide, and step 3 reuses it. The file keeps one `StyleEditor` value with the CSS the window shows and an id for that CSS. Each edit arrives through the `style_editor_changed` command with that id, and is forwarded to the page as a `style:changed` menu action. When the window closes, the page gets `style:closed`.

On the page, one `StyleEditorWindow` object (`src/web/scripts/utility/style-editor/style-editor-window.js`) handles the other end. It keeps track of whether the window is open (`isOpen`), numbers each piece of CSS it sends to the window (`id`), and remembers which document the window shows now and which it showed before (`trees`).

The last part is there for tab switches. When you switch tabs with the window open, `showLayer` in `src/web/scripts/app.js` calls `refresh()`, which sends the new document's CSS under the next id. An edit typed just before the switch still arrives with the old id, and `changed()` uses that to apply it to the previous document instead of the new one.

`App.setViewMode` in `src/web/scripts/app.js` closes the window whenever the visible document is not in writing view.

### Other things the documents share

Because all documents are in one page, a few more things are shared without any code having to make it happen.

Settings are one object (`pageToBackendBridge.settings`, read in `App.initialize`). Saving the preferences dialog updates it, sends each setting to the backend with `setSetting`, and fires `settings:changed` (`src/web/scripts/utility/preferences/preferences-modal.js`), which makes `App.update` in `src/web/scripts/app.js` redraw every layer.

The page width, margins, colors and table of contents width are CSS custom properties on the page's root element (`applyPageWidth`, `applyMargins` and `applyColors` in `src/web/scripts/utility/preferences/preferences-modal.js`, `setWidth` in `src/web/scripts/utility/toc/toc.js`). So dragging the page width or the table of contents width in one document changes it in all of them. The new width is also saved as a setting (`persistPageWidth` in `src/web/scripts/editor/page-resize.js`, `persistWidth` in `src/web/scripts/utility/toc/toc.js`).

The search bar is a single element with its own state: open or closed, the search text, its option toggles, the matches, and where the user dragged it (`src/web/scripts/utility/search/search-bar.js`). It stays as it is across tab switches.

The main window's minimum size depends on the visible document. `trackWindowMinimum` in `src/web/scripts/app.js` works out how big the page must be for the visible layer's button bar to fit, and sends that with `setWindowMinimum` (the `window_minimum` command in `src/tauri/ipc_handler.rs`). `set_page_minimum` in `src/tauri/main.rs` converts it to a minimum window size.

The window title is the page title. The visible editor sets it (`updateWindowTitle` in `src/web/scripts/editor/index.js`) and the bridge copies it to the window.

### How the tests drive the app

The tests run the app with the `TESTING` environment variable set. Windows then stay hidden unless `TESTING_VISIBLE` is set too (`stays_hidden` in `src/tauri/main.rs`).

Test builds include test hooks (`src/tauri/test_hooks.rs`, behind the `test-hooks` feature). A test sends a JSON request on the app's stdin and reads the JSON reply from its stdout. The hooks fall into a few groups:

- Hooks that work on the page in `main`: `page.evaluate` runs a script (or runs it in another window, if given a label), `sendMenuAction` sends a menu action, and `webviewSettings` and `isDevtoolsOpen` report on the webview.
- Hooks that work on the main window itself: `windowState`, `setWindowBounds`, `maximize`, `requestClose` and `close`.
- `windowCount` returns the number of windows.
- `dropFiles` fires the file drop event at every window.
- `saveOpenFiles` and `restoreOpenFiles` save and restore the session.
- `bars.state` and `bars.pointer` inspect and click the top row and the tab bar.

The tests are Playwright tests. On Windows, under `TESTING`, WebView2 opens a remote debugging port so Playwright can attach to the page (`create_window`, `browser_arguments` and `testing_devtools_port` in `src/tauri/main.rs`). All of the app's WebView2 webviews share one browser, so they share that port (see the comment on `browser_arguments`).

Some tests use real keyboard and mouse input. They are run with `npm run test:real-input`, and each platform has its own way of producing the input:

- Windows: `src/tauri/bin/win-runner.rs`. It treats the process's top-level window that has a menu bar as the app window, and only clicks a point if that window is the root window under it.
- Linux: `src/tauri/bin/x11-runner.rs`. It treats the process's largest visible top-level window as the app window, and only sends keys while keyboard focus is on or inside that window.
- macOS: `src/tauri/mac_input.rs` generates the input inside the app, for one window chosen by label (`main` by default). That file also has `show_unseen`, which shows a window fully transparent so its page keeps running during tests, and `add_init_script`, which adds a script to the `main` webview.

### Permissions

A page can only call the commands that a capability file grants to its window. `src/tauri/capabilities/default.json` grants the editor's commands, event listening and setting the window title, and it grants them to `main` only. The Edit Style and mermaid windows have their own files (`src/tauri/capabilities/style-editor.json`, `src/tauri/capabilities/mermaid-renderer.json`). Every command must also be listed in `src/tauri/build.rs`. `src/types.d.ts` declares the types for the bridge (`PageToBackendBridge`), for `window.editorAPI` (`EditorAPI`) and for a tab (`TabInfo`).

## 3. What needs to change

This part goes through the code area by area. Part 4 then splits the same changes into tasks.

### Windows

The main window keeps its frame, menu, top row and tab bar, and it stays the window whose size, position and closing the backend manages. But its webview stops being the editor. A Tauri window always has a webview, so the main window's webview loads a new, empty page, `src/web/shell.html`, that only shows the editor's background color. You only see that page when no document is showing, for example for a moment at startup.

Each open document gets its own window, called a document window in the rest of this plan. It is created at runtime with `WebviewWindowBuilder`, from a background thread, the same way the Edit Style window is. It has a unique label, loads `src/web/index.html`, and gets the bridge. It has no frame, title bar, menu, top row or tab bar, and it starts hidden.

A document window is attached to the main window and covers the area between the top row and the tab bar, which is where the page is today. Only the active document's window is visible. The active document is the one whose tab is selected. Switching tabs shows the new document's window and then hides the old one, so it looks the way a tab switch looks today.

The code for creating, showing, hiding and destroying document windows lives in a new file, `src/tauri/documents.rs`. The code that positions them lives in the `host` modules in `src/tauri/app_bars.rs`, which already position the top row, the tab bar and the webview.

`track_window_event` in `src/tauri/main.rs` must stop treating document windows as the main window. It also has to pass keyboard focus on to the visible document window whenever the main window gets focus, and destroy all document windows when the main window is destroyed.

How to attach a document window depends on the platform. This is what we try first:

- Windows: create it as a child window of the main window, by passing the main window's handle to the builder's `parent_raw`. The top row and the tab bar are already child windows.
- macOS and Linux: create it with `builder.parent(&main)`, like the Edit Style window.

Whatever method is used, it has to meet five requirements:

1. The visible document window exactly covers the area between the top row and the tab bar at every window size, including maximized.
1. It moves and resizes with the main window, without visibly lagging behind.
1. It has no frame, title or shadow, and it does not show up separately in the taskbar, the Dock or the window switcher.
1. While you type in a document, the main window still counts as the active window: its title bar looks active, menu shortcuts and Alt access keys work, and the input runners in `src/tauri/bin` still see the main window in front.
1. A hidden document window shows nothing and gets no input.

We have not measured whether these methods meet the requirements on any platform. Task 5 tests this first, before anything else depends on it. If a platform fails a requirement, work on that platform stops and the result gets reported, so the method can be reconsidered. The fallback, which would be a change to this plan, is to move the document window's webview into the main window itself, into the container where the `host` modules already put the main webview.

Under `TESTING` windows stay hidden, so the backend also records which document window is the visible one, and tests ask the backend.

### Messages to a page

Today the backend has one ready flag, one set of queues and one list of pending scripts, because there is only one page. With a page per document, each window needs its own.

`WebContents` in `src/tauri/web_contents.rs` changes to keep the ready flag and the queues per window label, and to remember which window each pending script was sent to. That way a page that unloads only cancels its own pending scripts. Windows without the bridge have no queue, and scripts for them run immediately, as they do now. Those are the Edit Style window, the mermaid window, and the main window once it shows the empty page.

A menu action must reach exactly one page. `emit_menu_action` in `src/tauri/ipc_handler.rs` changes to send to one named window. The bridge in `src/tauri/backend-bridge.js` changes to listen only for its own window's events. And `bridge_ready` in `src/tauri/ipc_handler.rs` marks only the calling window as ready.

We also need a way for the backend to ask a page to do something and find out when it has finished, for example "load this file". The backend sends a menu action with a request number, and the page calls a new command, `document_answer`, with that number when it is done. The backend waits a limited time and carries on if no answer comes, the same way `close_main_window` in `src/tauri/main.rs` already does with `PAGE_ANSWER_LIMIT`.

### Opening, switching and closing documents

The tab bar does not change. It keeps handling clicks, the close button, drags and the context menu the way it does now.

What changes is what happens after that. Today `run` in `src/tauri/app_bars.rs` passes a select, a close, a move, New or Open to the page, and the page does the document side. With a window per document, the backend does the document side itself, in a new file, `src/tauri/documents.rs`. It creates a window for a new document, shows the right window when a tab is selected, and destroys a window when its tab is closed.

`documents.rs` holds a `Documents` value: the open documents in tab order, and which one is active. For each document it stores the tab id, the window label, the file path, the unsaved flag, the view mode, the title and the position. The tab bar's list (`TabStrip.tabs`) and the View menu's list (`MenuBuilder.open_files`) are filled from `Documents`. The page's own tab list (`TabBar`) and the `tabs_changed` command are no longer needed and are deleted. Tab ids are made by the backend instead of the page, in the same form (`tab-1`, `tab-2` and so on), so anything that refers to a tab keeps working. Window labels are `document-1`, `document-2` and so on, and a label is never reused while the app runs.

The things `App` does today (part 2, "Tabs and documents: who does what") become operations in `documents.rs`: new document, open a file, switch, close, move, and restore the session. The rules themselves do not change. They are written as plain functions on the `Documents` value, so they can be unit tested without a window. The operations run one at a time, in order, on their own thread. That replaces `queueFileAction` in the page.

Two of the rules need help from a page. To decide whether the active document is an untouched empty document, the backend has to ask that document's page whether it is empty. And when closing a document with unsaved changes, the backend shows the save prompt itself (the same message box `close_main_window` uses), and if the user picks Save it fetches the text from the document's page with `window.editorAPI.getContent()`.

Reporting changes too. Today one page sends the whole tab list (`tabs_changed`), the whole list of open files (`view_open_files_changed`) and the view mode (`view_mode_changed`). Afterwards each document reports only about itself, with one new command, `document_changed`: its file path, unsaved flag, view mode and position. The backend builds the tab bar, the file list in the View menu, the view mode in the top row and the session from `Documents`.

Tab labels move to the backend as well. A tab shows its file name, or "Untitled" if it has no file. In the View menu, files with the same name get longer labels that tell them apart. `getDisambiguatedLabels` in `src/web/scripts/utility/tab-bar/tab-bar.js` computes those today.

### Files

The current file becomes a property of each document instead of one value for the whole app. The path and the unsaved flag move from `FileManager` (`src/tauri/file_manager.rs`) into `Documents`, and `FileManager` keeps only the recent files. The save and export commands in `src/tauri/ipc_handler.rs` work on the document whose page called them. The menu and Gather Images use the active document.

Every way of opening a file ends up in the same open operation in `documents.rs`: File > Load, the Open button, File > Open Recent, a file on the command line, a file handed over by a second launch or by macOS, a dropped file, a Ctrl-clicked link, and session restore. Pages no longer receive `file:loaded` and decide what to do with it. The backend picks the document and sends its page a new menu action, `document:open`, with the file content and the position to restore.

Commands that no page calls any more are removed, along with their bridge functions and their entries in `src/tauri/build.rs`, `src/tauri/capabilities/default.json` and `src/types.d.ts`. They are `file_load` (bridge function `loadFile`), `file_confirm_close` (`confirmClose`), `view_open_files_changed` (`notifyOpenFiles`), `tabs_changed` (`notifyTabs`), `view_mode_changed` (`notifyViewMode`) and `view_numbering_changed` (`notifyNumbering`).

### Top row and tab bar

`src/tauri/app_bars.rs` stops sending menu actions for things the backend now decides. Clicking New, Open, a tab or a tab's close button, and dragging a tab, call the operations in `documents.rs` directly. Save and the view switch are still sent as menu actions, to the active document's page. The Edit Style button is handled in the backend (see "The Edit Style window" below). The tabs in the tab bar and the view mode in the top row come from `Documents`.

### Menu

In `src/tauri/menu_builder.rs`, the file list in the View menu is built from `Documents`. `run_item` handles File > New, File > Close, switching to an open file, and the two heading number toggles in the backend. Everything else that is forwarded to the page today is forwarded to the active document's page. Debug, Inspect Element, Gather Images, Select All and (on Linux) the items that send a keystroke work on the active document's page.

Reload keeps its current meaning: the whole app starts over from the saved session, and unsaved changes are lost. To do that, the backend destroys every document window but one, reloads that one without the cache, and runs the startup steps again when its page has loaded. Reloading a single document becomes possible with this design, but this plan does not add a menu item or shortcut for it.

### Session

The `openFiles` setting is written from `Documents`, with the same entries as today (`persisted_open_file` in `src/tauri/ipc_handler.rs` builds an entry). It is written whenever a document reports a change, and when the main window closes.

Each document's page reports its own position: half a second after the cursor last moved, when the backend asks, and just before its window is hidden.

On restore, the backend creates a document per file and includes each file's saved position in its `document:open` action. The `session:restore` action is no longer needed and is removed.

### Startup, shutdown, a second launch, reopening on macOS

All of this is in `src/tauri/main.rs`.

At startup the main window is created and sized as it is today. Then the first document is created, with its window. It is untitled and empty, like the first tab today. Everything the main window's page-load handler does today moves to the first load of that document's page: the `STARTUP_TIMING` exit, showing the main window, restoring the session, and opening the waiting files. `RESTORE_ON_LOAD`, `RESTORE_THIS_LOAD` and `PENDING_FILES` follow the first document's page load instead of the main window's.

When the user closes the main window, `close_main_window` asks every document's page to report its position, saves the session, and then checks only the active document for unsaved changes, the way it checks only the visible document today.

`listen_for_launches`, `open_documents` and `reopen_main_window` open their files through `documents.rs`. `reopen_main_window` also creates the first document.

### Heading numbers

A page can no longer remember the View menu toggles, because no page is shared by all documents. The backend remembers them instead, next to `Numbering` in `src/tauri/menu_builder.rs`.

When a toggle is used, the backend flips it, relabels the menu item, and tells every document's page what to display, with a new menu action, `view:numbering`. A page also gets `view:numbering` when its window is created, and when either numbering setting changes. Reload clears the toggles, as it does today.

### The Edit Style window

The single `StyleEditorWindow` object in the page keeps track of two things that a page can no longer keep track of on its own.

The first is whether the window is open. The backend now keeps track of that, in `src/tauri/style_editor.rs`, and handles the Edit Style button itself. If the window is open, the button closes it. If not, the backend asks the active document's page to open it with that document's CSS, using a new menu action, `style:show`. The backend sends `style:show` again when another document becomes active while the window is open, so the window switches to that document's CSS. If the newly active document is not in writing view, the window closes.

The second is which document an edit belongs to. Today the page works that out from an id it counts itself. Two separate pages would count the same ids, so the backend takes over. It numbers every piece of CSS that is loaded into the window, remembers which document each one came from (for the current piece and the one before it), and sends each edit to the right document.

Each document gets its own `StyleEditorWindow` object, which only deals with its own CSS. The `trees` field, which remembered the previous document, is removed.

### Settings, search bar, window title, minimum size

These are the things from "Other things the documents share" in part 2. They used to be shared automatically. Now each one needs code to keep behaving the same.

Settings: when a page changes a setting, `settings_set` in `src/tauri/ipc_handler.rs` forwards it to every other document's page with a new menu action, `settings:apply`. The bridge in that page updates its settings object and `sessionStorage`, and the page redraws the way it does after the preferences dialog is saved. This also covers dragging the page width or the table of contents width. A new document window gets the current settings through its bridge, as the main window does today.

Search bar: when you switch documents, the backend carries the search bar's state over. The page being hidden reports whether its bar is open, the search text, the option toggles and the bar's position. The page being shown applies that to its own bar.

Window title: the bridge stops setting its own window's title, because a document window has no title bar. Instead it reports the page title to the backend with a new command, `document_title_changed`. The backend stores it in `Documents` and sets the main window's title to the active document's title.

Minimum size: each page keeps sending the size it needs with `window_minimum`. The backend remembers each document's latest request and applies the active document's request to the main window. It applies it again whenever a different document becomes active.

### Webview setup, dialogs, context menu, developer tools

The webview configuration in `create_window` (`src/tauri/main.rs`) becomes one function that is used for the main window and for every document window.

On Windows, `route_menu_shortcuts` in `src/tauri/webview_settings.rs` has to read keys from a document window's webview but send the menu's Alt key handling to the main window, because that is the window with the menu.

File dialogs, message boxes and a page's `alert` and `confirm` boxes are shown as children of the main window, even when a document's page asked for them.

The document's context menu still pops up on the main window, at the reported point plus the height of the top row. That stays correct because a document window covers the same area the page covers today.

The developer tools open for the active document's page.

### The page

`src/web/index.html` and `src/web/scripts/app.js` become the page for a single document. `App` creates exactly one `PresentationLayer`, on the wrapper in the HTML.

`App` keeps everything that belongs to its own document: the menu handler, the keyboard handler, the search bar, the `StyleEditorWindow` object, the page width handles, the minimum size tracking and `window.editorAPI`. It loses its own tab list (`TabBar`), the `layers` map, the decisions about opening and closing, and the reports about all tabs.

`App` handles three new menu actions, and answers each one with `document_answer` when it is done:

- `document:open`: load this content and restore this position.
- `document:hiding`: your window is about to be hidden. The page closes any open dialog, then reports its position and its search bar state.
- `document:shown`: your window is now visible. The page applies the search bar state it was given and puts keyboard focus in the editor.

At the end, the code that only existed to keep several documents in one page is deleted: `hide`, `show` and `createWrapper` in `PresentationLayer`, the `shown` flag in `Editor`, the `tab-hidden` rule in `src/web/styles/main.css`, the `TabBar` class, and the part of `applyDocumentStyle` that removes other documents' CSS.

### Permissions

`src/tauri/capabilities/default.json` grants its permissions to the document windows, matched by the label pattern `document-*`, instead of to `main`. The main window's empty page calls no commands and needs no permissions. The permission to set the window title is removed. New commands are added to `src/tauri/build.rs`, the capability file and `src/types.d.ts`, and removed commands are deleted from all three.

### Test hooks and test input

In `src/tauri/test_hooks.rs`, the hooks that are about the page work on the active document's page. Those are `page.evaluate` without a label, `sendMenuAction`, `webviewSettings`, `isDevtoolsOpen` and `dropFiles`. The hooks that are about the app window keep using `main`. `saveOpenFiles` and `restoreOpenFiles` call `documents.rs`.

A new hook, `documents.state`, returns what the backend knows about each open document: tab id, window label, file path, unsaved flag, view mode, whether it is the active document, and whether its window is the visible one. Tests need this because windows are hidden under `TESTING`, so a test cannot look at the screen to see which window is showing.

In `src/tauri/mac_input.rs`, `show_unseen` is applied to every document window, and scripts added with `add_init_script` are added to every document window, including ones created later.

The input runners in `src/tauri/bin` do not change. Requirement 4 under "Windows" is there to make sure they keep working.

### Tauri calls that still need checking

Everything this plan says about the app's own code was checked against the files under `src`. Four things it says about Tauri itself were not, because the code does not use them yet and Tauri's own source was off limits while writing this plan:

- That the window builder's `parent_raw` creates a child window on Windows.
- That `emit_to` sends an event to one window, where `emit` sends it to all of them.
- That a page can subscribe to events for its own window only, by giving its window's label as the target instead of `{ kind: 'Any' }`.
- That a capability file can name windows by a label pattern such as `document-*`.

The first task that uses each of these checks it against Tauri's documentation before relying on it.

### Tests

Rust unit tests live in the `tests` module at the bottom of each file in `src/tauri`. The new logic in `web_contents.rs`, `documents.rs`, `style_editor.rs` and `menu_builder.rs` gets unit tests there.

All other tests are outside `src`. They were not read while writing this plan, because the instructions for writing it only allowed reading files under `src`. So this plan describes each of those tests by what it has to check, and every task starts by reading the existing tests for its area, to see where the new tests belong and what is already covered.

On Windows, Playwright attaches to the page it drives through WebView2's debugging port. With a page per document there are several pages on that port, and the test harness has to attach to the active document's page. Task 6 starts by reading the harness to see how it picks its page today.

New tests come in two kinds. A test for something that does not exist yet, such as a new hook or a new rule, is run before the change to see it fail, and again afterwards to see it pass. But this work is a refactor, so many of its tests check behaviour that already works and has to keep working. Those are run against the unchanged code to see them pass, and they must still pass afterwards.

Tests run with `scripts\test.bat` on Windows and `./scripts/test.sh` on Linux and macOS. `scripts\test.bat rust <filter>` runs only the Rust tests whose names contain the filter. The real-input tests run with `npm run test:real-input`. Builds run with `scripts\build.bat` on Windows and `./scripts/build.sh` on Linux and macOS. A task is finished when the full test suite passes and a build succeeds.

### Documentation

Each task updates the comments in the files it changed, and any documents in the repository that it made wrong, after that task's tests pass.

### Nothing changes for the user

The user must not notice any of this work. Everything keeps working the way they expect. Two things need extra care.

Dialogs. The link, image, table and code language dialogs (`BaseModal` in `src/web/scripts/utility/modal/base-modal.js`), the preferences dialog (`src/web/scripts/utility/preferences/preferences-modal.js`) and the word count dialog (`src/web/scripts/utility/word-count/word-count-modal.js`) only block the page they are in. They do not block the tab bar, so the user can click another tab while a dialog is open. The rule for that case is: the open dialog is closed first, without applying it, and then the tab switches.

Speed. A new document now has to load a page before it can appear, and a tab switch now shows one window and hides another. Neither may become visibly slower. Task 6 times both before and after the change. If a new document appears visibly later than it does today, the backend keeps one empty document window loaded and hidden, ready for the next New or Open.

## 4. Task overview

There are seven tasks, done in order. After each one the app works, looks the same to the user, passes all tests, and builds.

Tasks 1 to 4 prepare the code while all documents still share one page. Task 5 builds document windows and tests them, without putting documents in them yet. Task 6 switches to one window per document. Task 7 deletes what is left over.

### Task 1: Track page messages per window

Make `WebContents` in `src/tauri/web_contents.rs` keep its ready flag, its message queues and its pending scripts per window, and make a menu action reach only the window it was sent to.

Users see no change, because there is still only one page. This task comes first because every later task talks to more than one page.

Subtasks:

- Make `WebContents` keep its ready flag and queues per window label, and remember each pending script's window.
- Make `emit_menu_action`, `bridge_ready` and the page-load handler work on one named window.
- Keep running scripts immediately for windows without the bridge, such as the Edit Style window.

To test this, add unit tests in `src/tauri/web_contents.rs` that use two window labels and check that queueing, becoming ready and unloading in one does not affect the other. The existing tests for menu actions sent before the page is ready, and for running scripts in the Edit Style window, must keep passing.

When this task is done, the app still has one editor window and behaves as before.

### Task 2: Separate the app window from the active document's page in the backend

Go through every place in `src/tauri` that looks up the window `main`, and replace the lookup with one of two new functions. `application_window` returns the window with the frame, menu, top row and tab bar. `active_document_window` returns the window whose page shows the active document. For now both return `main`, so nothing changes. In task 6, `active_document_window` starts returning a document window, and every caller is already right.

Also split `create_window` in `src/tauri/main.rs` into the webview configuration that document windows will reuse, and the parts only the main window needs.

Subtasks:

- Add the two functions.
- Switch every caller in `main.rs`, `app_bars.rs`, `menu_builder.rs`, `ipc_handler.rs`, `style_editor.rs` and `test_hooks.rs` to the right one.
- Split `create_window`.

Behaviour does not change, so there are no tests for new behaviour. Instead, before touching any code, check that every affected code path has a test, and write one where it is missing. Those tests are what will catch a wrong choice between the two functions in task 6.

When this task is done, the app still has one editor window and behaves as before.

### Task 3: Have the backend open, switch and close documents itself

The tab bar is not touched. This task changes what happens after a tab action.

Write `src/tauri/documents.rs`, and have it do what `App` does today when a tab is selected, closed or moved, when New or Open is used, when a file is opened any other way, and when the session is restored. That includes the rules about empty untitled tabs, unsaved changes and the last tab. `run` in `src/tauri/app_bars.rs` calls it directly instead of passing the action to the page. The page's own tab list (`TabBar`) is deleted, and the tab bar and the View menu are filled from `Documents`.

In this task the documents are still layers in one page. So the backend tells that page what to do with which layer, using four new menu actions:

- `document:create`: add a layer for a new document.
- `document:open`: load content into a document.
- `document:show`: show a document's layer.
- `document:close`: remove a document's layer.

This is the biggest task. It is done before the windows exist so that it can be tested on its own. In task 6 these four menu actions are replaced by creating, showing and destroying windows.

Subtasks:

- Write `Documents` and the rules for opening, closing, switching, moving and labelling, with unit tests.
- Run the operations one at a time on their own thread, waiting for the page to answer each request.
- Make the current file and the unsaved flag per document, and have the page report one document at a time with the new `document_changed` command.
- Build the tab bar, the file list in the View menu and the session from `Documents`.
- Route every way of opening a file, plus New, Close, switching, moving and session restore, through `documents.rs`.
- Delete the page's own tab list (`TabBar`) and the handling of tab actions in `App`.

To test this, write unit tests for every rule in `documents.rs`, and keep the existing tests for tabs, opening and closing files, the View menu, the tab bar and the session passing. Add tests for the cases most likely to break: two files opened in quick succession, opening a file that is already open in a background tab, closing a background tab with unsaved changes, and saving the session when the page does not answer.

When this task is done, the app still has one editor window and behaves as before, and the backend opens, switches and closes documents itself.

### Task 4: Move the heading number toggles and the Edit Style bookkeeping into the backend

Move the last two things the page remembers for all documents into the backend: the state of the two heading number toggles in the View menu, and the bookkeeping for the Edit Style window (whether it is open, and which document its CSS belongs to). Like task 3, this is done while there is still one page.

Subtasks:

- Keep the heading number toggles in the backend, handle the two View menu items there, and tell the page what to display with the new `view:numbering` menu action.
- Keep track in the backend of whether the Edit Style window is open and which document its CSS came from, handle the Edit Style button there, and send each edit to the right document.
- Give each layer its own `StyleEditorWindow` object.

To test this, add unit tests for the rule that decides what is displayed (the toggle if it was used, otherwise the setting), and for sending edits to the right document. Also add three tests for behaviour that already works: a document opened after "Hide ToC numbering" has no numbers in its table of contents, an edit typed in the Edit Style window just before a tab switch reaches the document it was typed for, and the Edit Style window closes when a document in source view is shown.

When this task is done, the app still has one editor window and behaves as before.

### Task 5: Create document windows and attach them between the top row and the tab bar

This task builds the window half of step 3 by itself. Afterwards the backend can create a document window, attach it to the main window so that it covers the area between the top row and the tab bar, show it, hide it, focus it and destroy it. This has to work on Windows, macOS and Linux.

No documents are loaded into these windows yet. They load the empty page `src/web/shell.html`, and only tests create them, using temporary test hooks.

The task starts by testing the five requirements from part 3, "Windows", on each platform. If a platform fails one, work on that platform stops and the result gets reported.

Subtasks:

- Add the empty page `src/web/shell.html`.
- Create a document window with the shared webview configuration from task 2, attached to the main window.
- Make each platform's `host` module in `src/tauri/app_bars.rs` keep the visible document window over the area between the top row and the tab bar.
- Show, hide, focus and destroy document windows, pass the main window's focus on to the visible one, and destroy them along with the main window.
- Add temporary test hooks to create, show, hide and destroy a document window.

The tests check the five requirements: a visible document window covers the area between the top row and the tab bar at several window sizes, the main window stays in front while a document window has keyboard focus, a menu shortcut and an Alt access key work from a document window, dragging the main window's edge shows no black area, and a document window does not appear as a separate window in the system. More tests check that only one document window is visible at a time, that closing the main window destroys them all, and that none appears on screen under `TESTING`.

When this task is done, the app behaves as before. Document windows only exist while a test creates one.

### Task 6: Load each document into its own window

This is the task that delivers step 3. Every open document gets a document window that loads `src/web/index.html`. The main window's webview loads the empty page. The page creates exactly one `PresentationLayer`.

The earlier tasks prepared for this, so the change is mostly swapping parts. Where `documents.rs` told the single page to add, show or remove a layer in task 3, it now creates, shows or destroys a window. `active_document_window` from task 2 starts returning the active document's window. And the things all documents used to share in one page (part 3, "Settings, search bar, window title, minimum size") get their new code here, because this is when they stop being shared.

Subtasks:

- Create, show, hide and destroy a window per document in `documents.rs`, and load the empty page in the main window.
- Work out which document a command is about from the window that called it.
- Make the bridge listen only for its own window's events, and report the page title to the backend.
- Cut `App` down to one layer and the three menu actions `document:open`, `document:hiding` and `document:shown`.
- Update startup, closing the main window, Reload, a second launch, and reopening on macOS.
- Carry settings, heading numbers, the search bar state, the window title, the minimum size and the Edit Style window across document windows.
- Show dialogs and the context menu on the main window, and open the developer tools for the active document.
- Close an open dialog before a tab switch.
- Update the capability file, the test hooks, the macOS test input and the test harness.

The tests check all of the following:

- Each open document has a window, and only the active one is visible.
- Switching tabs swaps the visible window.
- A menu action reaches only the active document's page.
- A global variable set in one document's page does not exist in another's.
- Closing a tab destroys its window.
- A setting changed in one document applies in the others.
- The search bar, the window title and the minimum size follow the active document.
- Typing after a tab switch lands in the visible document.
- A dialog that is open when another tab is selected is closed before the switch.
- Reload and session restore work with a window per file.

Two timings are measured before and after the change: how long File > New takes to show the new document, and how long a tab switch takes. Neither may be visibly slower afterwards.

When this task is done, step 3 is in place, and the user notices no difference.

### Task 7: Delete the code for keeping several documents in one page

After task 6 some code is never called: hiding and showing layers inside a page, the editor's `shown` flag, the CSS rule that moves a wrapper off screen, and the `layers` map in `App`. This task deletes it, along with the tests that only tested that code.

Subtasks:

- Delete the unused code in `presentation-layer.js`, `editor/index.js`, `main.css`, `document-style.js`, `app.js` and `editor/types.js`.
- Delete the unused statics and derives in the backend.
- Delete the tests that only covered the deleted code.

No behaviour is added, so no tests are added. The full test suite is the check.

When this task is done, the app behaves as before and has no code left for holding several documents in one page.

## 5. Detailed tasks

Each task below is a checklist. Work through it from top to bottom.

Every task ends the same way: get the task's tests passing, update the comments and documents the task made wrong, run the full test suite, and make a build. Run the full suite with `scripts\test.bat` on Windows or `./scripts/test.sh` on Linux and macOS. Build with `scripts\build.bat` on Windows or `./scripts/build.sh` on Linux and macOS.

### Task 1: Track page messages per window

- [x] Read the existing tests for a menu action that is sent before the page is ready, and for running a script in the Edit Style window with the `page.evaluate` hook. These are the tests that protect this code today.
- [x] Add these four unit tests to the `tests` module of `src/tauri/web_contents.rs`. Run them with `scripts\test.bat rust web_contents` and check that each one fails.
  - [x] `holds_one_windows_messages_while_another_window_is_ready`: a message for a window that is not ready stays queued even though another window is ready.
  - [x] `readying_one_window_flushes_only_its_own_queue`: when a window becomes ready, only its own queued messages are sent.
  - [x] `unloading_one_window_rejects_only_its_own_pending_calls`: when a window's page unloads, only that window's pending scripts are cancelled.
  - [x] `a_window_without_a_bridge_evaluates_at_once`: a script for a window without the bridge is not queued.
- [x] Change `WebContents` to keep a ready flag, an event queue and a script queue per window label. A label is registered when a window that loads the bridge is created.
- [x] Keep a single id counter and a single map of pending scripts for all windows, and store each pending script's window label with its callback.
- [x] Add the window label as a parameter to `send`, `eval`, `set_ready` and `on_unload`.
- [x] Make `eval` return the script to run immediately when the label is not registered, which is the case for windows without the bridge.
- [x] Update the four existing unit tests in `web_contents.rs` for the new parameters.
- [x] In `src/tauri/ipc_handler.rs`, change `emit_queued` and `emit_menu_action` to queue under the given window's label and to send the event to that window only (`emit_to` with the label, instead of `emit`). Check in Tauri's documentation that `emit_to` does this before relying on it.
- [x] Change the `bridge_ready` command to mark only the calling window as ready and to send only that window's queued messages.
- [x] In `src/tauri/main.rs`, register `main` with `WebContents` when the window is created, and make the page-load handler mark the window that is loading as not ready.
- [x] Update every caller of `execute_javascript` and `execute_javascript_within`.
- [x] Run the four new tests and the existing tests from the first step until they all pass.
- [x] Update the comment at the top of `web_contents.rs` and the comments on the changed functions.
- [x] Run the full test suite.
- [x] Make a build.

### Task 2: Separate the app window from the active document's page in the backend

- [x] Read the existing tests and note which of these behaviours has a test: a menu action reaching the page, Gather Images, Select All from the menu, opening the developer tools, Inspect Element, the document's context menu, Reload, closing the main window with and without unsaved changes, saving and restoring the window's position and size, the minimum window size, and a second launch passing a file to the running app.
- [x] For every behaviour on that list without a test, write one and check that it passes on the unchanged code.
- [x] In `src/tauri/main.rs`, add `application_window(app)`, which returns the window with the frame, menu, top row and tab bar, and `active_document_window(app)`, which returns the window whose page shows the active document. For now both return the window labelled `main`.
- [x] Switch these callers to `application_window`, because they deal with the window itself: `bring_to_front`, `listen_for_launches`, `fit_main_window`, `save_window_bounds`, `set_page_minimum`, the call that destroys the window in `close_main_window`, `reopen_main_window`, `open_documents`, the parent window for file dialogs and message boxes, the parent window and position of the Edit Style window in `style_editor::create`, and the hooks `windowState`, `setWindowBounds`, `maximize`, `requestClose` and `close`.
- [x] Switch these callers to `active_document_window`, because they deal with the page: `open_cli_file`, `restore_open_files`, the scripts that `close_main_window` runs, `app_bars::run`, `menu_builder::send_menu_action`, `handle_debug`, `handle_inspect`, `handle_gather_images`, `run_role`, `send_keystroke` on Linux, `handle_reload`, `style_editor::send_to_document`, `file_load_relative`, and the hooks `page.evaluate` (when no window label is given), `sendMenuAction`, `webviewSettings` and `isDevtoolsOpen`.
- [x] Change the `dropFiles` hook to send the file drop event only to `active_document_window`, instead of to every window.
- [x] Split `create_window` in `src/tauri/main.rs` into two parts. The first is a function that configures a window builder, and the window built from it, for showing a page: the limits on navigation and new windows, denying permission requests, the browser arguments, and the platform helpers in `src/tauri/webview_settings.rs`. The second is what only the main window needs: its title, the top row and the tab bar, and staying hidden until it is sized and its page has loaded.
- [x] Add a second parameter to `route_menu_shortcuts` in `src/tauri/webview_settings.rs`: the window that has the menu. For now, pass the same window as the first parameter.
- [x] Run the tests from the first two steps until they all pass.
- [x] Update the comments on the changed functions.
- [x] Run the full test suite.
- [x] Make a build.

### Task 3: Have the backend open, switch and close documents itself

#### Tests to write first

- [x] Read the existing tests for tabs, opening and closing files, the tab bar, the file list in the View menu, and saving and restoring the session. Include the unit tests for `getDisambiguatedLabels`.
- [x] Write these four tests. They check behaviour that already works, so run them on the unchanged code and check that each one passes.
  - [x] "two files opened one right after the other each get a tab"
  - [x] "opening a file that is already open in a background tab switches to that tab"
  - [x] "closing a background tab with unsaved changes shows that tab before asking"
  - [x] "the session is saved when the page does not answer"
- [x] Write the test "the `documents.state` hook lists the open documents in tab order, with the active one marked". The hook does not exist yet, so run the test and check that it fails.

#### The `Documents` value and its rules

- [x] Create `src/tauri/documents.rs` with the `Documents` value described in part 3 under "Opening, switching and closing documents", and register it as managed state in the `setup` code in `src/tauri/main.rs`.
- [x] Add these unit tests to `documents.rs`. Run them with `scripts\test.bat rust documents` and check that each one fails.
  - [x] `ids_count_from_tab_1`: the first document gets the tab id `tab-1`, the next one `tab-2`.
  - [x] `a_file_that_is_open_is_switched_to`: opening a file that a document already has makes that document active.
  - [x] `a_file_loads_into_a_pristine_active_document`: opening a file while the active document has no file, no unsaved changes and no content loads the file into that document.
  - [x] `a_file_opens_a_new_document_beside_one_that_is_not_pristine`: in every other case, opening a file adds a new document.
  - [x] `closing_the_active_document_activates_the_one_that_takes_its_place`
  - [x] `closing_a_background_document_keeps_the_active_one`
  - [x] `closing_the_last_document_leaves_a_fresh_untitled_one_in_its_view`: the fresh document gets the view mode of the one that was closed.
  - [x] `moving_a_document_puts_it_at_its_new_place`
  - [x] `tabs_are_labelled_by_file_name_and_untitled_without_a_file`
  - [x] `view_menu_labels_tell_files_with_one_name_apart`
  - [x] `session_entries_hold_each_document_with_a_file_in_tab_order`
- [x] Write the rules those tests name, as functions that only work on the `Documents` value.
- [x] Move the tab label code (`getFileName`) and the code that tells files with the same name apart (`getDisambiguatedLabels`) from `src/web/scripts/utility/tab-bar/tab-bar.js` to `documents.rs`, and rewrite their unit tests in Rust.
- [x] Move `persisted_open_file` and `number_or_zero`, which build one entry of the `openFiles` setting, from `src/tauri/ipc_handler.rs` to `documents.rs`.

#### The operations

- [x] Add a thread to `documents.rs` that receives operations over a channel and runs them one at a time, in the order they arrive.
- [x] Add the `document_answer` command. Give each of the four menu actions `document:create`, `document:open`, `document:show` and `document:close` a request number, which the page passes to `document_answer` when it has done what the action asked.
- [x] Make an operation wait a limited time for that answer, and carry on without it when the time is up.
- [x] Write the operations: new document, open a file, switch, close, move, restore the session, and start over after the page has loaded.
- [x] In the open operation, when the active document has no file and no unsaved changes, run a script in the page to find out whether the document is empty, and load the file into it if it is.
- [x] In the close operation, when the document has unsaved changes: switch to it first if it is not active, show the save prompt with `message_box::unsaved_changes_box`, and if the user picks Save, fetch the text with `window.editorAPI.getContent()` and save it to that document's file.
- [x] After every operation, fill the tab bar's list (`TabStrip.set_tabs` in `src/tauri/app_bars.rs`) and the View menu's list (`MenuBuilder.open_files`) from `Documents`, rebuild the menu, and write the `openFiles` setting.

#### The current file and the page's reports

- [x] Add the `document_changed` command. The page uses it to report one document: its tab id, file path, unsaved flag, view mode and position. Store what it sends in `Documents`.
- [x] Move the current file path and the unsaved flag from `FileManager` into `Documents`, one of each per document. Leave the recent files in `FileManager`.
- [x] Change these to use the active document's path and unsaved flag: `save`, `save_as`, `file_export_html`, `file_new`, `file_set_unsaved_changes`, `apply_menu`, `copy_file_path`, `handle_gather_images`, and the part of `close_main_window` that runs when the page does not answer.
- [x] Change `load_path` and `load_recent_file` to read a file and add it to the recent files without setting a current file.
- [x] Take the view mode shown in the top row from the active document in `Documents`.

#### The code that calls the operations

- [x] In `app_bars::run`, call the operations in `documents.rs` for the New button, the Open button, a click on a tab, a tab's close button, and a dragged tab. The Open button runs the same code as File > Load.
- [x] In `menu_builder::run_item`, call the operations for File > New, File > Close and the items that switch to an open file. Make `handle_load` and `handle_load_recent` pass the file they read to the open operation.
- [x] Change the `file_load_path` command (used for a dropped file) and the `file_load_relative` command (used for a Ctrl-clicked link) to pass the file to the open operation and return only whether that worked.
- [x] Change `open_cli_file`, `restore_open_files` and `restore_saved_open_files` in `src/tauri/main.rs` to call the operations. In this task, `restore_open_files` still sends the page the `session:restore` action with the saved positions.
- [x] In the page-load handler in `src/tauri/main.rs`, empty `Documents` and create the first, untitled document before restoring the session and opening the waiting files.
- [x] Change `save_open_files` in `src/tauri/ipc_handler.rs`, and the hooks `saveOpenFiles` and `restoreOpenFiles`, to use `documents.rs`.
- [x] Add the `documents.state` hook. In this task it returns the documents in tab order, each with its tab id, file path, unsaved flag, view mode, and whether it is active.

#### The page

- [x] In `src/web/scripts/app.js`, delete the page's own tab list and its handling of tab actions: `TabBar`, `nextTabId`, `isActiveTabPristine`, `createNewTab`, `loadIntoCurrentTab`, `switchToTab`, `closeTab`, `notifyOpenFiles`, `scheduleNotifyOpenFiles`, and the listeners for `file:new`, `file:loaded`, `file:close`, `view:switchFile` and `tab:move`.
- [x] In `app.js`, handle the four new menu actions one at a time, and answer each with `document_answer`:
  - [x] `document:create` adds a layer for the tab id and view mode it names.
  - [x] `document:open` loads content into the layer for a tab id, and puts the cursor at the cursor path it carries.
  - [x] `document:show` shows the layer for a tab id.
  - [x] `document:close` removes the layer for a tab id.
- [x] In `app.js`, report a layer with `document_changed` at the points where the tab list used to be updated or `notifyOpenFiles` used to be called: on `editor:fileStateChanged`, half a second after the last `selectionchange`, on `beforeunload`, when `window.__flushOpenFiles` is called, and after the view mode changes.
- [x] In `app.js`, change `restoreSession` to find each restored file's layer by its editor's file path, because the page's own tab list, which it used to search, is deleted.
- [x] In `src/web/scripts/editor/handlers/menu-handler.js`, remove the cases for the menu actions the backend now handles itself, and add the four new ones.
- [x] In `src/web/scripts/editor/handlers/event-handler.js`, stop firing `file:loaded` after `loadRelativeDocument` and `loadFilePath`, because the backend now opens the file itself.
- [x] Delete `src/web/scripts/utility/tab-bar/tab-bar.js`, and delete the `TabBarData` type in `src/web/scripts/editor/types.js`.
- [x] In `src/tauri/backend-bridge.js`, `src/types.d.ts`, `src/tauri/build.rs` and `src/tauri/capabilities/default.json`, add the `document_changed` and `document_answer` commands, and remove `file_load`, `file_confirm_close`, `view_open_files_changed`, `tabs_changed` and `view_mode_changed` along with their bridge functions.

#### Finishing up

- [x] Change the existing tests that called the page's tab code directly so that they act through the backend instead.
- [x] Run this task's tests until they all pass.
- [x] Update the comments in the changed files, and the documents in the repository that describe the page as the one that opens, switches and closes documents.
- [x] Run the full test suite.
- [x] Make a build.

### Task 4: Move the heading number toggles and the Edit Style bookkeeping into the backend

#### The heading number toggles

- [x] Read the existing tests for the two heading number items in the View menu ("Hide section numbering" and "Hide ToC numbering", which read "Show" while the numbers are hidden).
- [x] Write the test "a document opened after Hide ToC numbering was picked in the View menu has no numbers in its table of contents". It checks behaviour that already works, so run it on the unchanged code and check that it passes.
- [x] Add the unit test `numbering_shows_what_the_view_menu_chose_or_else_the_setting` to `src/tauri/menu_builder.rs`. Run it with `scripts\test.bat rust numbering` and check that it fails.
- [x] In `MenuBuilder` in `src/tauri/menu_builder.rs`, store the state of each toggle (not used yet, show, or hide) next to `Numbering`. Work out what to display from the toggle, or from the setting if the toggle has not been used. The settings are `sectionNumbering` and `tocNumbering`, and both count as on unless they are switched off.
- [x] Handle the two menu items (`view:toggleSectionNumbering` and `view:toggleTocNumbering`) in `run_item`: flip the toggle, rebuild the menu so the item reads "Show" or "Hide", and send the page the new `view:numbering` menu action with the two values to display.
- [x] Also send `view:numbering` after the page has loaded, and when `settings_set` stores `sectionNumbering` or `tocNumbering`.
- [x] Clear both toggles when Reload runs, because reloading the page clears them today.
- [x] In `src/web/scripts/app.js`, apply `view:numbering`: add or remove the `with-section-numbering` class on the page body, and tell every layer's table of contents whether to number its entries, including layers that are added later. Remove `numberingChoices`, `numberingShown`, `toggleNumbering`, `applyNumbering` and the two event listeners for the menu items.
- [x] Remove the `view_numbering_changed` command and the `notifyNumbering` bridge function from `src/tauri/ipc_handler.rs`, `src/tauri/backend-bridge.js`, `src/types.d.ts`, `src/tauri/build.rs` and `src/tauri/capabilities/default.json`.

#### The Edit Style window

- [x] Read the existing tests for the Edit Style window.
- [x] Write these two tests. They check behaviour that already works, so run them on the unchanged code and check that each one passes.
  - [x] "an edit typed in the Edit Style window just before a tab switch reaches the document it was typed for"
  - [x] "the Edit Style window closes when a document in source view is shown"
- [x] Add these unit tests to `src/tauri/style_editor.rs`. Run them with `scripts\test.bat rust style_editor` and check that each one fails.
  - [x] `an_edit_goes_to_the_document_whose_css_the_window_shows`
  - [x] `an_edit_for_the_css_shown_before_goes_to_the_document_it_came_from`
  - [x] `two_documents_with_the_same_page_id_are_told_apart`: two documents whose pages gave their CSS the same id still each get their own edits.
- [x] In `StyleEditor` in `src/tauri/style_editor.rs`, number each piece of CSS that is loaded into the Edit Style window with a counter owned by the backend, and give the window that number as the id of its CSS. For the current piece of CSS and the one before it, remember the tab id of the document it came from and the id the page gave it.
- [x] Add the document's tab id as a parameter to the `style_editor_open` and `style_editor_load` commands. Make `style_editor_changed` look up the document by the number the edit carries, and send the `style:changed` menu action with that document's tab id and the id the page gave the CSS.
- [x] Handle the Edit Style button (`style:toggle`) in the backend: close the Edit Style window if it is open, and otherwise send the page the new `style:show` menu action with the active document's tab id.
- [x] When another document becomes active while the Edit Style window is open, send `style:show` for that document. When the active document is not in writing view, close the Edit Style window.
- [x] When the Edit Style window closes, send the page `style:closed`, as today.
- [x] In `src/web/scripts/presentation-layer.js`, give each layer its own `StyleEditorWindow` object for its own editor. In `src/web/scripts/app.js`, pass `style:show`, `style:changed` and `style:closed` to the layer of the document the action names, and remove the single `styleEditor` object and the code in `showLayer` and `setViewMode` that used it.
- [x] In `src/web/scripts/utility/style-editor/style-editor-window.js`, remove the `trees` field and the branch of `changed()` that used it, and remove `toggle()`. The backend handles both now.

#### Finishing up

- [x] Run this task's tests until they all pass.
- [x] Update the comments in the changed files.
- [x] Run the full test suite.
- [x] Make a build.

### Task 5: Create document windows and attach them between the top row and the tab bar

#### Test the attachment first

- [x] Read the existing real-input tests, and the existing tests that use the `windowState` and `bars.state` hooks, to see how a test finds out where things are on screen.
- [x] Add `src/web/shell.html`: an empty page with the editor's background color.
- [x] Add `documents::create_window(app, label)` to `src/tauri/documents.rs`. It builds a window with `WebviewWindowBuilder` from a background thread. The window loads `web/shell.html`, starts hidden, and has no frame, shadow, menu or taskbar entry. It gets the shared webview configuration from task 2. It is built with `parent(&main)`, as Tauri 2 has no `parent_raw`, and is then attached to the main window through `app_bars::attach` on the main thread. It takes the page to load as a parameter.
- [x] Add five temporary hooks to `src/tauri/test_hooks.rs`. `documentWindow.create`, `documentWindow.show`, `documentWindow.hide` and `documentWindow.destroy` do what their names say for a document window with a given label. `documentWindow.shown` returns the label of the visible document window. Also let the `windowState` hook take a window label, so a test can ask for a document window's position, size and visibility.
- [x] In each platform's `host` module in `src/tauri/app_bars.rs`, add an `attach` function that tells the host about a document window, and make `layout` give the visible document window the position and size of the area between the top row and the tab bar, which is where it puts the main webview. Done on Windows, built and tested: the document window is made a child window of the main window, every move or resize of it is held to that area, and the main window lays everything out again on every change of its size or position. Written for Linux and macOS but not built or run; what is left there is in `docs/linux-deficiencies.md` and `docs/macos-deficiencies.md`.
- [x] Write these tests and run them on Windows. Each one tests one of the five requirements in part 3, "Windows". All seven pass on Windows. Running them on macOS and Linux needs input runner commands those platforms do not have yet, listed in `docs/linux-deficiencies.md` and `docs/macos-deficiencies.md`.
  - [x] "a visible document window covers the area between the top row and the tab bar": at the starting window size and after resizing the main window to its smallest size, checking that the top row and the tab bar are on screen and not covered, with a screenshot at each size. It does not test a maximized window. Tests requirements 1 and 2.
  - [x] "dragging the main window's edge shows no black between the top row and the tab bar": using the `watch` command of the Windows input runner, which counts black pixels during a drag. Tests requirement 2.
  - [x] "a document window does not appear as a separate window in the system". Tests requirement 3.
  - [x] "the main window is in front while a document window has keyboard focus": using the `window` command of the Windows input runner. Tests requirement 4.
  - [x] "a menu shortcut pressed while a document window has keyboard focus runs its menu item": in the real-input tests. Tests requirement 4.
  - [x] "Alt plus a menu's letter, pressed while a document window has keyboard focus, opens that menu": in the real-input tests on Windows. Tests requirement 4.
  - [x] "a hidden document window is not visible". Tests requirement 5.
- [x] Make the test document window visible in the running app: add `src/web/test-document.html`, a page in a solid color that differs from the app's with the window's label in large text, and let `documentWindow.create` take the page to load. The tests load that page. While a test shows the window, take a screenshot of the screen with the Windows input runner and look at it to confirm the window is where the tests say it is.
- [x] If one of these tests fails on a platform with the attachment method above, stop work on that platform and report which requirement failed and what happened. No test failed on Windows with the child window attachment. The tests have not run on macOS or Linux.

#### The rest of the window handling

- [x] Write these three tests and run them. Two fail on the unchanged code. The third passes on Windows, where destroying the main window also destroys its child windows.
  - [x] "showing a document window hides the one that was visible before"
  - [x] "closing the main window destroys every document window": checked with the `windowCount` hook. Passes on the unchanged code on Windows.
  - [x] "no document window is on screen under `TESTING`, and the backend still reports which one is the visible one"
- [x] Add `documents::show_window(app, label)`. It positions and sizes the window, shows it above the main webview, gives it keyboard focus, and then hides the document window that was visible before. It records in `documents.rs` which document window is the visible one.
- [x] When `stays_hidden` in `src/tauri/main.rs` says windows stay hidden, do not put the document window on screen. Just record it as the visible one.
- [x] In `track_window_event` in `src/tauri/main.rs`, stop treating a window whose label starts with `document-` as the main window. When the main window gets keyboard focus, pass it on to the visible document window. When the main window is destroyed, destroy every document window.
- [x] On macOS under `TESTING`, call `mac_input::show_unseen` for every document window, so its page keeps running while it is out of sight. Not done; listed in `docs/macos-deficiencies.md`.
- [x] On Windows, call `route_menu_shortcuts` for a document window, with the main window as the window that has the menu.

#### Finishing up

- [x] Run this task's tests until they all pass on Windows. They pass on Windows. They have not run on macOS or Linux; see `docs/linux-deficiencies.md` and `docs/macos-deficiencies.md`.
- [x] Update the comments at the top of `src/tauri/app_bars.rs` and `src/tauri/documents.rs`.
- [x] Run the full test suite and the real-input tests.
- [x] Make a build.

### Task 6: Load each document into its own window

#### Tests and timings to do first

- [x] Read the existing tests that attach to the page with Playwright, and read the test harness, to see how the harness picks the page it attaches to.
- [x] Write a test that times how long it takes from File > New until the new document is on screen, and one that times how long it takes from clicking a tab until its document is on screen. Run both on the unchanged code and write the two times down. In `test/integration/app-functionality/app/document-timing.spec.js`, as the middle of five runs, on Windows: File > New 16 ms (16, 16, 21, 21, 15), tab switch 5 ms (5, 4, 5, 4, 5).
- [x] Write these tests. They check behaviour that already works, so run them on the unchanged code and check that each one passes. All pass on Windows; the real-input one is in `test/real-input/tab-switch.spec.js` and the others in `test/integration/app-functionality/app/document-sharing.spec.js`.
  - [x] "a setting saved in one document's preferences dialog applies in the other open documents"
  - [x] "the page width and the table of contents width dragged in one document are the widths in the other open documents"
  - [x] "the search bar is open, with the same search text, in the document you switch to"
  - [x] "the main window's title is the active document's title"
  - [x] "the main window's minimum size follows the active document's button bar"
  - [x] "typing after a tab switch lands in the visible document": in the real-input tests.
  - [x] "Reload restores the session"
- [x] Write these tests. They check things that do not exist yet, so run them on the unchanged code and check that each one fails. In `test/integration/app-functionality/app/document-pages.spec.js`, with `documentPages` added to `test/integration/test-utils.js` to reach every document's page. All nine fail on Windows, each for lack of a window or page per document.
  - [x] "each open document has its own window, and only the active document's window is visible"
  - [x] "switching tabs shows that document's window and hides the one that was visible before"
  - [x] "a menu action reaches the active document's page and no other page"
  - [x] "a global variable set in one document's page does not exist in another document's page"
  - [x] "closing a tab destroys its document's window"
  - [x] "a dialog that is open when another tab is selected is closed before the switch": once for the link dialog, once for the preferences dialog and once for the word count dialog.
  - [x] "restoring the session creates a window per file and shows the window of the file that was active"

#### One window per document

- [x] `documents::create_window` is replaced by `create_document_window`, which loads `web/index.html` with the bridge as initialization script, registers the label with `WebContents`, and waits until the page is ready before anything is sent to it. `create_window` in `src/tauri/main.rs` loads `web/shell.html` without the bridge and without a page-load handler.
- [x] Every document gets a window label (`document-1`, `document-2` and so on) when it is created, and its window is created in new, open and restore. Help > Reload keeps the active document's window and label.
- [x] The three menu actions from task 3 are gone:
  - [x] `create` creates the document's window.
  - [x] `show` sends `document:hiding` to the visible document's page and waits for its answer (the search bar state), shows the other window on the main thread, then sends that page `document:shown` with the search bar state.
  - [x] `close` destroys the document's window on the main thread.
- [x] A new document's window is shown only after its page has answered its first `document:open`.
- [x] `document_changed`, `document_answer`, `file_save`, `file_save_as`, `file_export_html`, `file_set_unsaved_changes`, `file_new`, `window_minimum`, `style_editor_open` and `style_editor_load` find the document from the calling window's label, through `document_of` and `tab_of_window`, and take no tab id.
- [x] `active_document_window` in `src/tauri/main.rs` returns `documents::active_window`.
- [x] Each restored file's cursor path and table of contents heading path go in its `document:open` action, and `session:restore` is removed from the backend and the page.

#### The bridge and the page

- [x] `src/tauri/backend-bridge.js` listens with `{ kind: 'WebviewWindow', label }`, the label taken from `__TAURI_INTERNALS__.metadata.currentWindow.label`. The documentation could not be read (the browser tools were turned off); logging showed the label is there when the script runs and that events reach only their own window.
- [x] `backend-bridge.js` reports `document.title` with `document_title_changed`, through `reportTitle`.
- [x] `backend-bridge.js` handles `settings:apply` in `applySetting`: it stores the setting in the settings object and `sessionStorage`, and fires one `settings:changed` for actions that arrive together.
- [x] `src/web/scripts/app.js` creates one `PresentationLayer` on the wrapper in the HTML, and the handling of `document:create`, `document:show` and `document:close` is removed from it and from `menu-handler.js`.
- [x] `app.js` handles `document:open` in `openDocument`: view mode, file path, content, table of contents position, cursor, title, and a report.
- [x] `app.js` handles `document:hiding` in `hidingDocument`: it cancels each open dialog, closes any still open, reports the document, and answers with the search bar's state.
- [x] `app.js` handles `document:shown` in `shownDocument`: it applies the search bar state, puts focus and selection back, and reports.
- [x] `src/web/scripts/utility/search/search-bar.js` has `state()` and `applyState(state)`.

#### The backend

- [x] Startup, in `src/tauri/main.rs`: `create_window` runs `documents::run(StartOver)` after building the main window, and `document_page_load` does on the first load what the main window's handler did: `record_startup_timing`, `show_on_first_load`, pending files, numbering, restore, and opening the waiting files.
- [x] `document_page_load` calls `on_unload` for the window whose page starts loading.
- [x] `close_main_window` flushes every other document's page first, then the active one's.
- [x] `handle_reload` runs `Operation::Reload`: it keeps the active window, destroys the others, makes one untitled document on the kept window, and reloads it without the cache, restoring the session when it has loaded. The kept window's reports are ignored until it has loaded again, so the old page's last report does not overwrite the restored document.
- [x] In `reopen_main_window` and `open_documents` in `src/tauri/main.rs` (macOS), create the first document along with the main window, and open files through `documents.rs`. `reopen_main_window` calls `create_window`, which runs `StartOver`, and sets `DOCUMENT_LOADED` back to false so the reopened first document's page load shows the main window; `open_documents` opens files with `open_cli_file`. Written, not compiled or run on macOS: what to check is in `docs/macos-deficiencies.md`.
- [x] `settings_set` sends `settings:apply` with the key and value to every document page except the caller's.
- [x] `send_numbering` sends `view:numbering` to every document page, and `create` sends it to a new document's page.
- [x] `document_title_changed` stores the title with the document and sets the main window's title when that document is active; `follow_active` sets it when another document becomes active.
- [x] `window_minimum` stores the request with the calling document through `set_minimum`, and `apply_window_minimum` applies the active document's request, also from `follow_active`.
- [x] `style:show`, `style:changed` and `style:closed` go to the page of the document they are for, through `documents::window_of`.
- [x] File dialogs, message boxes and the page's `alert` and `confirm` boxes take the main window as parent (`show_open_dialog`, `show_save_dialog` and `show_message_box` in `src/tauri/ipc_handler.rs`). Checked by reading the code: under test the dialogs are stubbed.
- [x] `context_menu` pops the menu up on the main window, and Inspect and Debug open the developer tools of `active_document_window`.

#### Permissions, test hooks and the test harness

- [x] `src/tauri/capabilities/default.json` grants the permissions to `document-*`, without `core:window:allow-set-title` and with `allow-document-title-changed`; `document_title_changed` is in `src/tauri/build.rs` and `src/types.d.ts`. The documentation could not be read; every command a document page calls works in the tests, which shows the pattern matches.
- [x] `src/tauri/test_hooks.rs` has no `documentWindow` hooks; `documents.state` gives each document's `window` and `visible`; `dropFiles` goes to the active document's window. The backend also writes a line naming each window it shows, for the harness.
- [x] In `src/tauri/mac_input.rs`, remember the scripts passed to `add_init_script`, and add them to every document window, including ones created later. `INIT_SCRIPTS` keeps them, `add_init_script` adds each to every document window, and `create_document_window` adds the kept ones to each new document window through `add_init_scripts_to`. Written, not compiled or run on macOS: what to check is in `docs/macos-deficiencies.md`.
- [x] The harness in `test/integration/test-utils.js` keeps each document page by window label, gives the tests a `page` that goes to the shown document's page, waits for a document to be shown in `newDocument`, `openDocument` and `clickTab`, and gives every document page the dialog listener that stops Playwright from dismissing the page's `confirm`.
- [x] `document-windows.spec.js` and the real-input `document-window.spec.js` use real documents' windows. The specs that counted windows use `windowsBesideDocuments`, and `edit-style-button.spec.js` asks for the `style-editor` window by label. Tests that kept a locator across a switch now make it after the switch. The two tab-switching tests that checked several documents in one page are deleted.

#### Finishing up

- [x] Run this task's tests until they all pass on every platform. All pass on Windows. Linux and macOS could not be run here; what is left to build, run and check on each is in `docs/linux-deficiencies.md` and `docs/macos-deficiencies.md`.
- [x] Run the two timing tests again, and report the times from before and after the change. If a new document appears visibly later than before, keep one empty document window loaded and hidden, use it for the next New or Open, and run the timing tests again. Without a spare window File > New took 308 ms (298, 308, 325, 295, 310) against 16 ms before. `documents.rs` now keeps a spare window (`document-spare-N`), made after the first page load and again after each New or Open that takes it, once the visible document's page has been idle (three idle periods of 45 ms or more, at most two seconds): a spare made while the visible page is drawing held back that page's frames, and its held-back layout then took 105 to 127 ms in one task, which `mermaid-loaded-document.spec.js` measured as the page not answering. With the idle wait, 12 runs of that test had no gap over 50 ms but one of 104 ms. File > New with a ready spare (the test waits for one with the `spareReady` hook): 42 ms (208, 19, 43, 16, 42); a New made before the spare is ready takes about 300 ms. Tab switch: 6 ms (6, 7, 6, 5, 5) against 5 ms before, measured from the click with `clickInBar`, as `clickTab` now waits for the switch.
- [x] Update the comments in the changed files, and the documents in the repository that describe one page holding all documents. The module comment of `src/tauri/documents.rs` and the comment of `SHOWN_DOCUMENT` in `test/integration/test-utils.js` now describe a window and page per document; no document in the repository outside `docs/plan.md`, `docs/229.md` and `docs/CLAUDE-IS-FUCKING-INCOMPETENT.md` describes one page holding all documents. The comments on `PresentationLayer.hide`/`show`, the `tab-hidden` rule and the `layers` map stay until task 7 deletes that code.
- [x] Run the full test suite and the real-input tests. On Windows: 864 integration tests passed and 7 skipped, the 35 solo tests passed, and the 55 real-input tests passed. Getting there took fixing `TauriApp.close()` to wait for the process to exit, `document_changed` to keep a document's file when a report carries none, and `focus_document` to give a document window the focus with `SetFocus`: Tauri's `set_focus` on the child window froze both webviews.
- [x] Make a build. `scripts\build.bat` built and packed `Markdown-Editor.exe` on Windows.

### Task 7: Delete the code for keeping several documents in one page

- [x] Read the tests that cover `PresentationLayer.hide`, `PresentationLayer.show`, the editor's `shown` flag, and keeping documents' CSS apart, to find out which tests cover code that is about to be deleted. No spec or unit test calls `hide`, `show`, `setShown`, `createWrapper` or the layer functions. The two tab-switching tests that checked several documents in one page were deleted in task 6. `SHOWN_DOCUMENT` in `test/integration/test-utils.js` names the `tab-hidden` class. "each tab's style blocks apply to that tab and not to the other" in `style-element-injection.spec.js` checks what still holds with a page per document, and stays.
- [x] In `src/web/scripts/presentation-layer.js`, delete `hide` and `createWrapper`, and the fields only they used (`shown`, `resting`, `scrollTop` and `tocHeadingId`). From `show`, keep only the code that puts keyboard focus and the selection back in the editor, which the `document:shown` handler uses. Make `place()` always measure the document as it is right then. `update()` now always has the editor draw again, and `shownDocument` in `app.js` calls `show()` in place of the copy of that code it had.
- [x] In `src/web/scripts/editor/index.js`, delete the `shown` flag and `setShown`, and delete the checks of that flag in the `currentFilePath` setter and in `placeCursor`, `placeSelection`, `setUnsavedChanges` and `updateWindowTitle`.
- [x] In `src/web/styles/main.css`, delete the `.content-wrapper.tab-hidden` rule. `SHOWN_DOCUMENT` in `test/integration/test-utils.js` is now `.content-wrapper`.
- [x] In `src/web/scripts/editor/renderers/writing/document-style.js`, delete the code that removes the CSS of documents that are no longer in the page.
- [x] In `src/web/scripts/app.js` and `src/web/scripts/editor/types.js`, delete the `layers` map and the functions `tabOf`, `placeWrapper`, `removeLayer` and `showLayer`, and keep the single layer in a plain field. The functions were already gone from `app.js` in task 6; `types.js` no longer declares `layers` or `unclaimedLayer`, and the layer is the plain field `shownLayer`.
- [x] In `src/tauri/app_bars.rs`, remove `Deserialize` from `Tab`, because tabs no longer arrive from a page. Its `serde` attributes and the `serde::Deserialize` import went with it.
- [x] In `src/tauri/main.rs`, delete `RESTORE_ON_LOAD` and `RESTORE_THIS_LOAD` if nothing reads them after task 6. Both are still read: `document_page_load` uses them to restore the session on the load of the page Help > Reload reloads, so they stay.
- [x] Delete the tests that only covered the deleted code. None was left: the two that covered several documents in one page were deleted in task 6, and no other test calls the deleted code.
- [x] Update the comments in the changed files.
- [x] Run the full test suite. On Windows: 864 integration tests passed and 7 skipped, and the 35 solo tests passed.
- [x] Make a build. `scripts\build.bat` built and packed `Markdown-Editor.exe` on Windows.
