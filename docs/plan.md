# Plan: edits that stay local to the blocks they change (issue 203)

## Goal

In the writing view, every basic operation does work in proportion to the blocks it touches, whatever the size of the document: typing, Backspace, Delete, Enter, Tab and Shift+Tab, paste, cut, copy, undo, redo, caret moves, clicks, drag-selecting, toolbar actions, Ctrl+A and scrolling. In the source view the same holds for typing and undo.

## Working rules for this plan

- Every step writes or updates the tests for what it changes before it changes the code, runs the new ones against the code as it is and sees them fail, and is done when its named tests pass.
- A test that fails today and is fixed by a later step is written as expected to fail (`test.fail`) until that step, so the suite passes after every step.
- No test runs until the user agrees that the changes it tests are ready for testing.
- During a step only that step's named tests run. The full suite (`scripts\test.bat`) runs once, at the end.
- The build (`scripts\build.bat`) runs after the full suite passes, after asking.
- Documentation is updated only after the named tests pass.

## Findings: work over the whole document today

### Every edit in the writing view

- A `before` copy of the whole document with `syntaxTree.toMarkdown()`: src/web/scripts/editor/edit-operations/insert.js:39, backspace.js:35 and :52, delete.js:36 and :52, enter.js:65, tab.js:106; src/web/scripts/editor/range-operations.js:80; src/web/scripts/editor/index.js:1063, :1113, :1126, :1160, :1429 and :1503; src/web/scripts/editor/renderers/writing/lists.js:221; src/web/scripts/editor/handlers/event-handler.js:461 and :687; src/web/scripts/editor/formatters/tree-formatter.js:123; src/web/scripts/editor/content-types/image/image-helper.js:116 and :215; content-types/link/link-helper.js:59; content-types/media/media-helper.js:149, :175 and :250; content-types/table/table-manager.js:290.
- `recordAndRender` (src/web/scripts/editor/index.js:752): `collectDocumentStyles` runs `collectStyles` over every node of the tree, `mergeAdjacentQuotes` loops over every top-level block and into every container, a second whole-document `toMarkdown()` makes `after`, the two strings are compared, and `caretOffset()` walks every block from the top to the cursor calling `toMarkdown()` on each.
- `changeElementType`, `toggleList`, `applyFormat`, `restructureHeadings` and the checklist toggle call `getMarkdown()` twice each.
- Each undo entry holds two whole copies of the document (src/web/scripts/editor/managers/undo-manager.js:88).
- `setUnsavedChanges(true)` runs on every edit, also when the document is already marked as changed: an IPC call, a window title change and `editor:fileStateChanged`, which renders the tab bar again and schedules `notifyOpenFiles` (src/web/scripts/app.js:842). That serialises the whole document a third time, runs `crc32` over it, walks to the cursor again (`cursorToAbsoluteOffset`, `getPathToCursor`, `getPathToNode`) and sends the result over IPC. The backend stores `contentHash` and `cursorOffset` (src/tauri/ipc_handler.rs:771) and nothing reads them back: restoring a session uses `cursorPath` and `tocHeadingPath` only (src/tauri/main.rs:745).
- Operations that pass no render hints render the whole document again: Tab and Shift+Tab on every path (edit-operations/tab.js:122 and :135), typing `> ` at the start of a block (insert.js:115 and :160, backspace.js:83, delete.js:85), Enter on an empty paragraph in a quote (enter.js:195), Backspace at the start of a quote's first block (backspace.js:170), the Quote toolbar action (index.js:1121), dropping images (event-handler.js:470), and every edit after which `collectDocumentStyles` or `mergeAdjacentQuotes` changed something (index.js:756 and :759).
- `renderNodes` (src/web/scripts/editor/renderers/writing/index.js:329) calls `findNodeById` for every hinted id, which walks the tree from the top, inline children included (src/parser/syntax-tree.js:331); `elementOf` runs `querySelector` by attribute over the whole container (writing/index.js:579); `ensurePhantomParagraph` runs `querySelector('[data-is-phantom]')` over the container (:437); `watchMediaHeights` runs `querySelectorAll('img, video, audio, iframe')` over the container and `getClientRects()` on each match (:190).
- Lists: an updated list item runs `listShapeUnchanged`, which runs `listLayout` over its run from the start of the run to the item (renderers/writing/lists.js:80). Enter, Backspace and Tab in a list render the whole run again (`rebuildListRegions`, lists.js:130).
- A block added as the first child of a container renders the whole container again (writing/index.js:409).
- `placeCursor` finds the block's element with `querySelector` over the container (src/web/scripts/editor/managers/cursor-manager.js:370) and its node with `findNodeById`.
- After every render, `editor:renderComplete` makes the search bar run `querySelectorAll('mark.search-highlight')` over the container, also while the bar is closed (src/web/scripts/utility/search/search-bar.js:503). While the bar is open it removes and applies again every match's highlight, and its offset map is not brought up to date after edits.
- After every render, the table of contents' MutationObserver (src/web/scripts/utility/toc/toc.js:53) runs `extractHeadings`, which walks every node, inline children included, and compares `JSON.stringify` of all headings. It then sets `nodesChanged`, so the next scroll rebuilds `nodeToHeadingId` over every node (toc.js:221).

### Every typed character and every Enter, before the edit

