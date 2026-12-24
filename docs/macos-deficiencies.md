# Document windows on macOS: what is left to do

Tasks 5 and 6 in `docs/plan.md` were done and tested on Windows only. This is what is left before document windows work on macOS.

## Not built or run

- The macOS code in the AppKit `host` module of `src/tauri/app_bars.rs` (`attach`, the placing of document windows at the end of `layout`, the `DOCUMENTS` thread-local and the `ABOVE` constant) has never been compiled. Build it on macOS and fix what does not compile.
- None of it has been run. Nothing is known yet about whether a document window ends up over the area between the top row and the tab bar.

## How the window is placed

- Once a document window is visible, `attach` makes it a child window of the main window with `addChildWindow:ordered:`, so AppKit moves it along with the main window. `layout` sets the frame of each visible document window to the screen rectangle of the area between the bars. `layout` runs when the main window's content view is resized, through the bars' `resizeWithOldSuperviewSize:`.
- A child window is put on screen when it is added, so `attach` adds a document window only once it is visible. `show_window` in `src/tauri/documents.rs` calls `attach` again right after showing it. Whether a child window that is hidden with `orderOut:` stays hidden when the main window is brought to the front has not been checked (requirement 5).
- A tab switch must only hide one document window and show the other: nothing is laid out unless the main window's size changes. On Windows `attach` now puts only the shown window into the area of the last layout, and the main window lays out only when its client size changes. On macOS `attach` still ends with `layout()`, so every tab switch lays out the bars and sets the frame of every visible document window again. To do on macOS:
  1. In the AppKit `host` module of `src/tauri/app_bars.rs`, call `super::count_layout()` at the start of `layout`, so the `layoutCount` test hook counts macOS layouts too.
  2. In `attach`, replace the closing `layout()` with setting the frame of the one window being attached to the screen rectangle of the area between the bars, and call `layout()` only when no layout has been made yet.
  3. Check that `redraw` (which calls `layout`) does not run on a tab switch, and that `layout` runs only from `resizeWithOldSuperviewSize:` when the content view's size changes, not for a move of the main window.
  4. The tests that measure this are "switching between documents with the real mouse lays nothing out, moves or resizes no document window and resizes no page" and "a new document's window is where the other documents' windows are, at their size, when its tab is first shown", in `test/real-input/tab-switch.spec.js`. They skip on macOS, as the input runner is Windows-only; port them with the macOS real-input notes below, see them fail with the closing `layout()` in `attach`, and pass with step 2.
- Whether a borderless child window still appears as a window of its own in Mission Control or the window list (requirement 3) has not been checked.
- Full screen and Split View put windows in a space of their own. Whether a child window follows the main window into full screen has not been checked.
- Whether the child window lags behind the main window during a live resize, showing a gap (requirement 2), has not been measured.

## Windows that are gone

- `DOCUMENTS` keeps a retained reference to every attached document window and never drops it, also after Tauri has closed the window. Remove a window from `DOCUMENTS` when it closes.

## Focus and the menu

- `track_window_event` in `src/tauri/main.rs` gives the visible document window the keyboard focus when the main window gets it. On macOS that makes the child window the key window, and whether the main window then shows as inactive has not been checked (requirement 4).
- The macOS menu bar belongs to the app rather than to a window, so its shortcuts are expected to work from a document window, but this has not been tested (requirement 4).

## Under TESTING

- `create_document_window` in `src/tauri/documents.rs` calls `mac_input::show_unseen` for every document window under TESTING, the spare window included, so its page keeps running while it is out of sight. `show_unseen` now takes a label made at run time, and puts a document window on screen without giving it the focus, as only the visible document's window is to have the focus. Neither change has been compiled. Under TESTING `show_window` does not put a document window on screen (`stays_hidden`), so nothing gives the visible document's window the focus when a tab is switched: check what a tab switch does to the focus on macOS under TESTING, and give the shown window the focus there if the tests need it.
- `mac_input::add_init_script` (the `initScript` input command) now keeps each script and adds it to every document window, and `create_document_window` adds the kept scripts to each document window made later, the spare included (`add_init_scripts_to`). Not compiled. A `WKUserScript` runs on the page loads after it is added, and a document window's page starts loading while the window is made, so a script may miss the first load of a window made after it was asked for. Check that the real-input specs that use `initScript` see their script in every document's page, and reload or evaluate the script in the window's page where they do not.

