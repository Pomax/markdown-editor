/**
 * @typedef {import('../../../parser/syntax-tree.js').SyntaxTree} SyntaxTree
 * @typedef {import('./handlers/clipboard-handler.js').ClipboardHandler} ClipboardHandler
 * @typedef {import('./handlers/input-handler.js').InputHandler} InputHandler
 * @typedef {import('./handlers/event-handler.js').EventHandler} EventHandler
 * @typedef {import('./managers/cursor-manager.js').CursorManager} CursorManager
 * @typedef {import('./managers/selection-manager.js').SelectionManager} SelectionManager
 * @typedef {import('./managers/undo-manager.js').UndoManager} UndoManager
 * @typedef {import('./edit-operations/index.js').EditOperations} EditOperations
 * @typedef {import('./range-operations.js').RangeOperations} RangeOperations
 * @typedef {import('./content-types/table/table-manager.js').TableManager} TableManager
 * @typedef {import('./content-types/image/image-helper.js').ImageHelper} ImageHelper
 * @typedef {import('./content-types/media/media-helper.js').MediaHelper} MediaHelper
 * @typedef {import('./content-types/link/link-helper.js').LinkHelper} LinkHelper
 * @typedef {import('./renderers/source/index.js').SourceRendererV2} SourceRendererV2
 * @typedef {import('./renderers/writing/index.js').WritingRenderer} WritingRenderer
 * @typedef {import('./formatters/tree-formatter.js').TreeFormatter} TreeFormatter
 * @typedef {import('./formatters/source-formatter.js').SourceFormatter} SourceFormatter
 * @typedef {import('./content-types/code-block/code-language/code-language-modal.js').CodeLanguageModal} CodeLanguageModal
 * @typedef {import('./content-types/link/link-modal.js').LinkModal} LinkModal
 * @typedef {import('./content-types/image/image-modal.js').ImageModal} ImageModal
 * @typedef {import('./content-types/table/table-modal.js').TableModal} TableModal
 * @typedef {import('../utility/toolbar/toolbar-button.js').ToolbarButton} ToolbarButton
 * @typedef {import('../utility/toolbar/toolbar.js').Toolbar} Toolbar
 * @typedef {import('../utility/style-editor/style-editor-window.js').StyleEditorWindow} StyleEditorWindow
 * @typedef {import('../utility/search/search-bar.js').SearchBar} SearchBar
 * @typedef {import('../utility/toc/toc.js').TableOfContents} TableOfContents
 * @typedef {import('../utility/tab-bar/tab-bar.js').TabBar} TabBar
 * @typedef {import('./handlers/menu-handler.js').MenuHandler} MenuHandler
 * @typedef {import('./handlers/keyboard-handler.js').KeyboardHandler} KeyboardHandler
 * @typedef {import('../presentation-layer.js').PresentationLayer} PresentationLayer
 */

/**
 * Object type annotation, so we can run type linting without
 * needing to pollute a constructor with a million fucking
 * type comments.
 */
export class EditorData {
  /** @type {HTMLElement} */
  container;
  /** @type {SyntaxTree} */
  syntaxTree;
  /** @type {WritingRenderer} */
  writingRenderer;
  /** @type {SourceRendererV2} */
  sourceRendererV2;
  /** @type {WritingRenderer|SourceRendererV2} */
  renderer;
  /** @type {TreeFormatter} */
  treeFormatter;
  /** @type {SourceFormatter} */
  sourceFormatter;
  /** @type {UndoManager} */
  undoManager;
  /** @type {SelectionManager} */
  selectionManager;
  /** @type {CursorManager} */
  cursorManager;
  /** @type {TableManager} */
  tableManager;
  /** @type {InputHandler} */
  inputHandler;
  /** @type {EditOperations} */
  editOperations;
  /** @type {RangeOperations} */
  rangeOperations;
  /** @type {ClipboardHandler} */
  clipboardHandler;
  /** @type {EventHandler} */
  eventHandler;
  /** @type {ImageHelper} */
  imageHelper;
  /** @type {MediaHelper} */
  mediaHelper;
  /** @type {LinkHelper} */
  linkHelper;
  /** @type {ViewMode} */
  viewMode = `writing`;
  /** @type {boolean} */
  hasUnsavedChanges = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  styleTimer;
  /** @type {boolean} */
  ensureLocalPaths = true;
  /** @type {boolean} */
  detailsClosed = false;
  /** @type {boolean} */
  redoWithShiftZ = true;
  /** @type {boolean} */
  isRendering = false;
  /** @type {boolean} */
  editorInteractionPending = false;
  /** @type {{ blockId: string | undefined, forward: boolean } | undefined} */
  arrowMove;
  /** @type {TreeRange | undefined} */
  treeRange;
  /** @type {string | undefined} */
  lastRenderedNodeId;
  /** @type {Record<string, EventListener>} */
  boundHandlers = {};
  /**
   * The editor's handlers on the document, each with its event type and
   * whether it captures.
   * @type {[string, EventListener, boolean][]}
   */
  documentHandlers = [];
  /** Whether the page shows the editor's document. */
  shown = true;
  /**
   * Takes the focus off the page when the space around it in its scroll
   * container is pressed.
   * @type {EventListener}
   */
  scrollerMouseDown = () => {};
}

