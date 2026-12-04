# Mermaid diagrams in code blocks

Code blocks with the `mermaid` language tag show the diagram mermaid draws of them in the writing view. Mermaid 12.4.1 (the npm `latest` tag) is loaded by the page, like KaTeX, but the app ships its `dist/mermaid.min.js` (5,757,583 bytes) brotli-compressed by Node (quality 11, 16 MB window, text mode: 1,250,698 bytes) and unpacks it in a thread of its own while the app starts, with the brotli decoder the app already links.

## How the bundle reaches the page

- The page loads `../lib/mermaid/mermaid.min.js`, the same way it loads KaTeX, the first time a mermaid block needs drawing, and not before.
- The dev server and the browser tests' server serve that path from node_modules, as they serve KaTeX.
- Staging (`scripts/stage-frontend.js`) does not copy mermaid into `build/frontend`. It writes `build/mermaid.min.js.br` instead, outside the folder Tauri embeds.
- In builds that embed the frontend (not the `dev` cfg), the app includes `build/mermaid.min.js.br`, starts a thread in `main` that unpacks it into memory, and wraps Tauri's assets (`Context::set_assets`) so that `lib/mermaid/mermaid.min.js` is answered from the unpacked bytes, waiting for the thread only if it has not finished, and every other asset comes from Tauri's own.

## Steps

- [x] Add `mermaid` `^12.4.1` as a development package.
- [ ] Expect `mermaid` `^12.4.1` in `test/unit/tauri/package-end-state.test.js`.
- [ ] `scripts/frontend-libraries.js`: list `mermaid/mermaid.min.js` as a file the servers serve under `lib/` and staging ships brotli-compressed.
- [ ] `scripts/stage-frontend.js`: write `build/mermaid.min.js.br` and leave mermaid out of `build/frontend`. Tests in `test/unit/scripts/stage-frontend.test.js`: the `.br` file unpacks to the node_modules file byte for byte, and `build/frontend/lib` holds no mermaid.
- [ ] Rust: a module that unpacks the bundle on its own thread and the asset wrapper that serves it, wired into `main`, with `brotli-decompressor` as a direct dependency at the version already in Cargo.lock. Rust tests: the wrapper answers the mermaid path with the unpacked bytes and passes every other path to the wrapped assets; unpacking runs on a thread other than the caller's.
- [ ] Page: a loader that adds the mermaid script once, initializes mermaid with `startOnLoad: false`, renders a block's source to SVG, keeps each result by source text, and re-renders the block when its result arrives.
- [ ] Writing renderer: a `mermaid` code block the cursor is not on shows the diagram, not editable; the one the cursor is on shows its source as any code block does, tagged `mermaid`. Source mermaid cannot parse shows: see the open question.
- [ ] Event handler: clicking a drawn diagram puts the cursor at the start of its block, as for math blocks.
- [ ] `src/types.d.ts`: type `window.mermaid`.
- [ ] Browser tests, `test/browser/mermaid-block.spec.js`: a block the cursor is not on shows the diagram; the one it is on shows the source tagged `mermaid`; clicking the diagram puts the cursor in the block; unparseable source shows what the open question settles; no mermaid script is loaded for a document without a mermaid block.
- [ ] Integration test, `test/integration/user-interaction/content/mermaid-block.spec.js`: in the app, a mermaid block draws its diagram, from the bundle the app unpacked.
- [ ] Run the named tests until they pass, then the whole suite with `scripts\test.bat`.
- [ ] Update `docs/features.md` and `README.md`.
- [ ] Build with `npm run build` and compare the executable's size with the current one (5,847,552 bytes before UPX).

## Open questions

- What a `mermaid` block the cursor is not on shows when mermaid cannot parse its source.
