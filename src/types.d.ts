/**
 * Global type declarations for the markdown editor.
 */

/**
 * View mode of the editor.
 */
type ViewMode = 'source' | 'writing';

/**
 * Tree-based cursor position mapped to syntax tree coordinates.
 */
interface TreeCursor {
    /** The ID of the node the cursor is in.  When inside an inline formatting
     *  element (bold, italic, etc.), this is the inline child node's ID. */
    nodeId: string;
    /** The ID of the enclosing block-level node (paragraph, heading, list-item,
     *  etc.).  When absent, nodeId is itself the block node. */
    blockNodeId?: string;
    /** Character offset within the block node's raw content string (always
     *  relative to the block, not the inline). */
    offset: number;
    /** If set, cursor is on an html-block container's opening or closing tag
     *  line (source view only). */
    tagPart?: 'opening' | 'closing';
    /** Character offset within the syntax prefix (e.g. `- [ ] `, `## `).
     *  Used for source↔writing view cursor conversion.
     *  When set, `offset` is 0. */
    prefixOffset?: number;
    /** Row index for table cell editing (0 = header). */
    cellRow?: number;
    /** Column index for table cell editing. */
    cellCol?: number;
}

/**
 * A non-collapsed selection range mapped to tree coordinates.
 * Both endpoints are expressed as (nodeId, offset) pairs.
 */
interface TreeRange {
    /** The ID of the node the range starts in. */
    startNodeId: string;
    /** Character offset within the start node's content. */
    startOffset: number;
    /** The ID of the node the range ends in. */
    endNodeId: string;
    /** Character offset within the end node's content. */
    endOffset: number;
}

/**
 * Position of the table of contents sidebar.
 */
type TocPosition = 'left' | 'right';

/**
 * The edge of the document area the toolbar sits at.
 */
type ToolbarPosition = 'top' | 'right' | 'bottom' | 'left';

/**
 * A heading entry in the table of contents.
 */
interface TocHeading {
    /** The syntax-tree node ID. */
    id: string;
    /** Heading level: 1, 2, or 3. */
    level: number;
    /** Plain-text heading content. */
    text: string;
}

/**
 * A heading as the source view's markdown writes it.
 */
interface SourceHeading {
    /** Heading level, 1 to 6. */
    level: number;
    /** The heading's content, with each link in it replaced by its text. */
    text: string;
    /** The offset into the markdown of the line the heading is written on. */
    offset: number;
    /** The offset into the markdown of the heading's text on that line. */
    textOffset: number;
}

/**
 * Data passed between view-mode switch phases (leave → transition → enter).
 */
interface ViewSwitchData {
    /** Absolute character offset of the cursor in the markdown source. */
    absoluteCursorOffset: number | undefined;
    /** Pixel distance from the caret to the top of the scroll container. */
    savedCaretTop: number | undefined;
    /** Node ID used as a scroll anchor across the switch. */
    anchorNodeId: string | undefined;
    /** Pixel offset of the anchor node from the top of the scroll container. */
    savedOffsetFromTop: number | undefined;
}

/**
 * Data for a link insertion or edit.
 */
interface LinkData {
    /** The visible link text. */
    text: string;
    /** The link URL. */
    url: string;
}

/**
 * Data for an image insertion or edit.
 */
interface ImageData {
    /** Alt text for the image. */
    alt: string;
    /** Image file path or URL. */
    src: string;
    /** Optional link URL for linked images. */
    href: string;
    /** Optional inline CSS style string. */
    style: string;
    /** Optional space-separated CSS class names. */
    className: string;
    /** New filename for the image (empty string if unchanged). */
    rename: string;
}

/**
 * Data for setting a code block language tag.
 */
interface CodeLanguageData {
    /** The language identifier (e.g. "js", "python"). */
    language: string;
}

/**
 * Editor API exposed to the main process.
 */
interface EditorAPI {
    hasUnsavedChanges(): boolean;
    getContent(): string;
    setContent(content: string): void;
    getViewMode(): string;
    setViewMode(mode: string): void;
    setUnsavedChanges(hasChanges: boolean): void;
    placeCursorAtNode(nodeId: string, offset: number): void;
}

/**
 * The app's settings by name, one object shared by the bridge and every
 * component that draws with them.
 */
type AppSettings = Record<string, any>;

/**
 * The page-to-backend bridge that src/tauri/backend-bridge.js defines on
 * window.pageToBackendBridge.
 */