- `promotePhantomParagraph` runs `querySelector('[data-is-phantom]')` over the container (index.js:502), from `handleKeyDown`, and from `handleBeforeInput` for every `beforeinput` event.

### Every selection change: caret moves, clicks, drag-selecting, and after every edit

- `handleSelectionChange` (event-handler.js:609) queries the container for the phantom paragraph.
- `syncCursorFromDOM` calls `findNodeById` for each element with a node id between the caret and the container, and once more in `toRawOffset`.
- `SelectionManager.updateFromDOM` (src/web/scripts/editor/managers/selection-manager.js:18) reads `container.innerText` twice, which lays out and builds the text of the whole document, splits it into lines, and walks every text node from the top to the caret, twice. The line and column it computes are used only by a fallback (`findNodeAtPosition`) for a tree cursor with no node, and no listener reads them.
- The toolbar (src/web/scripts/utility/toolbar/toolbar.js:762): with a selection, `selectionHasFormat` runs once per format button, and each run calls `getNodesInRange`, which scans from the top of the document (index.js:1351).
- `updateActiveBlock` calls `resolveBlockId` twice, each a `findNodeById`.
- 500 ms later, `notifyOpenFiles` as above (app.js:134).
- Arrow keys: `enterSkippedDrawnBlock` runs `querySelectorAll` with a `:has()` selector over the container (event-handler.js:588).

### Scrolling

- The table of contents' `updateActiveHeading` calls `getBoundingClientRect` on every top-level block on every scroll event, after rebuilding `nodeToHeadingId` when an edit happened (toc.js:252).
- The writing renderer's scroll listener runs `noteMediaHeights`: `querySelectorAll` over every media element and a rect for each (writing/index.js:237).
- Typing near the bottom of the view scrolls (`scrollCaretIntoView`), so both also run while typing.

### Undo and redo

- `showFromHistory` (index.js:995) parses the whole document, `replaceChangedChildren` compares blocks from both ends with `toMarkdown()`, `cursorAtOffset` walks from the top, and `caretAfterUndo` and `caretAfterRedo` compare whole-document strings.

### Copy, cut, paste

- Copy: `findNodeById` twice, and `getNodesInRange` from the top. Cut and paste: as every edit.

### Ctrl+A

- `selectionLevels` (range-operations.js:173) computes every level on every press, including `getNodesInRange` over the whole document and two `indexOf` over its result.

### Other

- Typing in the style editor: `setDocumentStyle` runs `viewportAnchor`, which reads a rect for every element with a node id (writing/index.js:885).
- Clicks: `audioAt` reads a rect for every audio element (event-handler.js:143).
- Source view: each undo entry holds the whole textarea text twice; the input listener reads `textarea.value` on every keystroke (src/web/scripts/editor/renderers/source/index.js:88); on webviews without `field-sizing`, `fitTextarea` sets the height to `auto` and reads `scrollHeight` on every keystroke (source/index.js:38).

## What stays whole-document

These touch the whole document by what they are: loading, saving, export, word count, switching views (leaving the source view parses the whole text), a new search query, Restructure Headings (recorded per heading, so its cost is the number of headings), session restore, a selection of the whole document and edits on it, the mermaid queue while diagrams wait to be drawn (in proportion to the waiting diagrams), and, in the history, applying an entry in the view it was not made in, crossing a view marker, and recording the first source-view edit after writing-view edits, which copies the document's blocks (design 1.5).

Also staying: `Array.prototype.indexOf` over a sibling list to find a block's index, which the edit operations already do, and `splice` on the top-level block array.

## Decisions

1. Two edits at different places within the batch time stay one undo step (design 1.6).
2. The history keeps a copy of the document's blocks where source-view entries follow writing-view entries (design 1.5).
3. `contentHash` and `cursorOffset` are removed from the codebase, together with `crc32` and its test (design 7.2).
4. The source view's history stores diffs only (design 10.1).

## What needs to be done

### 1. History of block runs

1.1 An edit opens an edit region before it changes anything: `editor.beginEdit()`. Before an operation changes a node, it calls `region.include(node)`. The region is a run of siblings in one sibling list: the list is named by its index path from the tree root (`[]` for the top level), and the run by its start index and length. Including a node widens the region to the lowest sibling list holding both the region and the node's block, and to the run covering both. Blocks that enter the region are cloned at that moment, and the clones are the region's `before` snapshot. The region also notes the sibling list's length and the ids of every node in the blocks it took in. An edit that moves content between a container and a block beside it covers the whole container.

1.2 Snapshots are node clones, not markdown. `parse` sets `noBlankLineBefore` only on a block that has a block before it in the same parse (src/parser/dfa-parser.js:263), and `parseDocument` also moves style blocks and unlinks headings (dfa-parser.js:233), so a run of blocks does not parse back to the same blocks on its own. `SyntaxNode.clone()` (src/parser/syntax-node.js:1065) copies type, content, attributes, `noBlankLineBefore`, `lineIndent` and children; it no longer tokenizes inline content in the constructor only to throw those children away.