## Task 6: one window per document

- `reopen_main_window` in `src/tauri/main.rs` makes the main window again, and `create_window` runs `StartOver`, which makes the first document and its window. `open_documents` opens files with `open_cli_file`, through `documents.rs`. `reopen_main_window` now also sets `DOCUMENT_LOADED` back to false, as without that the reopened first document's page load did not run the first-load work and the main window was never shown. Not compiled or run: reopen the app from the Dock after closing its window, with and without a file from Finder, and check that the window shows with the file in a tab.
- The spare document window (`document-spare-N` in `documents.rs`) is made once the visible document's page has been idle, which the page reports with `requestIdleCallback`, at most two seconds after it is asked for. Check that WKWebView has `requestIdleCallback`; without it the wait fails at once and the spare is made straight away, which on Windows made the visible page stop for about 120 ms while it was drawing.
- `prepare_spare` counts a spare whose window has gone as no spare, so after the main window has closed and been opened again a new spare is made. Not run.
- The test harness reaches only one page on macOS (`documentPages` returns the page it is attached to), so `test/integration/app-functionality/app/document-pages.spec.js` and the tests in `document-sharing.spec.js` that look into another document's page cannot pass on macOS as they are: the harness has to attach to each document window's page.

## Real-input tests and the focus of a document window

- On Windows, Tauri's `set_focus` on a document window, a child window of the main window, froze both webviews' DevTools connections: right after the real-input runner brought the app to the front, the main window's page and the document's page stopped answering `page.evaluate`, so every real-input test that clicked or typed into a document timed out. Windows now gives a document window the focus with `SetFocus` through `app_bars::focus_document`, called from `show_window` in `src/tauri/documents.rs` and from the main window's focus handler in `track_window_event` in `src/tauri/main.rs`.
- On macOS `focus_document` still calls `set_focus`, which makes the document window the key window. When the macOS input code (`src/tauri/mac_input.rs`) is made to drive document windows, check that after the app is brought to the front a real click lands in the document window's page and that real typing reaches its editor, and that both the main window's page and the document's page still answer the harness. `test/real-input/image.spec.js` and `test/real-input/shortcuts.spec.js` are the specs that showed the problem on Windows.
- A document window on macOS is a child window (`addChildWindow:ordered:`), a window of its own: the input code has to send a click at the point where the document window is, and treat the document window, not only the main window, as the app's window under that point.

## Tests

- `test/real-input/document-window.spec.js` is skipped on every platform but Windows, because it uses the Windows input runner (`src/tauri/bin/win-runner.rs`). The macOS input code (`src/tauri/mac_input.rs`) needs what the spec uses: the process's windows with whether each is a window of its own, the windows under a point, a screenshot, black pixels during a drag, the menu's state and bringing the app to the front. Then the spec has to run on macOS.
- `test/integration/app-functionality/app/document-windows.spec.js` has not been run on macOS.

## Plan boxes still open for macOS

- The `attach` box in Task 5.
- "Write these tests and run them on Windows, macOS and Linux" and its seven tests, in Task 5.
- "Run this task's tests until they all pass on every platform", in Tasks 5 and 6.
- In Task 6: "In `reopen_main_window` and `open_documents` in `src/tauri/main.rs` (macOS), create the first document along with the main window, and open files through `documents.rs`", and "In `src/tauri/mac_input.rs`, remember the scripts passed to `add_init_script`, and add them to every document window, including ones created later". The code for both is written, not compiled.