interface PageToBackendBridge {
    settings: AppSettings;
    toDisplayUrl(url: string): string;
    fromDisplayUrl(url: string): string;
    toFolderUrl(filePath: string): string | null;
    openUrl(url: string): Promise<void>;
    onMenuAction(callback: (action: string, ...args: any[]) => void): () => void;
    setUnsavedChanges(hasChanges: boolean): void;
    /** Reports the page's document to the backend: its file, whether it has unsaved changes, its view, and where it is at. */
    reportDocument(document: { filePath?: string; unsaved: boolean; viewMode: string; position: object | null }): Promise<void>;
    /** Tells the backend the page has done what the document menu action with the request number asked, with an answer or none. */
    answerDocumentRequest(request: number, answer?: unknown): Promise<void>;
    /** Reports the page's title to the backend, for the main window's title. */
    reportTitle(title: string): Promise<void>;
    /** Has the app's drawing window draw a mermaid diagram's source: the SVG, null for source mermaid cannot parse, or the error that kept it from drawing. */
    drawMermaid?(source: string): Promise<{ svg: string | null } | { error: string }>;
    saveFile(content: string): Promise<{ success: boolean; filePath?: string; message?: string }>;
    saveFileAs(content: string): Promise<{ success: boolean; filePath?: string; message?: string }>;
    exportHtml(html: string): Promise<{ success: boolean; filePath?: string; message?: string }>;
    /** Has the backend open a file by path; whether it could be read. */
    loadFilePath(filePath: string): Promise<{ success: boolean }>;
    /** Has the backend open the file a relative link names, or switch to it; whether either worked. */
    loadRelativeDocument(documentPath: string, href: string): Promise<{ success: boolean }>;
    newFile(): Promise<{ success: boolean }>;
    confirmDialog(options: { type?: string; title?: string; message: string; detail?: string; buttons?: string[]; defaultId?: number; cancelId?: number }): Promise<{ response: number }>;
    reload(): Promise<{ success: boolean }>;
    getRecentFiles(): Promise<{ success: boolean; files: string[] }>;
    getSettings(): Promise<{ success: boolean; settings: Record<string, any> }>;
    getSetting(key: string): Promise<{ success: boolean; value: any }>;
    setSetting(key: string, value: any): Promise<{ success: boolean }>;
    browseForImage(): Promise<{ success: boolean; filePath?: string }>;
    browseForMedia(kind: 'video' | 'audio'): Promise<{ success: boolean; filePath?: string }>;
    renameImage(src: string, newName: string, documentPath: string): Promise<{ success: boolean; newPath?: string; message?: string }>;
    pasteImage(documentPath: string, fileName: string, bytes: number[]): Promise<{ success: boolean; message?: string }>;
    pasteClipboardImage(documentPath: string, fileName: string): Promise<{ image: boolean; success: boolean; message?: string }>;
    deleteImage(src: string, documentPath: string): Promise<{ success: boolean; message?: string }>;
    toRelativeImagePath(imagePath: string, documentPath: string): Promise<string>;
    setWindowMinimum(width: number, height: number, viewportWidth: number, viewportHeight: number): Promise<void>;
    getPathForFile(file: File): string;
    executeAPICommand(command: string, params: object): Promise<any>;
    setWritingView(): Promise<{ success: boolean }>;
    changeElementType(elementType: string): Promise<{ success: boolean; message?: string }>;
    applyFormat(format: string): Promise<{ success: boolean; message?: string }>;
    undo(): Promise<{ success: boolean; message?: string }>;
    redo(): Promise<{ success: boolean; message?: string }>;
    openStyleEditor(css: string, id: number): Promise<void>;
    loadStyleEditor(css: string, id: number): Promise<void>;
    closeStyleEditor(): Promise<void>;
    /** Gives the backend the `src` of each script the page's document has: whether the settings allow scripts, whether a choice can be kept for the document, and what was chosen for each script, in order. */
    scriptPermissions(scripts: string[]): Promise<{ allowed: boolean; canKeep: boolean; choices: ScriptChoice[] }>;
    /** Gives the backend the user's choice for a script of the page's document; whether it was taken. */
    decideScript(src: string, choice: ScriptChoice): Promise<boolean>;
    /** Has the backend give the document a new page, without the scripts that ran in this one, with the document in it as it is. */
    scrubScripts(): Promise<void>;
    /** Has the user choose a script, a `.js` file. */
    browseForScript(): Promise<{ success: boolean; filePath?: string }>;
}