export class SourceRendererV2Data {
  /** @type {Editor} */
  editor;
  /** @type {HTMLTextAreaElement} */
  textarea;
  /** @type {HTMLPreElement} */
  pre;
  /** @type {boolean} */
  mirrorDirty = false;
  /** @type {string} */
  originalMarkdown = ``;
  /** @type {string} */
  lastValue = ``;
}

export class EventHandlerData {
  /** @type {Editor} */
  editor;
  /** @type {HTMLAnchorElement | undefined} */
  mouseDownAnchor;
  /** @type {HTMLElement | undefined} */
  mouseDownLanguageTag;
  /** @type {CodeLanguageModal | undefined} */
  codeLanguageModal;
  /** @type {boolean} */
  blurredByModal = false;
  /** @type {boolean} */
  blurredByEditor = false;
  /** @type {boolean} */
  pointerIsDown = false;
  /** @type {boolean} */
  blurPending = false;
}

export class KeyboardHandlerData {
  /** @type {Editor} */
  editor;
  /** @type {ShortcutConfig[]} */
  shortcuts;
  /** @type {((event: KeyboardEvent) => void) | undefined} */
  keydownHandler;
}

export class MenuHandlerData {
  /** @type {Editor} */
  editor;
  /**
   * The app, for its Edit Style window and for what it does when the view
   * mode changes.
   * @type {{ styleEditor: StyleEditorWindow, setViewMode: (mode: string) => void }}
   */
  app;
  /** @type {function | undefined} */
  cleanupMenuListener;
}

export class InputHandlerData {
  /** @type {Editor} */
  editor;
}

export class ClipboardHandlerData {
  /** @type {Editor} */
  editor;
}

export class SelectionManagerData {
  /** @type {Editor} */
  editor;
  /** @type {SelectionState | undefined} */
  currentSelection;
  /** @type {SyntaxNode | undefined} */
  currentNode;
}

export class CursorManagerData {
  /** @type {Editor} */
  editor;
}

export class RangeOperationsData {
  /** @type {Editor} */
  editor;
  /** @type {number} */
  selectAllLevel = 0;
  /** @type {SyntaxNode | undefined} */
  selectAllNode = undefined;
}

export class TableManagerData {
  /** @type {Editor} */
  editor;
}

export class LinkHelperData {
  /** @type {Editor} */
  editor;
  /** @type {LinkModal} */
  linkModal;
}

export class ImageHelperData {
  /** @type {Editor} */
  editor;
  /** @type {ImageModal} */
  imageModal;
}

export class TreeFormatterData {
  /** @type {Editor} */
  editor;
}

export class SourceFormatterData {
  /** @type {SourceRendererV2} */
  renderer;
  /** @type {number} */
  savedSelectionStart = 0;
  /** @type {number} */
  savedSelectionEnd = 0;
}

export class EditOperationsData {
  /** @type {Editor} */
  editor;
}

export class ToolbarData {
  /** @type {HTMLElement} */
  documentArea;
  /** @type {Editor} */
  editor;
  /** @type {HTMLElement} */
  toolbarElement;
  /** @type {ToolbarButton[]} */
  buttons = [];
  /**
   * The observers that keep the document area's sizes of the toolbar and of
   * the scrollbar.
   * @type {ResizeObserver[]}
   */
  observers = [];
  /** @type {EventListener} */
  selectionHandler;
  /** @type {LinkModal} */
  linkModal;
  /** @type {TableModal} */
  tableModal;
  /** @type {ButtonConfig[]} */
  buttonConfigs;
}

export class ToolbarButtonData {
  /** @type {ButtonConfig} */
  config;
  /** @type {function(ButtonConfig): void} */
  onClick;
  /** @type {HTMLButtonElement} */
  element;
  /** @type {boolean} */
  isEnabled = true;
  /** @type {boolean} */
  isActive = false;
}

export class SearchBarData {
  /** @type {Editor} */
  editor;
  /** @type {HTMLElement} */
  container;
  /** @type {HTMLInputElement} */
  input;
  /** @type {HTMLElement} */
  matchCount;
  /** @type {boolean} */
  useRegex = false;
  /** @type {boolean} */
  caseSensitive = false;
  /** @type {boolean} */
  visible = false;
  /** @type {SearchMatch[]} */
  matches = [];
  /** @type {number} */
  currentIndex = -1;
  /** @type {OffsetMapEntry[]} */
  offsetMap = [];
  /** @type {string} */
  documentText = ``;
  /** @type {string} */
  searchViewMode;
  /** @type {number|undefined} */
  savedScrollTop = undefined;
  /** @type {((event: Event) => void) | undefined} */
  renderCompleteHandler;
}