1.3 `region.close(hints)` takes the place of `recordAndRender`:
- it normalises the region only: style blocks are collected from the region's blocks, since a style block can only appear where an edit happened; adjacent quotes are merged across the region's two edges and inside its blocks, with a neighbour quote taken into the region before it is merged into; the trailing paragraph check stays O(1), and widens the region to the end when it appends a paragraph;
- it works out the run's length after the edit from the sibling list's length before and after;
- it compares the `before` snapshot's markdown with the live run's markdown, and the style element's CSS before and after; when nothing changed, nothing is recorded and the document is not marked as changed;
- it records the caret as an offset into the run's markdown, with `cursorToAbsoluteOffset(treeOf(run))`, when the cursor is in the run;
- it brings the node map (design 2) up to date for the region;
- it renders with the hints, which every operation passes (design 4).

1.4 A history entry of kind `blocks` is `{ path, start, beforeLength, afterLength, before: SyntaxNode[], caret, style }`, where `style` is there only when the style element's CSS changed. The entry owns its snapshot, and a snapshot never becomes part of the live tree. Undo takes the live run `[start, start + afterLength)` at `path` out of the tree, keeps it as the entry's `after`, and puts clones of `before` in its place; redo does the reverse. The caret goes where `caretAfterUndo` and `caretAfterRedo` put it, computed on the two runs' markdown, and is resolved with `absoluteOffsetToCursor(treeOf(new run))`. The run is rendered with `removed` and `added` hints.

1.5 Both views share one history (src/web/scripts/editor/handlers/input-handler.js:229). The writing view records `blocks` entries and the source view `text` entries (design 10.1). A `text` entry's offsets are offsets into the source text as it was typed, which is not always the tree's markdown: leaving the source view normalises the text before parsing it (`\n{3,}` becomes `\n\n`), and markdown does not always parse back to the same blocks. Two kinds of marker keep the two kinds of entry consistent:
- An `enter` marker holds clones of the document's top-level blocks. Recording a `text` entry right after a `blocks` entry first pushes one, copying the tree, which at that moment matches the textarea's text before the edit.
- A `leave` marker holds a source text. Recording a `blocks` entry right after a `text` entry first pushes one, holding the current source text.

Undo and redo cross a marker together with the entry next to it.

The current source text is the textarea's text in the source view. In the writing view, the editor keeps it while the history's position is next to a `text` entry: leaving the source view keeps the textarea's text, applying a `text` entry in the writing view changes it, crossing a `leave` marker backward sets it to the marker's text, and crossing an `enter` marker forward sets it to the markdown of the marker's copy. Entering the source view while the writing view keeps a source text puts that text in the textarea instead of the tree's markdown.

Crossing a marker:
- an `enter` marker backward, in either view: clones of its copy are put in place of the tree's blocks with `replaceChangedChildren`, so the `blocks` entries below it find the document exactly as it was when they were recorded, whether or not its markdown parses back to the same blocks;
- a `leave` marker backward in the source view: its text is put in the textarea;
- a `leave` marker forward in the source view: the textarea's text is parsed into the tree as leaving the source view does, and the tree's markdown is put in the textarea.

Applying an entry in the view it was not made in:
- a `text` entry in the writing view: its diff is applied to the source text the writing view keeps, which is then normalised and parsed as leaving the source view does, and the changed blocks put in place with `replaceChangedChildren`;
- a `blocks` entry in the source view: the entry is applied to the tree, and the run's text replaced in the textarea with `setRangeText`, at an offset found by serialising the blocks before the run.
1.6 Batching: within `batchTimeout`, a new `blocks` entry merges into the `blocks` entry on top, wherever the two edits are. The merged entry's run is in the lowest sibling list holding both runs, and covers both runs and the blocks between them. Its `before` comes from the top entry's `before` for the blocks the earlier edit changed, from the new entry's `before` for the blocks only the later edit changed, and from clones of the live blocks for the blocks neither edit changed. A block of the merged run that holds the earlier edit's run further down gets, as its `before`, a clone of the block as it was before the later edit, with the earlier edit's `before` put back in place of that run.
1.7 Restructure Headings changes headings in place, without adding or removing blocks, so it records one entry holding a one-block run per heading, undone in reverse order. Such an entry never merges.

1.8 `Change` in src/types.d.ts and `UndoManagerData` in src/web/scripts/editor/types.js change to the new entry and marker kinds.

### 2. Node lookup by id

2.1 `SyntaxTree` keeps a map from id to node. It is filled for the whole tree when a document is loaded and when the source view's text is parsed back (`updateUsing`), and for a region's blocks when the region closes, after the ids noted in 1.1 are taken out. The attachments made outside an edit register their nodes too: `promotePhantomParagraph`, `rewriteImagePaths`, undo and redo.

2.2 `findNodeById(id)`: a hit is checked by climbing the node's parents, each holding the node below it among its children; a node that fails is taken out of the map and the lookup gives null. Only an id the map never held falls back to today's walk, which registers what it finds.

2.3 `getPathToCursor` and `getPathToNode` climb the node's parents instead of searching from the top. The tests at test/unit/parser/syntax-tree.test.js:681 and test/integration/app-functionality/app/session-save.spec.js pin their results.

2.4 `getNodesInRange` walks in document order from the start node to the end node instead of scanning from the top.
### 3. Element lookup by id

3.1 The writing renderer keeps, per editor container, a map from node id to the element rendered for it (`data-node-id` and `data-html-block-id`), set where elements are created, replaced or removed. `updateElement` keeps old inline elements and gives them new ids, so after an update the map's entries for that block are refreshed by looking inside that block's element only. A full render rebuilds the map.