/**
 * What the user chose for a script of a document: to follow the app's
 * scripts setting, which is what a script has while nothing else was
 * chosen for it, never or always for the document, or not or allowed for
 * this time, until the app closes.
 */
type ScriptChoice = 'global' | 'never' | 'deny-once' | 'allow-once' | 'always';

/**
 * What one of the backend's document menu actions (`document:create`,
 * `document:open`, `document:show`, `document:close`) carries: the number
 * the page answers it with, the document's tab id, and for
 * `document:create` the view to start in, for `document:open` the file and
 * the cursor path to load it at.
 */
interface DocumentRequest {
    request: number;
    viewMode?: ViewMode | null;
    filePath?: string | null;
    content?: string;
    cursorPath?: number[] | null;
    tocHeadingPath?: number[] | null;
    search?: SearchBarState | null;
}

/** A search bar's state, which carries over to the document switched to. */
interface SearchBarState {
    open: boolean;
    text: string;
    regex: boolean;
    caseSensitive: boolean;
    position: { top: string; left: string; right: string };
    counter: string;
}

/**
 * One list item of a run of consecutive list items, as laid out by the
 * writing renderer.
 */
interface ListLayoutEntry {
    node: SyntaxNode;
    /** Nesting depth, counted from 1. */
    depth: number;
    ordered: boolean;
    /** Whether this item opens a new list element. */
    startsList: boolean;
}

/**
 * What writes, as HTML, the blocks of a syntax tree that are not written
 * as their source.
 */
interface HTMLSerializers {
    /** The HTML of a code block's content, highlighted. */
    code(source: string, language: string): string;
    /** The HTML of a math block. */
    math(latex: string): string;
    /** The HTML of the chart drawn from a mermaid code block's source. */
    chart(source: string): string;
    /** The HTML of a table of contents written in the document. */
    toc(): string;
}

/**
 * Node attributes for syntax tree nodes.
 */
interface NodeAttributes {
    /** Language for code blocks. */
    language?: string;
    /** Indentation level for list items. */
    indent?: number;
    /** Whether a list is ordered. */
    ordered?: boolean;
    /** URL for links and images. */
    url?: string;
    /** Title for links and images. */
    title?: string;
    /** Alt text for images. */
    alt?: string;
    /** Link URL for linked images or link nodes. */
    href?: string;
    /** Image source URL (for inline-image nodes). */
    src?: string;
    /** HTML tag name (for inline HTML element nodes). */
    tag?: string;
    /** HTML attributes (for inline HTML element nodes). */
    attrs?: Record<string, string>;
    /** Inline CSS style string for HTML images. */
    style?: string;
    /** Space-separated CSS class names for HTML images. */
    className?: string;
    /** HTML tag name for html-block nodes. */
    tagName?: string;
    /** Full opening tag line for html-block nodes. */
    openingTag?: string;
    /** Full closing tag line for html-block nodes. */
    closingTag?: string;
    /** Verbatim body for raw content tags (script, style, textarea). */
    rawContent?: string;
    /** Whether a checklist item is checked. */
    checked?: boolean;
    /** Whether this node represents bare text inside an HTML container. */
    bareText?: boolean;
    /** The HTML an HTML container holds before the markdown in it. */
    html?: string;
    /** Runtime-only toggle for fake details collapse state (not serialised). */
    detailsOpen?: boolean;
    /** Whether a heading has a `{:.no_toc}` line under it. */
    noToc?: boolean;
}

/**
 * Result of a word count operation.
 */
interface WordCountResult {
    /** Total word count. */
    total: number;
    /** Word count excluding code blocks and inline code. */
    excludingCode: number;
}

/**
 * Configuration for a toolbar button.
 */
interface ButtonConfig {
    /** Button identifier. */
    id: string;
    /** Display label. */
    label: string;
    /** Icon or symbol. */
    icon: string;
    /** Action to perform. */
    action: string;
    /** Element types this button applies to. */
    applicableTo?: string[];
    /** Keyboard shortcut in platform-agnostic notation (e.g. "Mod+B"). */
    shortcut?: string;
}

/**
 * Information about a file tab.
 */
