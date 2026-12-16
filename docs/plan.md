# Plan: script support (issue #98)

The requirements come from the issue's comment of 2026-03-15, which replaces the first post, and from answers given in chat.

## Requirements

- Each `<script>` element written in the markdown is one script. Its setting is stored against the element as written, so a changed element is a new script without a setting.
- Each script has one of four settings. "Never allow for this document" and "always allow for this document" are stored in the settings database. "Don't allow this time" and "allow this time" last until the app closes and are never stored.
- An "Allow Scripts" button next to "Edit Style" opens a dialog that lists every script in the document with its setting, where the setting can be changed.
- The dialog has a "Revoke all permissions" button. It saves the document if it has unsaved changes, then reloads the document with the permissions of all its scripts revoked, so none of them runs.
- A global "Allow scripts" setting, off by default. While it is off no script runs, and the button and the dialog are not rendered.
- While the global setting is on, every script runs without asking, unless its setting is "never allow for this document" or "don't allow this time".
- Allowed scripts run in the editor page, so custom elements they define work in the writing view.
- A document script has no access to the bridge: not `window.pageToBackendBridge`, not `window.__TAURI_INTERNALS__`, and no other route to a backend command.

## Decisions the issue does not state

- A document is identified by its file path. A document without a path offers only the two "this time" settings.
- A script runs once per page load, in document order. Re-renders and tab switches do not run it again. Picking an allowing setting in the dialog runs the script at once.
- Local scripts load through the media protocol, which then serves `.js` files inside the folder of an open document, with a JavaScript `Content-Type` and the CORS header module scripts need. It serves no other new file types.

## Caveat

A script that has run stays in effect until the page reloads. Changing its setting, switching tabs or turning the global setting off does not undo it, and a defined custom element cannot be undefined.

## Steps

### 1. Measure what a script in the editor page can reach

- [ ] Add named tests to `test/integration/app-functionality/app/security.spec.js`. Each adds a `<script>` element to the editor page, the way step 6 runs a document script, and asserts that the script cannot reach a backend command through:
  - `window.pageToBackendBridge`
  - `window.__TAURI_INTERNALS__`
  - a direct request to the IPC endpoint
  - the IPC callback functions Tauri puts on `window`
  - a built-in that the app's backend calls go through (`fetch`, `Promise`, `Function.prototype.call`), replaced by the script to capture the bridge or the IPC request on the app's next backend call
- [ ] Run that spec with `scripts\test.bat` and record which routes are open. This decides what step 2 has to close.

### 2. Keep the bridge out of reach of document scripts

- [ ] `app.js` takes `pageToBackendBridge` and `__TAURI_INTERNALS__` off `window` at startup and holds them in one module. The 16 page modules that read them from `window` import them from that module.
- [ ] `web_contents.rs` replies to an evaluation through `window.__TAURI_INTERNALS__.invoke`; it replies through that module instead.
- [ ] Close every route from step 1 that removing the globals leaves open, before any document script runs.
- [ ] The 13 test files that reach the bridge through `window` in `page.evaluate` reach it through a handle that exists only in test-hooks builds.
- [ ] If step 1 finds a route that cannot be closed within one page, stop and report it before going further.

### 3. Global setting

- [ ] An `allowScripts` setting, default `false`, in `AppSettings` (`src/types.d.ts`) and in the Content section of the preferences modal.

### 4. Settings storage in the backend

- [ ] `settings_manager.rs`: a `script_settings (document TEXT, script TEXT, setting TEXT, PRIMARY KEY (document, script))` table, with get for a document, set, and delete. Rust unit tests beside the existing ones.
- [ ] "This time" settings in an in-memory map in the backend's state, never written to the database, so they survive page reloads and end when the app closes.
- [ ] Two commands, `scripts_get(documentPath, scripts)` and `scripts_set(documentPath, script, setting)`, registered in `ipc_handler.rs`, `main.rs`, `build.rs`, `capabilities/default.json` and `backend-bridge.js`.

### 5. Media protocol serves scripts

- [ ] `media_protocol.rs`: serve `.js` files inside the folder of an open document, as `text/javascript`, with the CORS header module scripts need. Rust unit tests for served and refused paths. The existing refusal of every other non-media type stays.

### 6. Finding and running scripts

- [ ] When a document opens in a tab, collect every `<script>` element from its syntax tree, each as its markdown as written.
- [ ] Look up each script's setting with `scripts_get`. Run every script not set to "never allow for this document" or "don't allow this time", in document order: a `<script>` element made with `createElement`, the written element's attributes copied with the attribute code `html-blocks.js` already has, `src` passed through `displaySrc` as for images, inline content as its text, appended to `document.head`.
- [ ] Keep a record, per page load, of the scripts that ran, so re-renders, tab switches and reopening do not run them again.

### 7. Allow Scripts button and dialog

- [ ] `toolbar.js`: an "Allow Scripts" button next to Edit Style, created only while the global setting is on, and created or removed on `settings:changed`.
- [ ] A dialog built on `base-modal.js` that lists each script (its `src`, or the first line of an inline script) with a choice of the four settings, or of the two "this time" settings for a document without a path. A change calls `scripts_set`. An allowing setting runs the script if it has not run in this page load.
- [ ] A "Revoke all permissions" button in the dialog: it saves the document if it has unsaved changes (the existing `file:save`), sets every script in the document to "never allow for this document" with `scripts_set`, and reloads through the existing `app_reload`.

### 8. Integration tests

In a new `test/integration/app-functionality/document/scripts.spec.js` and `test/integration/app-functionality/toolbar/allow-scripts-button.spec.js`, with fixtures whose scripts leave an observable mark, one of them defining a custom element the document uses:

- [ ] global setting off by default: nothing runs, no button, no dialog
- [ ] global setting on, no settings: every script runs and no dialog opens
- [ ] allow this time: runs, and after an app restart the dialog shows it with no setting
- [ ] don't allow this time: does not run, and after an app restart runs and the dialog shows it with no setting
- [ ] always allow: runs, and after an app restart the dialog still shows it as always allowed
- [ ] never allow: does not run, and after an app restart still does not run
- [ ] a changed script has no setting, and runs
- [ ] revoke all permissions: pending changes are saved, the page reloads, and none of the document's scripts runs
- [ ] a re-render, a tab switch and reopening the document do not run a script twice
- [ ] the custom element renders in the writing view
- [ ] a script with a relative `src`, and a module script with relative imports, load
- [ ] a document without a path offers only the two "this time" settings

### 9. Build and documentation

- [ ] All tests pass with `scripts\test.bat`, then build with `scripts\build.bat`.
- [ ] After that, add a section on scripts to `docs/features.md`.
