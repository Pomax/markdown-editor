# Settings before the UI draws

One settings object, loaded by the backend right after the instance check, handed to the page in the bridge script, and shared by reference through every constructor. A settings change updates that object and calls `update()`, and every component reads the current values from it.

- [x] Rust test: the bridge script the window gets carries the loaded settings. See it fail.
- [x] Rust: `bridge_script(media_origin, settings)` writes the loaded settings into the bridge script, and `create_window` uses it with the settings `start` loaded.
- [x] Bridge unit tests: `pageToBackendBridge.settings` holds the loaded settings, `setSetting` updates it, and a reload of the page keeps the update. See them fail.
- [x] Bridge: `settings` is the shared object, from the loaded settings, or from sessionStorage on a reload of the page; `setSetting` updates it and sessionStorage.
- [x] Browser spec: the first draw of the page uses the settings: toolbar position, view mode, ToC visibility. See it fail.
- [x] `app.js`: reads `pageToBackendBridge.settings` before anything else, applies page width, margins, colors and highlight before anything draws, passes the settings object to `Editor`, `Toolbar` and `TableOfContents`, and `update()` re-applies everything. `loadSettings` and the per-setting events are removed.
- [x] `Editor`: takes the settings; first render in the saved view; `update()` reads `detailsClosed`, `ensureLocalPaths` and `redoWithShiftZ`.
- [x] `Toolbar`: takes the settings; `initialize` draws it at the saved position, docked and visibility; `update()` re-applies them.
- [x] `TableOfContents`: takes the settings; `initialize` applies visibility, side and width; `update()` re-applies them.
- [x] Preferences: on save, sets each value, then dispatches `settings:changed`, which calls `update()`.
- [x] Full suite passes with `scripts\test.bat`.
- [x] Build with `scripts\build.bat`.