interface TabInfo {
    /** Unique identifier for the tab. */
    id: string;
    /** Display label (filename). */
    label: string;
    /** Full file path, or undefined for untitled. */
    filePath?: string;
    /** Whether the tab has unsaved changes. */
    modified: boolean;
    /** Whether the tab is currently active. */
    active: boolean;
}

/**
 * A search match in the document text.
 */
interface SearchMatch {
    /** Start offset in the full document string. */
    docStart: number;
    /** End offset in the full document string. */
    docEnd: number;
}

/**
 * A segment of a search match within a single node.
 */
interface NodeSegment {
    /** Node ID. */
    nodeId: string;
    /** Start within the node's text. */
    startOffset: number;
    /** End within the node's text. */
    endOffset: number;
}

/**
 * Maps a node's text to its position in the flat document string.
 */
interface OffsetMapEntry {
    /** Node ID. */
    nodeId: string;
    /** Where this node's text begins in the flat document. */
    docStart: number;
    /** Where this node's text ends in the flat document. */
    docEnd: number;
    /** The node's text (markdown or bare). */
    text: string;
}

/**
 * Token type produced by the syntax highlighter.
 */
type TokenType = 'keyword' | 'string' | 'comment' | 'number' | 'operator'
    | 'punctuation' | 'function' | 'type' | 'constant'
    | 'attribute' | 'tag' | 'text';

/**
 * Per-language definition for the syntax highlighter.
 */
interface LangDef {
    /** Comment patterns. */
    comments: RegExp[];
    /** String literal patterns. */
    strings: RegExp[];
    /** Reserved keywords. */
    keywords: Set<string>;
    /** Type names. */
    types: Set<string>;
    /** Built-in constants. */
    constants: Set<string>;
    /** Extra pattern to try before the generic identifier rule. */
    extraBefore?: RegExp;
    /** Token type for extraBefore matches. */
    extraBeforeType?: TokenType;
    /** Whether keywords/types/constants are case-insensitive. */
    caseInsensitive?: boolean;
    /** Custom tokeniser function. */
    tokenise?: (code: string, lang: LangDef) => Array<{ type: TokenType, text: string }>;
}

/**
 * State of the text selection in the editor.
 */
interface SelectionState {
    /** Start line (0-based). */
    startLine: number;
    /** Start column (0-based). */
    startColumn: number;
    /** End line (0-based). */
    endLine: number;
    /** End column (0-based). */
    endColumn: number;
    /** Whether the selection is collapsed (cursor only). */
    isCollapsed: boolean;
}

/**
 * A single undo/redo entry.
 */
interface Change {
    /** The type of change. */
    type: string;
    /** The content before the change. */
    before: string;
    /** The content after the change. */
    after: string;
    /** The caret's offset into `after` when the change was recorded. */
    caret?: number;
    /** When the change occurred. */
    timestamp: number;
}

/**
 * Configuration for a keyboard shortcut.
 */
interface ShortcutConfig {
    /** The key, as `isShortcut` takes it. */
    key: string;
    /** Whether Ctrl, or Cmd on macOS, is held. */
    ctrl?: boolean;
    /** Whether Shift is held. */
    shift?: boolean;
    /** Whether Alt is held. */
    alt?: boolean;
    /** The action to perform. */
    action: string;
}

/**
 * Data for a table insertion or edit.
 */
interface TableData {
    /** Number of body rows (not counting the header). */
    rows: number;
    /** Number of columns. */
    columns: number;
    /** 2-D array [row][col] including the header row. */
    cells: string[][];
}

/**
 * Token type for the DFA character-level tokenizer.
 */
type DFATokenType = 'TEXT' | 'NEWLINE' | 'HASH' | 'SPACE' | 'TAB' | 'GT' | 'DASH' | 'STAR'
    | 'UNDERSCORE' | 'TILDE' | 'BACKTICK' | 'PIPE' | 'BANG' | 'LBRACKET'
    | 'RBRACKET' | 'LPAREN' | 'RPAREN' | 'LT' | 'FSLASH' | 'DIGIT' | 'DOT'
    | 'PLUS' | 'COLON' | 'EOF';

/**
 * A single DFA token.
 */
interface DFAToken {
    /** Token type. */
    type: DFATokenType;
    /** The raw character(s). */
    value: string;
}

/**
 * Token type for inline markdown/HTML tokenization.
 */