3.2 `elementOf`, `placeCursor`, `resolveOffsetInDOM`, `scrollCaretIntoView`, `selectNode`, `selectNodeRange`, `toggleList`, `leaveView`, `restoreViewportAnchor`, `nearestWaitingMermaid`, `highlightSegment` and `enterSkippedDrawnBlock` use the map.

3.3 The renderer keeps a reference to the phantom paragraph element it creates; `promotePhantomParagraph`, `ensurePhantomParagraph` and `handleSelectionChange` use it instead of querying the container.

### 4. Rendering

4.1 Every edit passes render hints. A full render happens only on load and on a view switch; applying an entry or crossing a marker in the history renders with hints, which `replaceChangedChildren` gives where whole blocks are put in place. That covers Tab and Shift+Tab, wrapping a block in a quote and lifting it out, `replaceWithQuote`, merged quotes, collected style blocks and dropped images.

4.2 Quote structure changes move existing child elements: merging a quote into the quote before it appends the merged quote's child elements to that quote's element; lifting a block out of a quote moves the elements of the blocks after it into the new quote's element.

4.3 A block added as the first child of a container is put before the element of the block after it, or into the container's content element when it has no other children, instead of rendering the container again.

4.4 `watchMediaHeights` looks only at the elements a render created or replaced.

4.5 Lists: a list item's element carries its indent, whether it is ordered, and whether it is a checklist item, as data attributes. An updated item whose three values match its element keeps its shape, with no walk over the run. When items change shape, are added or are removed, the part of the run rendered again starts at the top-level item holding the first changed item and ends at the top-level item holding the last affected item; the affected items are the changed ones and the items after them up to the first item indented no deeper than the shallowest indent involved, before or after the change. The new top-level items replace the old ones inside the existing list element. The whole run is rendered again only when its top-level list elements change: a top-level item changing between ordered and unordered, or a run splitting or joining.

### 5. Render notifications: table of contents and search

5.1 `editor:renderComplete` carries the render's hints, or none for a full render.

5.2 The table of contents drops its MutationObserver and listens to `editor:renderComplete`. It keeps its headings in an array in document order, with a map from id to entry. For each hinted node, and each removed id, it checks whether it is or was an h1 to h4, or a container holding one. A heading whose text changed updates its one link. A heading added, removed or changed in level is placed by walking back in document order from it to the heading before it, so the cost is the section it is in; nesting and section numbers are then rebuilt from the heading array, at a cost of the number of headings. A full render rebuilds the table of contents as today.

5.3 The active heading on scroll: a binary search by position over the container's top-level elements finds the first visible one in O(log n) rect reads; the visible ones are read in order, and each is assigned to the last heading whose element starts above it, found by a binary search over the heading elements' positions. `buildNodeToHeadingMap` and `nodeToHeadingId` are removed. One difference from today: a heading inside a collapsed details block has no position, so the blocks after that details block count for the heading before it.

5.4 The search bar keeps its matches per block. On `editor:renderComplete` it searches only the hinted blocks again and applies only their highlights again; with the bar closed and no highlights in the document it does nothing. This also brings matches up to date after an edit, which they are not today.

### 6. Selection

6.1 `SelectionManager.updateFromDOM` stops computing line and column (no `innerText`, no text walk) and takes the current node from the tree cursor; it no longer uses `findNodeAtPosition`. The `editor:selectionchange` event keeps its `node` detail.

6.2 The toolbar computes the selected parts once per update and checks every format button against them.

6.3 `enterSkippedDrawnBlock` walks the elements from the block the arrow key started in toward the caret's block, instead of querying the container.

6.4 `updateActiveBlock` and `resolveBlockId` use the node map.

### 7. App and session

7.1 `setUnsavedChanges` does nothing when the value stays the same.

7.2 `contentHash` and `cursorOffset` are removed: from `notifyOpenFiles`, `saveCurrentState` and the per-tab document state in src/web/scripts/app.js, from src/types.d.ts, from `persisted_open_file` and its comment in src/tauri/ipc_handler.rs, and from the settings seeded by test/integration/app-functionality/app/reload.spec.js. src/web/scripts/editor/crc32.js, its import in app.js and test/unit/editor/crc32.test.js are removed with them. `cursorPath` and `tocHeadingPath` come from 2.3.

### 8. Ctrl+A

8.1 Each press computes only the level it selects. The section level walks from the node back to the heading before it and forward to the heading after it, so its cost is the section. The document level takes the first and the last leaf.

### 9. Other

9.1 `viewportAnchor` finds the block in the middle of the viewport with `document.elementFromPoint` and climbs to the nearest element with a node id.

9.2 `audioAt` uses `document.elementsFromPoint`.

9.3 Media heights: each noted height keeps the scroll offset it was noted at. When `keepViewInPlace` looks at a block whose height was noted at another scroll offset, it notes its height again without moving the view; the scroll listener no longer queries the container.

### 10. Source view

10.1 The source view records entries of kind `text`: a one-hunk diff, `{ start, removed, inserted, caret }`. For most input types it comes from the `beforeinput` event (input type, data, and the selection before the edit) and the selection after it, without reading the whole `textarea.value`. For input types whose change cannot be told from those (`historyUndo`, `historyRedo`, `insertReplacementText`, `insertFromDrop`, and any other), the text is read at `beforeinput` and again after the input, and the two are compared from both ends to find the changed run; the entry is still a diff, and no entry holds the whole text. Within `batchTimeout`, a new `text` entry merges into the `text` entry on top as one hunk spanning both, with the text between them taken from the textarea. Undo and redo apply a `text` entry with `setRangeText`.

