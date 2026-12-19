# Plan: issue 229, part 3: each document in its own webview

Issue: [Pomax/markdown-editor#229](https://github.com/Pomax/markdown-editor/issues/229)

Step 3 of the issue: load each document into its own webview, with a single PresentationLayer instance inside it. The active document's webview is visible, all others are kept out of the render pass. Nothing about the editor looks or feels different afterwards.

## Where the code is now

- The main window is one `WebviewWindow` labelled `main` that loads `web/index.html` (`create_window` in `src/tauri/main.rs`).
- `App` in `src/web/scripts/app.js` holds every document's `PresentationLayer` in that one page, in `this.layers`, and shares one `MenuHandler`, `KeyboardHandler`, `SearchBar`, `StyleEditorWindow` and `TabBar` between them. Switching tabs toggles the `tab-hidden` class through `PresentationLayer.hide()` and `show()`.
- The list of tabs lives in the page (`TabBar` in `src/web/scripts/utility/tab-bar/tab-bar.js`). The backend mirrors it through the `tabs_changed` and `view_open_files_changed` commands.
- The bars in `src/tauri/app_bars.rs` send every click to the one page with `emit_menu_action`, and each platform's `host` fits one webview between the bars.
- There is one `WebContents` (ready flag, queued events, pending evals) for the one page (`src/tauri/web_contents.rs`).
- `backend-bridge.js` listens for `menu:action` with target `{ kind: "Any" }`, and mirrors `document.title` into the window title.
- The integration tests find the page by the URL suffix `web/index.html` and select the shown document with `.content-wrapper:not(.tab-hidden)` (`test/integration/test-utils.js`).

## Dependencies, read from crates.io, npm and docs.rs on 2026-12-19

| Package | In the repo | Current release | Updated in step 1 |
|---|---|---|---|
| Rust toolchain | 1.97.1, `rust-version = "1.90"` | 1.100.1 | yes |
| Node | 26.3.1, `engines` `>=22` | 26.15.1 (27 is alpha only) | yes |
| tauri | 2.12.6 | 2.13.1 | yes |
| tauri-build | 2.7.5 | 2.8.1 | yes, moves with tauri |
| @tauri-apps/cli | ^2 | 2.13.1 | yes, moves with tauri |
| tauri-runtime-wry | 2.12.4 | 2.14.0 | yes, pulled by tauri 2.13.1 (`~2.14.0`) |
| wry | 0.57.2 | 0.58.2 | yes, pulled by tauri-runtime-wry 2.14.0 |
| tao | 0.37.2 | 0.38.0 | yes, pulled by tauri-runtime-wry 2.14.0 |
| webkit2gtk | =2.0.2 | 3.1.0 | yes, tauri 2.13.1 requires `^3` |
| gtk | 0.18.2 | 0.19.0 | yes, tauri 2.13.1 requires `^0.19` |
| windows | 0.62.2 | 0.101.0 | stays at 0.62: wry 0.58.2, tauri 2.13.1 and webview2-com 0.39.1 all require `^0.62` |
| webview2-com | 0.39.1 | 0.39.1 | current |
| objc2, objc2-web-kit, objc2-app-kit, objc2-foundation, block2 | 0.6.5, 0.3.2, 0.3.2, 0.3.2, 0.6.2 | same | current |
| tauri-plugin-dialog | 2.8.4 | 2.9.0 | yes |
| tauri-plugin-opener, tauri-plugin-clipboard-manager | 2.7.3, 2.5.0 | same | current |
| rusqlite | 0.32.1 | 0.44.0 | yes |
| x11rb | 0.13.2 | 0.14.0 | yes |
| ashpd | 0.11 | 0.14.3 | yes |
| pollster | 0.4 | 1.0.3 | yes |
| brotli-decompressor | 6.3.2 | 6.4.2 | yes |
| chrono, serde, serde_json | 0.4.45, 1.0.229, 1.0.154 | 0.4.46, 1.0.230, 1.0.157 | yes |
| @playwright/test | ^1.64.1 | 1.66.1 | yes |
| @biomejs/biome | ^1.5.0 | 2.6.11 | yes |
| eslint | ^10.0.3 | 10.17.0 | yes |
| jsdom | ^28.1.0 | 31.3.0 | yes |
| mermaid | ^12.4.1 | 13.0.0 | yes |
| typescript | ^5.3.0 | 7.1.2 | yes |
| lucide-static | ^0.563.0 | 1.94.0 | yes |
| @types/node | ^22 | 26.6.12 | yes |
| codemirror, @codemirror/lang-css, esbuild, katex | current | same | current |

## Steps

### 1. Bring every dependency up to date

- [ ] Rust toolchain to the current stable release with `rustup update stable`, and `rust-version` in `Cargo.toml` to match.
- [ ] Node to the current release with nvm, and `engines` in `package.json` to match.
- [ ] `Cargo.toml`: tauri to 2.13.1, tauri-build to 2.8.1, tauri-plugin-dialog to 2.9.0, rusqlite to 0.44, brotli-decompressor to 6.4.2.
- [ ] `Cargo.toml`, Linux: `webkit2gtk` from `=2.0.2` to the 3.x release tauri 2.13.1 resolves, `gtk` to 0.19, x11rb to 0.14, ashpd to 0.14, pollster to 1.0.
- [ ] `Cargo.toml`, Windows: `windows` stays at 0.62, the newest release that wry 0.58.2, tauri 2.13.1 and webview2-com 0.39.1 accept.
- [ ] `Cargo.lock`: every other crate moved to its current release within its requirement, chrono, serde and serde_json among them.
- [ ] `package.json`: `@tauri-apps/cli` to 2.13.1, `@playwright/test` to 1.66.1, `@biomejs/biome` to 2.6.11, eslint to 10.17.0, jsdom to 31.3.0, mermaid to 13.0.0, typescript to 7.1.2, lucide-static to 1.94.0, `@types/node` to 26.6.12, then `npm install --ignore-scripts` and `npm run setup` as the README gives them.
- [ ] Fix what the new versions break: the Linux hosts (`app_bars.rs` `host`, `webview_settings.rs`, `main.rs` `gdk_frame_rect`), the settings database code on rusqlite 0.44, the test runners' use of x11rb, ashpd and pollster, the Biome and ESLint configuration, type checking on TypeScript 7, the mermaid bundle built by `scripts/build-mermaid.js`, the icons taken from lucide-static, and anywhere else the compiler, the linter or a test reports.
- [ ] Run `test/unit/tauri/cargo-config.test.js` and `test/unit/tauri/package-end-state.test.js`, then the full suite once with `scripts\test.bat`, since a dependency change has no dedicated test.

- [ ] `scripts\build.bat` succeeds, after the tests pass.

### 2. Plan part 3

- [ ] With the updated dependencies in place, work out what they allow and write the plan for part 3 here.
