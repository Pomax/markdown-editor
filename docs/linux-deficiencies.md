# Document windows on Linux: what is left to do

Tasks 5 and 6 in `docs/plan.md` were done and tested on Windows only. This is what is left before document windows work on Linux.

## Not built or run

- The Linux code in the GTK `host` module of `src/tauri/app_bars.rs` (`attach`, `place_documents`, the `DOCUMENTS` and `FOLLOWING` thread-locals, and the call to `place_documents` from `layout`) has never been compiled. Build it on Linux and fix what does not compile. The calls most likely to need changes are `connect_configure_event` (whether its handler returns `glib::Propagation` in this gtk version), `gdk::Window::origin`, `move_` and `resize`.
- None of it has been run. Nothing is known yet about whether a document window ends up over the area between the top row and the tab bar.

## How the window is placed

- A document window is a GTK toplevel of its own. It is made transient for the main window and kept out of the taskbar and the pager, and `place_documents` moves and sizes it to where the area between the bars is on screen. It is placed again when it is shown, when the main window gets a `configure-event` and whenever the bars are laid out.
- On Wayland a program cannot place its own windows, so `move_` does nothing there and the compositor decides where the document window goes. Document windows cannot meet requirement 1 on Wayland this way. The fallback the plan names (moving the document window's webview into the main window's box, where the main webview is) is what would work there.
- On X11 the window is moved after the main window has moved or been resized, so during a drag it lags behind the main window. Whether that shows a gap or black (requirement 2) has not been measured.
- Whether a transient window with the skip hints still shows as a window of its own in the window switcher (requirement 3) depends on the window manager and has not been checked.

## Focus and the menu

- `track_window_event` in `src/tauri/main.rs` gives the visible document window the keyboard focus when the main window gets it. On Linux that is a different toplevel, so the main window may show as inactive while the document window has the focus (requirement 4). Not checked.
- `route_menu_shortcuts` is Windows only. On Linux, nothing passes the menu's shortcuts or its access keys from a document window to the main window's menu, so they do not work while a document window has the focus (requirement 4).

## Under TESTING

- The Linux test app shows its windows on a virtual X display, because WebKitGTK stops rendering the page of a hidden window. `show_window` does not put a document window on screen when `stays_hidden` is true, so under TESTING a document window's page may stop rendering on Linux. This has to be decided and tested before Task 6 puts documents in these windows.

## Task 6: one window per document

- Every document now loads in a window of its own, so under TESTING on Linux every document's page, and the spare window's, is in a window that `show_window` never maps. WebKitGTK stops rendering the page of a hidden window, so these pages may not render or run their timers. The point above under TESTING has to be settled before any Task 6 test can pass on Linux.
- The GTK `place_documents` places only visible document windows. On Windows the hidden ones are placed too, so a page has its size before its window is shown; without that the page of a document that is shown later starts at the window's default size and is resized when it is shown. Check what size a document's page has on Linux when its tab is first shown.
- A tab switch must only hide one document window and show the other: nothing is laid out unless the main window's size changes. On Windows `attach` now puts only the shown window into the area of the last layout, and the main window lays out only when its client size changes. On Linux `show_window` still calls the GTK `attach`, which ends with `place_documents()`, and every document window's `map` signal also calls `place_documents()`, so every tab switch moves and resizes every visible document window. The main window's `configure-event` also runs `place_documents()` on a move as well as on a resize. To do on Linux:
  1. In the GTK `host` module of `src/tauri/app_bars.rs`, call `super::count_layout()` at the start of `place_documents` and of `layout`, so the `layoutCount` test hook counts Linux layouts too.
  2. In `attach`, place only the window being attached, and only if its place or size differs from the area between the bars. Drop the `connect_map` call, or have it place only the window that is mapped, the same way.
  3. In the `configure-event` handler, call `place_documents()` only when the main window's size has changed. A move of the main window only needs the document windows moved with it, not resized.
  4. The tests that measure this are "switching between documents with the real mouse lays nothing out, moves or resizes no document window and resizes no page" and "a new document's window is where the other documents' windows are, at their size, when its tab is first shown", in `test/real-input/tab-switch.spec.js`. They skip on Linux, as the input runner is Windows-only; port them with the Linux real-input notes below, see them fail before steps 2 and 3, and pass after.
- The spare document window (`document-spare-N` in `src/tauri/documents.rs`) is made once the visible document's page has been idle, which the page reports with `requestIdleCallback`, at most two seconds after it is asked for. Check that WebKitGTK has `requestIdleCallback`; without it the wait fails at once and the spare is made straight away, which on Windows made the visible page stop for about 120 ms while it was drawing.
- The test harness reaches only one page on Linux (`documentPages` returns the page it is attached to through the WebKitGTK inspector), so `test/integration/app-functionality/app/document-pages.spec.js` and the tests in `document-sharing.spec.js` that look into another document's page cannot pass on Linux as they are: the harness has to attach to each document window's page.

## Real-input tests and the focus of a document window

- On Windows, Tauri's `set_focus` on a document window, a child window of the main window, froze both webviews' DevTools connections: right after the real-input runner brought the app to the front, the main window's page and the document's page stopped answering `page.evaluate`, so every real-input test that clicked or typed into a document timed out. Windows now gives a document window the focus with `SetFocus` through `app_bars::focus_document`, called from `show_window` in `src/tauri/documents.rs` and from the main window's focus handler in `track_window_event` in `src/tauri/main.rs`.
- On Linux `focus_document` still calls `set_focus`, as a document window there is a toplevel of its own. When the X11 runner (`src/tauri/bin/x11-runner.rs`) is made to drive document windows, check that after `focus` a real click lands in the document window's page and that real typing reaches its editor, and that the inspector still answers for both the main window's page and the document's page. `test/real-input/image.spec.js` and `test/real-input/shortcuts.spec.js` are the specs that showed the problem on Windows.
- The runner has to click at the document window's place: on Windows a document window is a child of the main window, so the runner's point in the main window's client area lands in it, and its check that no other window covers the point accepts it because the document window's root is the main window. A GTK document window is a separate toplevel, so the X11 runner's check of the window under a point has to accept the app's document windows as well as the main window.

## Tests

- `test/real-input/document-window.spec.js` is skipped on every platform but Windows, because it uses the Windows input runner (`src/tauri/bin/win-runner.rs`). The Linux runner (`src/tauri/bin/x11-runner.rs`) needs the commands the spec uses: `windows` (the process's windows, with taskbar entry and frame), `at` (the windows under a point), `screenshot`, `watch` (black pixels during a drag), `menu` and `focus`. Then the spec has to run on Linux.
- `test/integration/app-functionality/app/document-windows.spec.js` has not been run on Linux.

## Plan boxes still open for Linux

- The `attach` box in Task 5.
- "Write these tests and run them on Windows, macOS and Linux" and its seven tests, in Task 5.
- "Run this task's tests until they all pass on every platform", in Tasks 5 and 6.
