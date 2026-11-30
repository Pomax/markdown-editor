# Handoff: Edit Style panel fails on Linux and macOS

Work for [Pomax/markdown-editor#176](https://github.com/Pomax/markdown-editor/issues/176), branch `edit/styles`, PR [Pomax/markdown-editor#183](https://github.com/Pomax/markdown-editor/pull/183). The decisions and the finished work are in `docs/plan.md`. Read the repository's `CLAUDE.md` and `.claude/rules.md` before doing anything. On Linux the test runner is `scripts/test.sh`.

## State

- Everything in `docs/plan.md` is done and passes on Windows: the full suite with `scripts\test.bat`, and the build.
- CI on the PR passes on Windows and fails on Linux and macOS. Run `46327639045`, Linux job `141550039327`, macOS job `141550039305`. Read a job's failures with `gh run view --job <id> --log-failed`.

## Measured failures

- Linux, 20 failed, all in `test/integration/app-functionality/toolbar/edit-style-button.spec.js`: every test that opens the panel. After a click on the Edit Style button, `.style-editor-dialog` is still hidden after 5 s. The two tests that do not open the panel pass: the button's position, and enabled in writing view and disabled in source view.
- macOS, 22 failed: the same 20, and `test/integration/app-functionality/toolbar/media.spec.js:68` for "Ctrl+Shift+V opens the video modal" and "Ctrl+Shift+A opens the audio modal". Whether those two also fail on `main` has not been checked.
- Linux also logs `TypeError: page.frameLocator is not a function` from the spec. On Linux and macOS the integration tests run on the repository's own harness, `test/integration/webview-page.js`, and its page object has no `frameLocator`. On Windows they run on Playwright's own page, which has it.
- Flaky on Linux, passed on retry: `media.spec.js:163` (audio click opens its modal), `cursor-sync.spec.js:200` and `cursor-sync.spec.js:229`.

## Not measured

- Why the panel does not open. `StyleEditorModal.show()` in `src/web/scripts/utility/style-editor/style-editor-modal.js` builds the dialog, waits for the frame's `load` event (`this.ready`), sets `onChange` on the frame's `window.cssEditor`, and only then opens the dialog. If the frame's page does not load, or its module does not run and leaves `window.cssEditor` undefined, the dialog never opens. The toolbar button calls it through `toggle()` with no catch, so an error there is unhandled.
- A candidate cause, from reading the code only: `src/web/index.html` has a meta Content-Security-Policy with `frame-src https: http:`, without `'self'`. The app's page is `WebviewUrl::App("web/index.html")`. On Windows that is served from `http://tauri.localhost`, which `http:` allows. On Linux and macOS it is served from `tauri://localhost`, which `frame-src` does not allow, so the frame holding `style-editor.html` would be blocked there.
- Whether the harness's `page.keyboard` reaches an element focused inside the frame. The spec types into the CSS editor with `page.keyboard.type` and `page.keyboard.press`.

## To do

1. Run `scripts/test.sh test/integration/app-functionality/toolbar/edit-style-button.spec.js` and see the failures locally.
2. Measure why the dialog does not open: whether the frame loads `style-editor.html`, whether `frame.contentWindow.cssEditor` exists, and what the page's console logs. Use the harness's `page.evaluate`.
3. Fix the cause in the app.
4. Rewrite the spec's frame access without `frameLocator`: the helpers `cssFrame()` and `cssContent()` and every test that uses them (line numbers through `.cm-gutterElement`, the caret through `.cm-cursor` and `.cm-line`, the highlighting through span colors). Read the frame's document with `page.evaluate`, as the `cssEditor()` and `cssEditorHasFocus()` helpers already do.
5. If the harness's keyboard does not reach the frame, make the spec's typing work on the harness.
6. Run the spec until it passes. Then the full suite with `scripts/test.sh`, then the build.
7. Check the two macOS `media.spec.js` failures against `main` before deciding they belong to this work.
8. Update `docs/plan.md` with what changed.