10.2 `fitTextarea` no longer sets the height to `auto` on every keystroke: it grows the textarea when `scrollHeight` exceeds its height, and checks for shrinking only after a deletion. It only runs on webviews without `field-sizing`; on Windows (WebView2) it returns at once, so this can only be checked on Linux or macOS.

## Steps

### Step 1: the locality spec, which is the measurement

- [ ] Create test/integration/user-interaction/interaction/edit-locality.spec.js.
- [ ] In it, generate two documents with the same structure, one ten times the size of the other: headings every 20 blocks, paragraphs with inline formatting, a long list with nested items, quotes, a details block with a heading in it, a code block, a math block, a table, an inline image and an audio element.
- [ ] Count, in the page, by wrapping them as `countDrawnMermaidRenders` (test/integration/test-utils.js:1190) wraps a renderer method: calls of `SyntaxTree.prototype.toMarkdown`, `SyntaxNode.prototype.toMarkdown`, `SyntaxTree.prototype.findNodeByIdRecursive`, `SyntaxNode.prototype.isContainer`, `TableOfContents.prototype.headingLevel`, `WritingRenderer.prototype.fullRender` and `WritingRenderer.prototype.renderNode`; the items passed to `SyntaxNode.listLayout`; calls of `querySelector` and `querySelectorAll` on the editor container; reads of the container's `innerText`; calls of `getBoundingClientRect`; reads of a textarea's `value`; calls of the bridge's `setUnsavedChanges`. Each count is kept per calling editor function, taken from the stack trace. The counts include work deferred by up to 600 ms (the 500 ms selection debounce and the next frame).
- [ ] Add a helper that runs an operation on both documents, with the caret near the end, and gives the counts per counter and calling function for each.
- [ ] Add the overall case: for typing a character, typing in a heading, Backspace, Delete, Enter, Tab and Shift+Tab in a list, Enter in a list, typing `> ` at the start of a paragraph, pasting several lines, cutting, copying, undo, redo, an arrow key move, a click, drag-selecting, the first Ctrl+A, Bold on a selection and typing in the style editor, every count is the same for both documents; for scrolling a page, the larger document's counts exceed the smaller one's by no more than the extra steps of the binary searches of design 5.3. Write it as expected to fail (`test.fail`); step 12 makes it a normal test.
- [ ] On the user's go-ahead, run it, and report the counts per operation, counter, calling function and document size.

### Step 2: node map and paths by parent chain (design 2)

- [ ] Add to test/unit/parser/syntax-tree.test.js: the node map after splices, removals and rebuilt inline children; null for a removed node's id; `getPathToCursor` and `getPathToNode` read no node before the one they look for, checked with nodes whose `children` count their reads.
- [ ] Add locality cases: a caret move, a click and copying make no `findNodeByIdRecursive` call; copying two blocks calls `isContainer` from `getNodesInRange` as often for both documents.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Give `SyntaxTree` a map from id to node, filled for the whole tree when a document is loaded and in `updateUsing`.
- [ ] Make `findNodeById` check a hit by climbing the node's parents, take a node that fails out of the map and give null, and walk only for an id the map never held, registering what the walk finds. Until step 6 closes regions, a new node is registered by that walk on its first lookup.
- [ ] Register the nodes that `promotePhantomParagraph` and `rewriteImagePaths` attach.
- [ ] Make `getPathToCursor` and `getPathToNode` climb the node's parents.
- [ ] Make `getNodesInRange` walk in document order from the start node to the end node.
- [ ] On the user's go-ahead, run the named tests: test/unit/parser/syntax-tree.test.js, this step's locality cases, session-save.spec.js.

### Step 3: element map and phantom paragraph (design 3)

- [ ] Add locality cases: typing a character, Enter, a caret move and a click make no container query from `elementOf`, `placeCursor`, `resolveOffsetInDOM`, `scrollCaretIntoView`, `promotePhantomParagraph`, `ensurePhantomParagraph` or `handleSelectionChange`; the first and second Ctrl+A make none from `selectNode` or `selectNodeRange`.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Give the writing renderer a map, per editor container, from node id to the element rendered for it: set where elements are created, replaced or removed, refreshed inside a block's element after `updateElement`, and rebuilt by a full render.
- [ ] Use the map in `elementOf`, `placeCursor`, `resolveOffsetInDOM`, `scrollCaretIntoView`, `selectNode`, `selectNodeRange`, `toggleList`, `leaveView`, `restoreViewportAnchor`, `nearestWaitingMermaid`, `highlightSegment` and `enterSkippedDrawnBlock`.
- [ ] Keep the phantom paragraph element as a reference, and use it in `promotePhantomParagraph`, `ensurePhantomParagraph` and `handleSelectionChange`.
- [ ] On the user's go-ahead, run the named tests: this step's locality cases, first-draw.spec.js, cursor-sync.spec.js, app/editor.spec.js.

### Step 4: selection, toolbar and arrow keys (design 6)