type InlineTokenType = 'text' | 'bold-open' | 'bold-close' | 'italic-open' | 'italic-close'
    | 'bold-italic-open' | 'bold-italic-close'
    | 'strikethrough-open' | 'strikethrough-close' | 'code'
    | 'link-open' | 'link-close' | 'link-href'
    | 'image'
    | 'html-open' | 'html-close' | 'html-void' | 'html-entity';

/**
 * A single inline token.
 */
interface InlineToken {
    /** Token type. */
    type: InlineTokenType;
    /** The original source text of the token. */
    raw: string;
    /** Inner content (for code spans / text). */
    content?: string;
    /** HTML tag name (for html-open / html-close / html-void). */
    tag?: string;
    /** HTML attributes (for html-open / html-void). */
    attrs?: Record<string, string>;
    /** Link URL (for link-href). */
    href?: string;
    /** Alt text (for image tokens). */
    alt?: string;
    /** Image URL (for image tokens). */
    src?: string;
}

/**
 * An inline segment: either plain text, a code span, or a formatted
 * container with children.
 */
interface InlineSegment {
    /** Segment type. */
    type: 'text' | 'code' | 'image' | 'bold' | 'italic' | 'strikethrough' | 'link' | string;
    /** Plain text content (type === 'text'). */
    text?: string;
    /** Code content (type === 'code'). */
    content?: string;
    /** Link URL (type === 'link'). */
    href?: string;
    /** Alt text (type === 'image'). */
    alt?: string;
    /** Image URL (type === 'image'). */
    src?: string;
    /** HTML tag name (for html inline elements). */
    tag?: string;
    /** HTML attributes (for html inline elements). */
    attrs?: Record<string, string>;
    /** Child segments for containers. */
    children?: InlineSegment[];
}

/**
 * The main editor class.
 */
type Editor = import('./web/scripts/editor/index.js').Editor;

/**
 * A single node in the syntax tree.
 */
type SyntaxNode = import('./parser/syntax-node.js').SyntaxNode;

/**
 * The full parsed syntax tree.
 */
type SyntaxTree = import('./parser/syntax-tree.js').SyntaxTree;

/**
 * The editor toolbar.
 */
type Toolbar = import('./web/scripts/utility/toolbar/toolbar.js').Toolbar;

/**
 * Grouped editing operations (enter, backspace, delete, insert).
 */
type EditOperations = import('./web/scripts/editor/edit-operations/index.js').EditOperations;

/**
 * Modal dialog for image insertion/editing.
 */
type ImageModal = import('./web/scripts/editor/content-types/image/image-modal.js').ImageModal;

/**
 * View-mode-specific formatter.
 * The toolbar and editor delegate formatting operations to the formatter
 * returned by `editor.getFormatter()`, which varies by view mode.
 */
interface Formatter {
    /** Applies an inline format (bold, italic, strikethrough, code, subscript, superscript, link). */
    applyFormat(format: string): void;
    /** Changes the block type of the current element (heading1, paragraph, blockquote, code-block, etc.). */
    changeElementType(elementType: string): void;
    /** Toggles list formatting on the current node. */
    toggleList(kind: 'unordered' | 'ordered' | 'checklist'): Promise<void>;
    /** Inserts or updates an image at the cursor. */
    insertOrUpdateImage(
        alt: string,
        src: string,
        href: string,
        style?: string,
        className?: string,
    ): void;
    /** Inserts or updates a video or audio element at the cursor. */
    insertOrUpdateMedia(kind: 'video' | 'audio', data: Partial<ImageData>): void | Promise<void>;
    /** Inserts or updates a table at the cursor. */
    insertOrUpdateTable(tableData: TableData): void;
    /** Inserts a link at the cursor or replaces the selection with one. */
    insertOrUpdateLink?(text: string, url: string): void;
    /** Returns prefill data for the link modal (selected text or word under cursor). */
    getLinkPrefill?(): Partial<LinkData>;
    /** Saves the textarea cursor position before a modal steals focus (source only). */
    saveCursorPosition?(): void;
    /** Restores the previously saved cursor position (source only). */
    restoreCursorPosition?(): void;
}

interface Window {
    editorAPI?: EditorAPI;
    pageToBackendBridge: PageToBackendBridge;
    katex: { renderToString(tex: string, options?: { displayMode?: boolean }): string };
    mermaid: {
        initialize(config: { startOnLoad?: boolean }): void;
        render(id: string, text: string): Promise<{ svg: string }>;
    };
}
