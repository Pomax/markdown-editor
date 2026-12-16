# Plan: each document in its own process

## Brief

Each document should be isolated from each other document as its own thread/subprocess: it should have its own ToC document, and button bar content. The menus (file, edit, etc), the main bar (file operation icons and style/view buttons), as well as the open tabs bar should all be owned by the main application and should not be visible to the document content.

## Main application changes

- Turn on Tauri's `unstable` feature in `Cargo.toml`, which `Window::add_child` needs for more than one webview in a window.
- Split `src/web/index.html` into an app page holding the main bar (`#toolbar-container`) and the tab bar (`#tab-bar`), and a document page holding the ToC (`#toc-sidebar`) and the document area with the editor and the button bar.
- Create the main window (`create_window` in `src/tauri/main.rs`) as a window with the app page in one webview, and add one child webview with the document page per open document, placed between the main bar and the tab bar. Only the active document's webview is shown.
- Keep the document webviews' labels, their tab order and the active one in backend state.
- Split `Toolbar` (`src/web/scripts/utility/toolbar/toolbar.js`): the file buttons, view toggle and Edit Style button stay in the app page and send their actions to the backend; the formatting button bar moves to the document page.
- Tab bar (`src/web/scripts/utility/tab-bar/tab-bar.js`) in the app page: select, close and reorder are sent to the backend, which shows, closes or reorders document webviews. Tab labels and modified state come from the documents through the backend.
- File New, Load, Open Recent, Close and View menu file switching (`file:new`, `file:loaded`, `file:close`, `view:switchFile`) are handled by the backend creating, closing or showing document webviews. Files opened from a page (the main bar's Open File button in `toolbar.js`, and the links `event-handler.js` opens through `file_load_path` and `file_load_relative`) open through the backend the same way, instead of the page dispatching `file:loaded` itself.
- Every other menu action, main bar action and Edit Style window message (`style:changed`, `style:closed`) is sent to the active document's webview only, not to every webview (`ipc_handler::emit_menu_action`, `menu_builder.rs`, `style_editor.rs`).
- `src/tauri/backend-bridge.js`: listen for `menu:action` and `tauri://drag-drop` on the webview's own label instead of `Any`, so a dropped file reaches only the webview it is dropped on.
- The backend sends events with `emit_to` the target webview's label instead of `emit`, which reaches every webview: `emit_queued` and `bridge_ready` in `ipc_handler.rs`, and the `tauri://drag-drop` test hook in `test_hooks.rs`.
- Add each new command (tab select, close and reorder, the documents' state reports) to the command list in `src/tauri/build.rs` and to the capability, and the bridge's new calls to `src/types.d.ts`.
- Capabilities (`src/tauri/capabilities/default.json`): cover the app webview and the document webviews by label.
- Replace each `get_webview_window("main")` lookup (`main.rs`, `ipc_handler.rs`, `menu_builder.rs`, `web_contents.rs`, `style_editor.rs`, `mermaid_renderer.rs`, `webview_settings.rs`, `mac_input.rs`, `test_hooks.rs`) with the webview the call is for: the calling webview, the active document's webview, or the app webview.
- Reload (Help > Reload, `app:reload`, `handle_reload` in `menu_builder.rs`, `app_reload` in `ipc_handler.rs`, `reload_ignoring_cache` in `webview_settings.rs`): reloads the active document's webview only and loads that document's file into it again, with its cursor and ToC heading. The app webview and the other document webviews are not reloaded. The reload restore in `main.rs` (`restore_on_next_load`, `RESTORE_ON_LOAD`, `RESTORE_THIS_LOAD`, `on_page_load`) applies to that one document webview.
- Remove Help > Debug (`item("Debug", "F12", "app:debug")`, `app:debug` and `handle_debug` in `menu_builder.rs`). F12, now that item's accelerator, is handled without a menu item, in the app webview and in every document webview, and opens DevTools on the active document's webview.
- Build each document webview with the setup `create_window` gives the main webview now: the bridge initialization script, `KEEP_PAGE_DIALOGS`, `on_navigation`, `on_new_window`, `on_permission_request` and `on_page_load`; on Windows `apply_webview_settings`, `route_menu_shortcuts`, `route_script_dialogs` and `answer_context_menus`; on Linux and macOS `handle_page_requests` and `use_testing_locale`.
- Split `on_page_load`: the app webview's first load shows the window, records the startup timing and opens the pending files and the saved session. A document webview's load resets its own `WebContentsState` entry, closes the Edit Style window when that window shows this document, and on a reload loads its file again. Closing a document webview also closes the Edit Style window when it shows that document.
- Set each document webview's bounds to the area between the main bar and the tab bar, above the app webview, and set them again when the window resizes and when the main bar or tab bar changes size.
- Give the document webview that is shown the keyboard focus.
- `WebContentsState` (`web_contents.rs`): one ready flag and one queue of pending emits and evals per webview, keyed by label. `bridge_ready` and `on_unload` act on the calling webview's entry.
- `FileManagerState` (`file_manager.rs`): `current_file_path` and `has_unsaved_changes` per document webview, keyed by label. Commands use the calling or closing document's entry. The menu (`menu_builder.rs`: Copy File Path and its enabled state, Gather Images) uses the active document's entry.
- `context_menu` and `tab_context_menu` (`ipc_handler.rs`): add the calling webview's offset in the window to the point before showing the menu.
- Build each document webview with its own data directory (`data_directory`, and on macOS `data_store_identifier`), so each document runs in webview processes of its own, apart from the app webview and from every other document. Under TESTING on Windows, each data directory goes under `TESTING_WEBVIEW_DIR` and each document's browser gets its own DevTools port. A document's data directory is removed once its webview has closed, and any left over are removed at startup.
- A named test that two open documents run in different processes.

## Document page changes

- Document page script with one `Editor`, one `TableOfContents`, one button bar, one `SearchBar`, one `KeyboardHandler`, one `MenuHandler` and the page resize handles (`initPageResizeHandles`) for its one document, and the platform setup at the top of `App.initialize` (`data-audio-play-button`, and the WebKitGTK `@scope` module, which only `editor.css` and `syntax-highlight.css` need). The tab swapping in `src/web/scripts/app.js` (`tabContainers`, `documentStates`, `saveCurrentState`, `restoreState`, `createNewTab`, `switchToTab`, `closeTab`) is removed from it.
- Each document reports its file path, modified state and title to the backend.
- `keepContextMenuToDocument` in both pages: the document page prevents the webview's menu for every right-click outside `.editor`, and the app page for every right-click, so the bridge shows no document context menu in the app page. The tab bar's own menu stays.
- The app page applies the color settings (`applyColors`); the document page applies all of `applyPageSettings`.

## Existing behaviour to preserve

- Open files list for the View menu and session save (`notifyOpenFiles`, `view_open_files_changed`): built by the backend in tab order from each document's file path, cursor and ToC heading.
- Session restore (`restore_open_files`): one document webview per saved file, with its cursor and ToC heading.
- Close flow (`close_main_window`): the unsaved-changes check and save run for each document webview.
- Window title: set by the backend from the active document's reported title. The bridge's title mirroring (`mirrorTitle` in `backend-bridge.js`) no longer sets the window title from any webview.
- Window minimum (`trackWindowMinimum`, `window_minimum`): the app page reports the main bar's width, the active document page its button bar's needs, and the backend combines them.
- A settings change reaches the app webview and every document webview, and each bridge updates its settings object and the copy it keeps in `sessionStorage` for the next load.
- When the active document changes: the View menu shows that document's view mode and numbering (`MenuBuilder.numbering`, and `numberingChoices` kept per document), the main bar's view toggle label and Edit Style enabled state follow its view mode, and the Edit Style window loads its CSS.
- Opening a file loads it into the active document webview when that document is untitled, unmodified and empty (`isActiveTabPristine`), and switches to the file's tab when it is already open.
- Closing the last tab opens a fresh untitled document webview.
- At startup with no saved files restored and no file named, one untitled document webview is opened.
- Closing a modified tab switches to it and asks Save, Discard or Cancel (`closeTab`, `file_confirm_close`).

## Tasks

### 1. Move the page into a child webview

- [ ] The main window becomes a window with one child webview that loads the current page unchanged.
- [ ] `unstable` feature in `Cargo.toml`.
- [ ] `get_webview_window("main")` lookups replaced with lookups of the webview the call is for.
- [ ] `WebContentsState` kept per webview label.
- [ ] The backend sends events with `emit_to`; the bridge listens for `menu:action` and `tauri://drag-drop` on its own label.
- [ ] Capabilities by webview label.

Done when: the app works as it does now, with its page in a child webview.

### 2. Split the app page from the document page

- [ ] `index.html` split into the app page (main bar, tab bar) in one webview and the document page (ToC, document area, button bar) in a second webview, which still holds every open document with its own tab swapping.
- [ ] `Toolbar` split: file buttons, view toggle and Edit Style button in the app page, button bar in the document page.
- [ ] Document page script: `Editor`, `TableOfContents`, button bar, `SearchBar`, `KeyboardHandler`, `MenuHandler`, page resize handles and the platform setup.
- [ ] Tab bar in the app page, fed through the backend by the document webview's reports of its tabs; select, close and reorder go to the document webview through the backend.
- [ ] Menu actions, main bar actions, Edit Style window messages, the close flow and every other backend call into the page go to the document webview.
- [ ] Document webview setup and `on_page_load` split.
- [ ] Document webview bounds above the app webview.
- [ ] Keyboard focus to the document webview.
- [ ] Context menu offset.
- [ ] `keepContextMenuToDocument` in both pages.
- [ ] Color settings in the app page.
- [ ] Settings changes reaching both webviews.
- [ ] Window title from the document's reported title.
- [ ] Window minimum from both pages.
- [ ] Reload reloads the document webview only.
- [ ] New commands in `build.rs`, the capability and `types.d.ts`.

Done when: menus, main bar and tab bar live in the app webview, all document content lives in the document webview, and the app works as it does now.

### 3. Keep document state in the backend

Still one document webview.

- [ ] `FileManagerState` kept per document, keyed by the document's tab id. Commands use the calling document's entry, the menu the active document's.
- [ ] Open files list for the View menu and session save built by the backend from each document's reports.
- [ ] View mode and numbering kept per document.
- [ ] On a tab switch the View menu, the main bar's view toggle and Edit Style button, and the Edit Style window follow the active document.

Done when: Save, Save As, Export HTML, Copy File Path, Gather Images, the View menu, session save, the view toggle and the Edit Style window all follow the active tab.

### 4. Give each document its own webview

- [ ] The backend keeps the document webviews' labels, tab order and active one, and creates, shows, closes and reorders document webviews for the tab bar, the menus and the main bar.
- [ ] The document page holds one document; the tab swapping is removed from it.
- [ ] Files opened from a page open through the backend.
- [ ] The per-document state from task 3 keyed by webview label.
- [ ] Session restore.
- [ ] Close flow.
- [ ] Opening rules: untouched empty tab, already open file.
- [ ] Last tab closed.
- [ ] Startup with nothing restored.
- [ ] Closing a modified tab.
- [ ] Reload reloads the active document's webview only, with its file, cursor and ToC heading.
- [ ] The Edit Style window closes when its document reloads or closes.

Done when: every open document is its own webview with its own ToC and button bar, and tabs, menus, session restore, reload and closing work as they do now.

### 5. Give each document its own processes

- [ ] Each document webview built with its own data directory.
- [ ] Data directories and DevTools ports under TESTING.
- [ ] Data directory removal.
- [ ] The named test that two open documents run in different processes.

Done when: that test passes.

### 6. Remove Help > Debug

- [ ] Remove Help > Debug
- [ ] F12 opens DevTools on the active document's webview, from the app webview and from every document webview.

Done when: Help has no Debug item, and F12 opens DevTools on the active document.