- [ ] Add locality cases: a caret move, a click and drag-selecting read the container's `innerText` no times; the toolbar's update after selecting two blocks calls `isContainer` as often for both documents; an arrow key move past the math block makes no container query from `enterSkippedDrawnBlock`.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Make `SelectionManager.updateFromDOM` take the current node from the tree cursor, with no line, column, `innerText` or text walk.
- [ ] Remove what that leaves unused: `getPositionInContent`, `getTextOffset`, `getSelection` and `currentSelection` in src/web/scripts/editor/managers/selection-manager.js, `currentSelection` in src/web/scripts/editor/types.js, `SelectionState` in src/types.d.ts, the `selection` detail of `editor:selectionchange`, and `SyntaxTree.findNodeAtPosition` with its tests at test/unit/parser/syntax-tree.test.js:437.
- [ ] Make the toolbar compute the selected parts once per update and check every format button against them.
- [ ] Make `enterSkippedDrawnBlock` walk the elements from the block the arrow key started in toward the caret's block.
- [ ] On the user's go-ahead, run the named tests: this step's locality cases, toolbar-active.spec.js, cursor-sync.spec.js, select-all.spec.js, test/unit/parser/syntax-tree.test.js.

### Step 5: app and session (design 7)

- [ ] Add locality cases: a second edit makes no call of the bridge's `setUnsavedChanges`; typing a character and a caret move make no `SyntaxTree.prototype.toMarkdown` call from `notifyOpenFiles`, and call `SyntaxNode.prototype.toMarkdown` from it as often for both documents.
- [ ] Take `contentHash` and `cursorOffset` out of the settings seeded by test/integration/app-functionality/app/reload.spec.js.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Make `setUnsavedChanges` return when the value does not change.
- [ ] Remove `contentHash` and `cursorOffset` from `notifyOpenFiles`, `saveCurrentState` and the per-tab document state in src/web/scripts/app.js, with the `crc32` and `cursorToAbsoluteOffset` imports there.
- [ ] Remove them from src/types.d.ts.
- [ ] Remove them from `persisted_open_file` and its comment in src/tauri/ipc_handler.rs.
- [ ] Remove src/web/scripts/editor/crc32.js and test/unit/editor/crc32.test.js.
- [ ] On the user's go-ahead, run the named tests: this step's locality cases, session-save.spec.js, reload.spec.js, tab-switching.spec.js, tab-labels.spec.js, and the Rust tests with `scripts\test.bat rust`.

### Step 6: history of block runs in the writing view (design 1, without `text` entries and `leave` markers)

- [ ] Create test/integration/user-interaction/interaction/history-regions.spec.js, with a fixture holding quotes, lists, details blocks and a style block.
- [ ] In it, add one case per edit operation converted in this step: read the whole document's markdown before and after the operation, undo and compare with the markdown before, then redo and compare with the markdown after.
- [ ] Add the batching cases: typing, Enter and typing again within the batch time undo in one step, and so do edits at two places within the batch time, also when one is inside a container and the other is not.
- [ ] Add the cross-view cases: an edit in the writing view, a switch to the source view, an edit there and a switch back, then undo of both and redo of both, in each view, also with source text holding three blank lines in a row. Each time, the whole markdown, and in the source view the textarea's text, is compared with what it was at that point.
- [ ] After each operation, compare the node map (design 2) with a full walk of the tree.
- [ ] Rewrite the `UndoManager` tests in test/unit/editor/undo-manager.test.js: `blocks` entries applied to a `SyntaxTree` restore exactly (markdown, `noBlankLineBefore`, `lineIndent`, attributes), at the top level and in nested sibling lists; the merging rules of design 1.6; `document` entries; crossing `enter` markers.
- [ ] Add unit tests for the region-only normalisation: style blocks collected from a run of blocks put their CSS before or after the style element's as `collectStyles` does; adjacent quotes merged across a run's edges.
- [ ] Add locality cases: typing a character, Backspace, Delete, Enter, pasting several lines, cutting, undo and redo make no `SyntaxTree.prototype.toMarkdown` call and no `findNodeByIdRecursive` call, and call `SyntaxNode.prototype.toMarkdown` and `isContainer` from the edit and history code as often for both documents.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Make `SyntaxNode.clone()` stop tokenizing inline content in the constructor.
- [ ] Add edit regions: `editor.beginEdit()` and `region.include(node)` (design 1.1).
- [ ] Add `region.close(hints)` (design 1.3): normalising the region only, the run's length after the edit, comparing before and after with the style CSS, the caret's offset into the run's markdown, the node map update, and rendering with the hints.
- [ ] Add `blocks` entries with undo and redo (design 1.4), and the Restructure Headings entry of one-block runs (design 1.7).
- [ ] Add batching of `blocks` entries (design 1.6).
- [ ] Make the source view's entries `document` entries, push an `enter` marker when one follows a `blocks` entry, and cross `enter` markers (design 1.5).
- [ ] Change `Change` in src/types.d.ts and `UndoManagerData` in src/web/scripts/editor/types.js to the entry and marker kinds of this step.
- [ ] Convert every path of src/web/scripts/editor/edit-operations/insert.js: table cell, code and math blocks, several lines, quote at the start, `replaceWithQuote`, one line.
- [ ] Convert every path of src/web/scripts/editor/edit-operations/backspace.js: selection, table cell, code and math blocks, `replaceWithQuote`, empty block above, demoting, lifting out of a quote, joining the last block of a container before it, joining the block before it.
- [ ] Convert every path of src/web/scripts/editor/edit-operations/delete.js: selection, table cell, code and math blocks, `replaceWithQuote`, removing an empty block, joining the first block of a container after it with its emptied quotes and details block, joining the block after it.
- [ ] Convert every path of src/web/scripts/editor/edit-operations/enter.js: selection, code fence, math block, newline in code and math blocks, leaving and splitting a list item, paragraph above a heading, lifting out of a quote, splitting.
- [ ] Convert every path of src/web/scripts/editor/edit-operations/tab.js: several blocks, indent and undent with sub-items, tab character in code blocks.
- [ ] Convert `cleanupEmptyNodeAfterDelete` and `replaceWithQuote` in src/web/scripts/editor/edit-operations/index.js.
- [ ] Convert `deleteSelectedRange` in src/web/scripts/editor/range-operations.js.
- [ ] Convert `handleCut` in src/web/scripts/editor/handlers/clipboard-handler.js.
- [ ] Convert `deleteByCut` in src/web/scripts/editor/handlers/input-handler.js.
- [ ] Convert `handleDrop` with `insertDroppedImage`, and `openCodeLanguageModal`, in src/web/scripts/editor/handlers/event-handler.js.
- [ ] Convert `insertOrUpdateTable`, `changeElementType`, `toggleList`, `applyFormat`, `restructureHeadings`, `undo`, `redo`, and the callers of `insertBlocks`, `replaceBlock`, `wrapInQuote`, `liftOutOfQuote` and `removeEmptyQuotes`, in src/web/scripts/editor/index.js.
- [ ] Convert the checklist toggle in src/web/scripts/editor/renderers/writing/lists.js.
- [ ] Convert `insertOrUpdateLink` in src/web/scripts/editor/formatters/tree-formatter.js.
- [ ] Convert inserting and replacing an image in src/web/scripts/editor/content-types/image/image-helper.js.
- [ ] Convert editing a link in src/web/scripts/editor/content-types/link/link-helper.js.
- [ ] Convert the three sites in src/web/scripts/editor/content-types/media/media-helper.js.
- [ ] Convert the new row on Tab in the last cell in src/web/scripts/editor/content-types/table/table-manager.js.
- [ ] Remove what this leaves unused: `recordAndRender` and `caretOffset` in src/web/scripts/editor/index.js.
- [ ] On the user's go-ahead, run the named tests: history-regions.spec.js, test/unit/editor/undo-manager.test.js, the normalisation unit tests, this step's locality cases, source-hotkeys.spec.js, source-roundtrip.spec.js, edit-style-button.spec.js, paste.spec.js.

