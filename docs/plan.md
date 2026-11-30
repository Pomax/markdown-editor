# Edit style button

Work plan for [Pomax/markdown-editor#176](https://github.com/Pomax/markdown-editor/issues/176).

## Decisions

- The document title is the first `#` heading. Front matter is not part of this work.
- The document's data structure always has exactly one style element, which the tree holds apart from the document's content. When it holds CSS, it is written into the markdown right after the title, or at the top of the document when there is no title. When it holds none, it is not written.
- All `<style>` content found while parsing is collected into that element in the order it appears. This includes `<style>` blocks nested in HTML blocks or blockquotes, `<style>` elements in an HTML block's raw HTML, and blocks that come in through a paste or a re-parse of typed text. A round trip may collapse or relocate style blocks.
- In writing view the document's CSS is in a style element in the page's head, scoped to the document's editor container. In source view it is not applied. HTML export puts it in the exported document's head.
- The "enable `<style>` elements" preference is removed. Document styles always apply.
- The Edit Style button sits in the upper right, to the left of the view mode toggle. The view mode toggle has no label, and names the view it switches to.
- The dialog is non-modal (`dialog.show()`), so the document stays visible, scrollable and clickable while it is open.
- The dialog holds a frame with a page of its own running a CodeMirror editor, which draws the text, the caret, the line numbers and the CSS highlighting itself, and has its own undo, redo, cut, copy, paste and select all. The Edit menu's Undo, Redo and Select All act on it while it has focus.
- The JS libraries the pages load, CodeMirror and KaTeX, are npm development packages. The build copies the files the pages load into `lib/` in the staged frontend, and the test server serves them from node_modules at the same paths.
- The panel opens with the caret at the start of the CSS.
- The panel formats the CSS when it opens and on every edit except undo and redo: each declaration on a line of its own, two spaces in for each level of nesting, a blank line after each top-level rule.
- Typing in the panel updates the document's style content live, through an editor function that bypasses the document's undo manager.
- The dialog has a close button only, and clicking the Edit Style button while the dialog is open closes it. Closing keeps every change. Nothing in the dialog reverts.
- Live updates keep the element the user is looking at in place on screen.
- Undo entries recorded before a style edit still contain the CSS as it was when they were recorded.
- In source view the style block is plain text between the title and the rest of the document. The Edit Style button is disabled there, and switching to source view closes the dialog.
- Switching tabs while the dialog is open points the dialog at the new tab's style content.

## Procedure

- Before each edit of an existing file, snapshot that file to a new, uniquely named file in the sandbox. Snapshots never overwrite each other.
- Tests come first. Each new test is seen failing against the current code, then the work continues until it passes.
- Each test file runs on its own with `scripts\test.bat <file>`. When they all pass, the full suite runs with `scripts\test.bat`, then the build runs with `scripts\build.bat`.
- All commands run through `cmd` in the one terminal tab used for this work.

## Tests

- [x] `test/unit/parser/dfa-parser.test.js`: a parsed document has one style element, apart from its blocks.
- [x] Same file: the contents of several `<style>` blocks are merged in source order.
- [x] Same file: the CSS of style blocks above and below the title goes before and after the CSS the style element holds.
- [x] Same file: the style element is written right after the first `#` heading, and at the top when there is no `#` heading.
- [x] Same file: an empty style element is left out of the markdown.
- [x] Same file: a `<style>` nested in an HTML block or a blockquote is pulled out into the style element.
- [x] Same file: a `<style>` in an HTML block's raw HTML is pulled out into the style element.
- [x] Same file: a document with several style blocks collapses them on a round trip.
- [x] Same file: a fragment parse keeps its style blocks as blocks.
- [x] New `test/unit/style-editor/format-css.test.js`: the formatter's layout, nesting, strings and comments, semicolons in parentheses, and caret placement.
- [x] New `test/integration/app-functionality/toolbar/edit-style-button.spec.js`: the button sits to the left of the view mode toggle.
- [x] Same spec: the button is enabled in writing view and disabled in source view.
- [x] Same spec: the panel shows the document's current CSS.
- [x] Same spec: the panel opens with the caret at the start of the CSS.
- [x] Same spec: the panel formats the CSS when it opens, as it is typed, and on every edit.
- [x] Same spec: the Edit menu's Select All, Cut, Copy and Paste act on the panel.
- [x] Same spec: typing in the panel applies to the document live.
- [x] Same spec: the element in view keeps its position on screen while typing changes the layout.
- [x] Same spec: undo and redo work inside the panel, by key and from the Edit menu.
- [x] Same spec: the panel numbers its lines and highlights the CSS.
- [x] Same spec: the caret is drawn on the line it is in when the panel scrolls.
- [x] Same spec: typing in the panel leaves `undoManager.getUndoCount()` unchanged.
- [x] Same spec: the document can be scrolled and clicked while the panel is open.
- [x] Same spec: closing the panel keeps the edited CSS in the document.
- [x] Same spec: clicking the Edit Style button while the panel is open closes it.
- [x] Same spec: switching to source view closes the panel.
- [x] Same spec: switching tabs points the panel at the new tab's style content.
- [x] Same spec: a document with its style block at the end shows title, style block, rest in the source view textarea, in that order.
- [x] Same spec: a `<style>` block pasted in writing view is merged into the style element in document order.
- [x] `test/integration/app-functionality/app/export-html.spec.js`: the export carries the document's CSS.
- [x] `test/integration/app-functionality/document/style-element-injection.spec.js`: delete the tests that check the preference itself: "style blocks are NOT injected by default", "enabling the preference injects the style element", "disabling the preference removes injected style elements", "syntax tree is not affected by the style injection preference", "ticking it in Preferences and saving styles the open document".
- [x] Same file: rewrite "editing one of seven style blocks updates only its own style element" to expect one merged style element.
- [x] Same file: rename "a document opened at startup is styled when the preference is on" to "a document opened at startup is styled" and drop its preference setup.
- [x] Same file: remove every `enableStyleElements` setting and settings event from the remaining tests.
- [x] Same file and `test/integration/app-functionality/document/style-injection-toc.spec.js`: the ToC tests compare the sidebar for the document without its style block against the document with it, instead of before and after switching the preference on.
- [x] `test/browser/view-mode-dropdown.spec.js`: the view mode toggle has no label, and says "Source View" in writing view.
- [x] `test/integration/app-functionality/document/view-mode-dropdown.spec.js`: the view mode toggle names the view it switches to after a click, a menu change and `Ctrl+/`.
- [x] `test/browser/file-buttons.spec.js`: delete "at the minimum page width the file buttons and the View switch fit in the top row".
- [x] `test/unit/tauri/package-end-state.test.js`: the expected development packages include `codemirror`, `@codemirror/lang-css` and `katex`.
- [x] `test/unit/scripts/build-leftovers.test.js`: the copied scripts include `frontend-libraries.js`, which `stage-frontend.js` imports.

## Parser and tree

- [x] `src/parsers/old/syntax-tree.js`: the tree holds a style element apart from its children. `toMarkdown` writes it after the first `#` heading, or first, when it holds CSS. `clone` and `updateUsing` carry it.
- [x] `src/parsers/old/dfa-parser.js`: add `parseDocument`, which runs `parse` and then `collectStyles`. `collectStyles` moves the CSS of every style block, and of every style element in an HTML block's raw HTML, into the tree's style element.
- [x] `src/web/scripts/editor/index.js`: `loadMarkdown`, `undo` and `redo` use `parseDocument`.
- [x] `src/web/scripts/editor/renderers/source/index.js`: the source view re-parse uses `parseDocument`.
- [x] `src/web/scripts/editor/index.js`: `recordAndRender` runs the collection, which covers a paste and a re-parse of typed text.
- [x] `src/web/scripts/editor/managers/cursor-persistence.js`: the caret offset mapping walks the blocks as they are written, the style element included.

## Preference removal

- [x] `src/web/scripts/utility/preferences/preferences-modal.js`: remove the `#enable-style-elements` checkbox, its population, `loadEnableStyleElements`, its read and save, and the `enableStyleElements` field of the `content:settingsChanged` event.
- [x] `src/web/scripts/app.js`: remove the `loadStyleElementsSetting` call and method, and the style part of the `content:settingsChanged` handler. The `detailsClosed` part stays.
- [x] `src/web/scripts/editor/types.js`: remove the `enableStyleElements` field.
- [x] Stored settings keep an `enableStyleElements` key that nothing reads.

## Rendering

- [x] `src/web/scripts/editor/renderers/writing/index.js`: the style branch of `renderHtmlBlock` is removed. `applyDocumentStyle` puts the document's CSS in a style element in the page's head, scoped to the editor container through `scopedCss`.
- [x] `src/web/scripts/editor/index.js`: every full render applies the document's CSS in writing view and takes it out of the head in source view. Switching tabs applies the new tab's CSS.
- [x] `src/web/scripts/utility/export/html-export.js`: the export puts the document's CSS in the exported document's head.

## Button and dialog

- [x] `src/web/scripts/utility/toolbar/toolbar.js`: add an Edit Style button in the `right` grid area, before the view mode toggle, and remove the toggle's "View:" label. The toggle's text names the mode it switches to. Clicking the Edit Style button opens the dialog, or closes it when it is open. Its `disabled` state follows the view mode at creation, in the toggle's click handler and in `setViewMode`.
- [x] `src/web/styles/toolbar.css`: style the button alongside the view mode toggle, and remove the label's rule.
- [x] `src/web/scripts/utility/modal/base-modal.js`: `open` gets an option to open non-modal with `dialog.show()`.
- [x] New `src/web/scripts/utility/style-editor/style-editor-modal.js`: a `BaseModal` subclass with a close button and a frame holding `style-editor.html`. It loads the document's CSS, formatted, into the CSS editor, and passes every change to the editor's `setDocumentStyle(css)`.
- [x] New `src/web/style-editor.html` and `src/web/scripts/utility/style-editor/css-editor.js`: the CodeMirror editor with line numbers and CSS highlighting, loaded through an import map. It formats every typed, pasted, cut or deleted edit in the same transaction, and gives the dialog `window.cssEditor`.
- [x] New `src/web/scripts/utility/style-editor/format-css.js`: the CSS formatter, which keeps the caret at the same text.
- [x] New `src/web/styles/style-editor.css`, imported in `src/web/index.html` like the other dialog stylesheets.
- [x] `src/web/scripts/editor/index.js`: add `setDocumentStyle(css)`. It sets the style element's CSS, applies it, keeps the block in the middle of the viewport where it is and marks the document unsaved. It never calls `undoManager.recordChange`.
- [x] Scroll lock: the anchor capture and restore in `leaveView` and `enterView` (`src/web/scripts/editor/renderers/writing/index.js`) move into `viewportAnchor` and `restoreViewportAnchor`, used by both and by `setDocumentStyle`.
- [x] Switching to source view closes the dialog. Switching tabs points the dialog at the new tab's style element.
- [x] `src/web/scripts/editor/handlers/menu-handler.js`: the Edit menu's Undo and Redo undo and redo in the CSS editor while it has focus.
- [x] `src/tauri/menu_builder.rs`: the Edit menu's Select All gives the page a cancelable `edit:selectAll` event first, which the dialog takes while the CSS editor has focus. On Linux, Cut, Copy and Paste run in the document of the frame that has the focus.

## Libraries

- [x] `package.json`: `codemirror`, `@codemirror/lang-css` and `katex` are development packages, at their latest versions.
- [x] New `scripts/frontend-libraries.js`: the files the pages load from those packages, each by its path under `lib/`.
- [x] `scripts/stage-frontend.js`: copies those files into `lib/` in the staged frontend.
- [x] `test/integration/test-http-server.js`: serves those files at the same paths.
- [x] `src/web/index.html`: loads KaTeX from `lib/`, its stylesheet in a `katex` layer below the app's.
- [x] `src/web/styles/writing-view.css`: math in a math block is drawn from the left of the block.
- [x] The vendored copy of KaTeX in `src/web/scripts/vendor` is deleted.

## Finish

- [x] All tests pass with `scripts\test.bat`.
- [x] `scripts\build.bat` succeeds.
- [x] `README.md` lists the Edit Style panel among the features. The comments in `src/tauri/main.rs`, `src/web/scripts/app.js`, `src/web/scripts/utility/export/html-export.js` and `test/integration/app-functionality/app/export-html.spec.js` describe the changes.