export class TableOfContentsData {
  /** @type {HTMLElement} */
  container;
  /** @type {Editor} */
  editor;
  /** @type {boolean} */
  visible = true;
  /** @type {TocPosition} */
  position = `left`;
  /**
   * The widest the sidebar may be, in pixels, as things beside it allow.
   * @type {() => number}
   */
  widthLimit = () => Number.POSITIVE_INFINITY;
  /** @type {Map<string, string>} */
  nodeToHeadingId = new Map();
  /**
   * Whether the document changed, with its headings as they were, since
   * the heading each node is under was last worked out.
   * @type {boolean}
   */
  nodesChanged = false;
  /**
   * The headings the outline was built from, as JSON.
   * @type {string | undefined}
   */
  headings;
  /**
   * The page of the document the table of contents is of, which the
   * observer watches.
   * @type {HTMLElement | undefined}
   */
  observed;
  /** @type {((e: Event) => void) | undefined} */
  scrollHandler;
  /** @type {string | undefined} */
  lockedHeadingId;
  /** @type {boolean} */
  programmaticScroll = false;
}

export class TabBarData {
  /** @type {TabInfo[]} */
  tabs = [];
  /** @type {string} */
  activeTabId;
}

export class BaseModalData {
  /** @type {HTMLDialogElement | undefined} */
  dialog;
  /** @type {boolean} */
  built = false;
  /** @type {function(any=): void} */
  resolve = () => {};
  /** @type {HTMLElement | undefined} */
  previousFocus;
}

export class WordCountModalData {
  /** @type {HTMLDialogElement | undefined} */
  dialog;
  /** @type {boolean} */
  built = false;
}

export class PreferencesModalData {
  /** @type {HTMLDialogElement | undefined} */
  dialog;
  /** @type {boolean} */
  built = false;
  /** @type {boolean} */
  linkTopBottom = false;
  /** @type {boolean} */
  linkLeftRight = false;
  /** @type {boolean} */
  linkAll = false;
}

export class AppData {
  /** @type {StyleEditorWindow} */
  styleEditor;
  /** @type {MenuHandler} */
  menuHandler;
  /** @type {KeyboardHandler} */
  keyboardHandler;
  /** @type {SearchBar} */
  searchBar;
  /** @type {TabBar} */
  tabBar;
  /**
   * The presentation layer of each tab's document, by tab id.
   * @type {Map<string, PresentationLayer>}
   */
  layers = new Map();
  /**
   * The presentation layer that is shown: the active tab's document's.
   * @type {PresentationLayer | undefined}
   */
  shownLayer;
  /** @type {Promise<void>} */
  fileActions = Promise.resolve();
  /**
   * Watches each document's document area and button bar for the smallest
   * size the window may have.
   * @type {ResizeObserver | undefined}
   */
  windowMinimum;
  /** @type {number} */
  tabCounter = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  cursorDebounce;
  /** Whether the open files are to be sent once the page has been drawn. */
  notifyScheduled = false;
  /**
   * Whether the View menu chose to show the numbers of a numbering
   * setting, by setting key, which wins over the setting.
   * @type {Record<string, boolean>}
   */
  numberingChoices = {};
}

export class WritingRendererData {
  /** @type {Editor} */
  editor;
  /**
   * The diagram sources of mermaid blocks waiting for mermaid to draw them.
   * @type {Set<string>}
   */
  mermaidWaits = new Set();
  /** Whether the renderer is having mermaid draw the waiting diagrams. */
  drawingMermaid = false;
  /** When the last key was pressed, as `performance.now()` gives it. */
  lastKeyTime = Number.NEGATIVE_INFINITY;
  /**
   * Notes the time of a key press in `lastKeyTime`.
   * @type {EventListener}
   */
  noteKey = () => {};
  /**
   * The height each top-level block holding an image, video, audio or
   * iframe had when last measured.
   * @type {WeakMap<Element, number>}
   */
  mediaBlockHeights = new WeakMap();
  /** @type {ResizeObserver | undefined} */
  mediaResizes;
  /**
   * The editor containers whose media the renderer listens to.
   * @type {WeakSet<HTMLElement>}
   */
  watchedContainers = new WeakSet();
  /**
   * The scroll offset the view had when the heights in mediaBlockHeights
   * were noted, kept when the renderer scrolls the view to keep what is in
   * view in place.
   * @type {number | undefined}
   */
  notedScrollTop;
}

export class UndoManagerData {
  /** @type {Change[]} */
  undoStack = [];
  /** @type {Change[]} */
  redoStack = [];
  /** @type {number} */
  batchTimeout = 300;
  /** @type {number} */
  lastChangeTime = 0;
}