### Step 7: source-view diffs and `leave` markers (design 1.5 and 10.1)

- [ ] Add to history-regions.spec.js: a writing-view edit made after redoing source-view edits in the writing view; a source-view edit made after undoing back into writing-view edits in the source view; entering the source view after undoing source-view edits in the writing view shows the text as it was typed; every cross-view case of step 6 again, with three blank lines in a row.
- [ ] Add to test/unit/editor/undo-manager.test.js: `text` entries applied to a string, and merged; crossing `leave` markers.
- [ ] Add locality cases: typing a character in the source view reads the textarea's `value` no times, and the entry it records is the same size for both documents.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Make the input listener in src/web/scripts/editor/renderers/source/index.js record `text` entries (design 10.1): from `beforeinput`, by comparison from both ends for the other input types, with merging, applied with `setRangeText`.
- [ ] Add `leave` markers and the source text the writing view keeps (design 1.5): pushing them, crossing them, entering the source view with the kept text, and applying a `text` entry in the writing view and a `blocks` entry in the source view.
- [ ] Remove the `document` entry kind of step 6, and change `Change` in src/types.d.ts and `UndoManagerData` in src/web/scripts/editor/types.js to match.
- [ ] Remove what this leaves unused: `showFromHistory` and `cursorAtOffset` in src/web/scripts/editor/index.js, and `showContent` and `lastValue` in src/web/scripts/editor/renderers/source/index.js.
- [ ] On the user's go-ahead, run the named tests: history-regions.spec.js, test/unit/editor/undo-manager.test.js, this step's locality cases, source-hotkeys.spec.js, source-roundtrip.spec.js, source-reparse.spec.js, source-cursor-position.spec.js.

### Step 8: rendering (design 4)

- [ ] Add locality cases: Tab and Shift+Tab in a list, typing `> ` at the start of a paragraph, Enter on an empty paragraph in a quote, the Quote toolbar action and dropping an image make no `fullRender` call; Enter in a list and adding a block as the first child of the details block call `renderNode` as often for both documents; typing in a list item passes as many items to `listLayout` for both documents; typing a character makes no container query from `watchMediaHeights`.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Pass render hints from every edit, so that a full render happens only on load and on a view switch: Tab and Shift+Tab, wrapping in and lifting out of quotes, `replaceWithQuote`, merged quotes, collected style blocks, dropped images.
- [ ] Move existing child elements when a quote is merged into the quote before it, and when a block is lifted out of a quote (design 4.2).
- [ ] Put a block added as the first child of a container before the element of the block after it, or into the container's content element, instead of rendering the container again.
- [ ] Make `watchMediaHeights` look only at the elements a render created or replaced.
- [ ] Give list item elements their indent, ordered and checklist state as data attributes, and check an updated item's shape against them.
- [ ] Render again only the top-level list items from the one holding the first changed item to the one holding the last affected item (design 4.5), and the whole run only when its top-level list elements change.
- [ ] Remove what this leaves unused in src/web/scripts/editor/renderers/writing/lists.js: `listShapeUnchanged`, `computeListDepth`, `domListDepth`.
- [ ] On the user's go-ahead, run the named tests: this step's locality cases, toolbar/list.spec.js, toolbar/checklist.spec.js, blockquote-editing.spec.js, tab-key.spec.js, document/html-block.spec.js, the details specs, page-resize.spec.js, the mermaid specs.

### Step 9: table of contents (design 5.1 to 5.3)

- [ ] Add locality cases: typing a character, typing in a heading and Enter call `headingLevel` as often for both documents; scrolling a page reads rects from `updateActiveHeading` within the bound of the binary searches.
- [ ] Add cases to section-numbering.spec.js: adding a heading by typing `## `, removing one, and changing a heading's level leave the table of contents and its section numbers as a full rebuild makes them.
- [ ] Add a case to test/browser/toc-highlight.spec.js: with the details block collapsed, the blocks after it count for the heading before it (design 5.3).
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Give `editor:renderComplete` the render's hints from `renderNodes`, and none from `fullRender`.
- [ ] Keep the headings in an array in document order, with a map from id to entry, built by a full rebuild.
- [ ] Replace the MutationObserver with a listener for `editor:renderComplete` that looks only at the hinted and removed nodes: one link updated for a text change; an added, removed or re-levelled heading placed by walking back to the heading before it, then nesting and section numbers rebuilt from the array; a full rebuild after a full render.
- [ ] Find the active heading with the binary searches of design 5.3.
- [ ] Make `reobserve` show the saved outline of the container switched to, without an observer.
- [ ] Remove what this leaves unused in src/web/scripts/utility/toc/toc.js and src/web/scripts/editor/types.js: `refreshChangedHeadings`, `buildNodeToHeadingMap`, `nodeToHeadingId` (also in the saved outlines), `nodesChanged`, and the observer with the container it observes.
- [ ] On the user's go-ahead, run the named tests: this step's locality cases, test/browser/toc-highlight.spec.js, test/browser/toc-scroll.spec.js, section-numbering.spec.js, restructure-headings.spec.js, style-injection-toc.spec.js.

### Step 10: search bar (design 5.4)

- [ ] Add locality cases: typing a character with the search bar closed makes no container query from `clearHighlights`; with it open, it calls `highlightSegment` as often for both documents.
- [ ] Add cases to app/search.spec.js: with the bar open, a match typed into a block is counted and highlighted, and a match an edit removes loses its highlight.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Keep the matches per block, found by searching each block's text.
- [ ] On `editor:renderComplete`, search only the hinted blocks again and apply only their highlights again; do nothing while the bar is closed and no highlight is in the document.
- [ ] Remove what this leaves unused in src/web/scripts/utility/search/search-bar.js and src/web/scripts/editor/types.js: `offsetMap`, `documentText`, and the code only they use.
- [ ] On the user's go-ahead, run the named tests: this step's locality cases, app/search.spec.js.

### Step 11: Ctrl+A (design 8)

- [ ] Add locality cases: the first press of Ctrl+A, and the press that selects the section, call `isContainer` as often for both documents.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Make `selectionLevels` compute only the level the press selects.
- [ ] Find the section level by walking from the node back to the heading before it and forward to the heading after it.
- [ ] Take the document level from the first and the last leaf.
- [ ] On the user's go-ahead, run the named tests: this step's locality cases, select-all.spec.js.

### Step 12: style editor anchor, audio clicks and media heights (design 9)

- [ ] Add locality cases: typing in the style editor reads rects from `viewportAnchor` as often for both documents; a click reads rects from `audioAt` as often for both documents; scrolling a page makes no container query from the writing renderer's scroll listener.
- [ ] On the user's go-ahead, run the new tests and see them fail.
- [ ] Make `viewportAnchor` use `document.elementFromPoint`.
- [ ] Make `audioAt` use `document.elementsFromPoint`.
- [ ] Note each media block's height with the scroll offset it was noted at, and note it again in `keepViewInPlace` when that offset differs, without moving the view.
- [ ] Remove `noteMediaHeights`, the shared `notedScrollTop`, and the scroll listener that calls `noteMediaHeights`.
- [ ] Make the overall locality case of step 1 a normal test.
- [ ] On the user's go-ahead, run the named tests: the whole of edit-locality.spec.js, edit-style-button.spec.js, toolbar/media.spec.js, page-resize.spec.js, mermaid-loaded-document.spec.js.

### Step 13: `fitTextarea` (design 10.2)

- [ ] Add a locality case: typing a character in the source view does not set the textarea's height.
- [ ] On Linux or macOS, on the user's go-ahead, run it and see it fail.
- [ ] Grow the textarea when `scrollHeight` exceeds its height, and check for shrinking only after a deletion.
- [ ] On Linux or macOS, on the user's go-ahead, run the named tests: this step's locality case, source-caret-in-view.spec.js, source-hotkeys.spec.js.

### Step 14: full suite

- [ ] On the user's go-ahead, run `scripts\test.bat` and have every test pass.

### Step 15: build

- [ ] Ask, then run `scripts\build.bat` and have it succeed.

### Step 16: documentation

- [ ] Find what README.md and the files in docs/ say that the change made wrong, and update it.
