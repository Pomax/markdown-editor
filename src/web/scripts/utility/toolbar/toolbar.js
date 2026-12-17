/**
 * @fileoverview Toolbar component for WYSIWYG editing.
 * Provides element-specific formatting buttons.
 */

import { LinkModal } from '../../editor/content-types/link/link-modal.js';
import { mediaData } from '../../editor/content-types/media/media-helper.js';
import { TableModal } from '../../editor/content-types/table/table-modal.js';
import { toolbarPosition } from '../preferences/preferences-modal.js';
import { StyleEditorWindow } from '../style-editor/style-editor-window.js';
import { ToolbarButton } from './toolbar-button.js';
import { ToolbarData } from '../../editor/types.js';

const { pageToBackendBridge } = window;

/**
 * Toolbar component for the markdown editor.
 */
export class Toolbar extends ToolbarData {
  /**
   * @param {HTMLElement} container - The toolbar container element
   * @param {HTMLElement} documentArea - The document area the toolbar is in
   * @param {Editor} editor - The editor instance
   * @param {AppSettings} [settings] - The app's settings, shared with the rest of the page
   */
  constructor(container, documentArea, editor, settings = {}) {
    super();
    this.container = container;
    this.documentArea = documentArea;
    this.editor = editor;
    this.settings = settings;
    this.buttonConfigs = this.getButtonConfigs();
  }

  /**
   * Puts the toolbar where the app's settings say: at its edge of the
   * document area, docked or floating, shown or hidden.
   */
  update() {
    this.setPosition(toolbarPosition(this.settings.toolbarPosition));
    this.setDocked(this.settings.toolbarDocked === true);
    if (this.settings.toolbarVisible === false) this.hide();
    else this.show();
  }

  /**
   * Gets the button configurations.
   * @returns {ButtonConfig[]}
   */
  getButtonConfigs() {
    return [
      // Block-level transformations
      {
        id: `heading1`,
        label: `Heading 1`,
        icon: `H1`,
        action: `changeType:heading1`,
        shortcut: `Mod+Alt+1`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `list-item`,
        ],
      },
      {
        id: `heading2`,
        label: `Heading 2`,
        icon: `H2`,
        action: `changeType:heading2`,
        shortcut: `Mod+Alt+2`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `list-item`,
        ],
      },
      {
        id: `heading3`,
        label: `Heading 3`,
        icon: `H3`,
        action: `changeType:heading3`,
        shortcut: `Mod+Alt+3`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `list-item`,
        ],
      },
      {
        id: `heading4`,
        label: `Heading 4`,
        icon: `H4`,
        action: `changeType:heading4`,
        shortcut: `Mod+Alt+4`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `list-item`,
        ],
      },
      {
        id: `paragraph`,
        label: `Paragraph`,
        icon: `¶`,
        action: `changeType:paragraph`,
        shortcut: `Mod+Alt+0`,
        applicableTo: [
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `blockquote`,
          `list-item`,
        ],
      },
      {
        id: `blockquote`,
        label: `Quote`,
        icon: `"`,
        action: `changeType:blockquote`,
        shortcut: `Mod+Shift+Q`,
        applicableTo: [`paragraph`, `heading1`, `heading2`, `heading3`, `list-item`],
      },
      {
        id: `code-block`,
        label: `Code Block`,
        icon: `</>`,
        action: `changeType:code-block`,
        shortcut: `Mod+Shift+C`,
        applicableTo: [`paragraph`, `list-item`],
      },
      {
        id: `math-block`,
        label: `Math Block`,
        icon: `∑`,
        action: `changeType:math-block`,
        shortcut: `Mod+Shift+M`,
        applicableTo: [`paragraph`, `list-item`],
      },
      {
        id: `image`,
        label: `Image`,
        icon: `🖼`,
        action: `image:insert`,
        shortcut: `Mod+Shift+I`,
        applicableTo: [`paragraph`, `list-item`],
      },
      {
        id: `video`,
        label: `Video`,
        icon: `▶`,
        action: `video:insert`,
        shortcut: `Mod+Shift+V`,
        applicableTo: [`paragraph`, `list-item`],
      },
      {
        id: `audio`,
        label: `Audio`,
        icon: `♪`,
        action: `audio:insert`,
        shortcut: `Mod+Shift+A`,
        applicableTo: [`paragraph`, `list-item`],
      },
      {
        id: `table`,
        label: `Table`,
        icon: `▦`,
        action: `table:insert`,
        shortcut: `Mod+Shift+T`,
        applicableTo: [`paragraph`, `table`, `list-item`],
      },
      {
        id: `unordered-list`,
        label: `Bullet List`,
        icon: `•`,
        action: `list:unordered`,
        shortcut: `Mod+Shift+B`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `blockquote`,
          `list-item`,
        ],
      },
      {
        id: `ordered-list`,
        label: `Numbered List`,
        icon: `1.`,
        action: `list:ordered`,
        shortcut: `Mod+Shift+N`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `blockquote`,
          `list-item`,
        ],
      },
      {
        id: `checklist`,
        label: `Checklist`,
        icon: `☑`,
        action: `list:checklist`,
        shortcut: `Mod+Shift+X`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `blockquote`,
          `list-item`,
        ],
      },
      {
        id: `separator1`,
        label: ``,
        icon: ``,
        action: `separator`,
      },
      // Inline formatting
      {
        id: `bold`,
        label: `Bold`,
        icon: `B`,
        action: `format:bold`,
        shortcut: `Mod+B`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `blockquote`,
          `list-item`,
        ],
      },
      {
        id: `italic`,
        label: `Italic`,
        icon: `I`,
        action: `format:italic`,
        shortcut: `Mod+I`,
        applicableTo: [
          `paragraph`,
          `heading1`,
          `heading2`,
          `heading3`,
          `heading4`,
          `heading5`,
          `heading6`,
          `blockquote`,
          `list-item`,
        ],
      },
      {
        id: `strikethrough`,
        label: `Strikethrough`,
        icon: `S̶`,
        action: `format:strikethrough`,
        shortcut: `Mod+Shift+-`,
        applicableTo: [`paragraph`, `heading1`, `heading2`, `heading3`, `blockquote`, `list-item`],
      },
      {
        id: `subscript`,
        label: `Subscript`,
        icon: `ₓ`,
        action: `format:subscript`,
        shortcut: `Mod+Shift+↓`,
        applicableTo: [`paragraph`, `heading1`, `heading2`, `heading3`, `blockquote`, `list-item`],
      },
      {
        id: `superscript`,
        label: `Superscript`,
        icon: `ˣ`,
        action: `format:superscript`,
        shortcut: `Mod+Shift+↑`,
        applicableTo: [`paragraph`, `heading1`, `heading2`, `heading3`, `blockquote`, `list-item`],
      },
      {
        id: `code`,
        label: `Inline Code`,
        icon: `\``,
        action: `format:code`,
        shortcut: `Mod+\``,
        applicableTo: [`paragraph`, `heading1`, `heading2`, `heading3`, `blockquote`, `list-item`],
      },
      {
        id: `link`,
        label: `Link`,
        icon: `🔗`,
        action: `link:insert`,
        shortcut: `Mod+K`,
        applicableTo: [`paragraph`, `heading1`, `heading2`, `heading3`, `blockquote`, `list-item`],
      },
    ];
  }

  /**
   * Initializes the toolbar.
   */
  initialize() {
    // File-button group (grid-area: left)
    this.createFileButtonGroup();

    // Edit Style button and view mode toggle (grid-area: right)
    const viewModeGroup = this.createViewModeToggle();
    viewModeGroup.prepend(this.createEditStyleButton());
    this.container.appendChild(viewModeGroup);

    // Toolbar, in the document area
    this.toolbarElement = document.createElement(`div`);
    this.toolbarElement.className = `toolbar`;
    this.toolbarElement.setAttribute(`role`, `toolbar`);
    this.toolbarElement.setAttribute(`aria-label`, `Formatting toolbar`);
    this.update();

    // Create buttons
    for (const config of this.buttonConfigs) {
      if (config.action === `separator`) {
        const separator = document.createElement(`div`);
        separator.className = `toolbar-separator`;
        this.toolbarElement.appendChild(separator);
      } else {
        const button = new ToolbarButton(config, this.handleButtonClick.bind(this));
        this.buttons.push(button);
        this.toolbarElement.appendChild(button.element);
      }
    }

    this.documentArea.appendChild(this.toolbarElement);
    this.trackScrollbarWidth();
    new ResizeObserver(() => this.updateSize()).observe(this.toolbarElement);
    this.updateSize();

    // Listen for selection changes on document so tab switches
    // (which swap editor.container) keep working.
    document.addEventListener(
      `editor:selectionchange`,
      /** @type {EventListener} */ (this.handleSelectionChange.bind(this)),
    );

    // Initial state
    this.updateButtonStates(undefined);
  }

  /**
   * View mode display labels.
   * @type {Record<string, string>}
   */
  static VIEW_MODE_LABELS = {
    writing: `Writing View`,
    source: `Source View`,
  };

  /**
   * The order in which modes cycle when the toggle button is clicked.
   * @type {ViewMode[]}
   */
  static VIEW_MODE_CYCLE = [`writing`, `source`];

  /**
   * The mode the toggle button switches to from a mode.
   * @param {string} mode
   * @returns {ViewMode}
   */
  static nextViewMode(mode) {
    const cycle = Toolbar.VIEW_MODE_CYCLE;
    return cycle[(cycle.indexOf(/** @type {ViewMode} */ (mode)) + 1) % cycle.length];
  }

  /**
   * The toggle button's text in a mode: the name of the mode it switches to.
   * @param {string} mode
   * @returns {string}
   */
  static viewModeToggleText(mode) {
    const next = Toolbar.nextViewMode(mode);
    return Toolbar.VIEW_MODE_LABELS[next] ?? next;
  }

  /**
   * File-button definitions: id, label, and click handler.
   * @type {{id: string, label: string, handler: () => void}[]}
   */
  static FILE_BUTTONS = [
    {
      id: `file-new`,
      label: `New File`,
      handler: () => document.dispatchEvent(new CustomEvent(`file:new`)),
    },
    {
      id: `file-open`,
      label: `Open File`,
      handler: async () => {
        if (!pageToBackendBridge) return;
        const result = await pageToBackendBridge.loadFile();
        if (result?.success && result.content !== undefined) {
          document.dispatchEvent(new CustomEvent(`file:loaded`, { detail: result }));
        }
      },
    },
    {
      id: `file-save`,
      label: `Save File`,
      handler: () => document.dispatchEvent(new CustomEvent(`file:save`)),
    },
  ];

  /**
   * Creates the file-button group and appends it to the container.
   * These buttons live in the grid "left" area.
   */
  createFileButtonGroup() {
    const group = document.createElement(`div`);
    group.className = `toolbar-file-group`;

    for (const def of Toolbar.FILE_BUTTONS) {
      const btn = new ToolbarButton({ id: def.id, label: def.label, icon: ``, action: `` }, () =>
        def.handler(),
      );
      group.appendChild(btn.element);
    }

    this.container.appendChild(group);
  }

  /**
   * Creates the view-mode toggle button in its group.
   * @returns {HTMLElement}
   */
  createViewModeToggle() {
    const wrapper = document.createElement(`div`);
    wrapper.className = `toolbar-view-mode-group`;

    const button = document.createElement(`button`);
    button.type = `button`;
    button.className = `toolbar-view-mode-toggle`;
    button.setAttribute(`aria-label`, `Toggle view mode`);

    button.textContent = Toolbar.viewModeToggleText(this.editor.viewMode);

    button.addEventListener(`click`, async () => {
      const newMode = Toolbar.nextViewMode(this.editor.viewMode);
      await this.editor.setViewMode(newMode);
      button.textContent = Toolbar.viewModeToggleText(newMode);
      this.updateEditStyle(newMode);
    });

    wrapper.appendChild(button);
    this.viewModeToggle = button;

    return wrapper;
  }

  /**
   * Creates the Edit Style button, which opens and closes the window for
   * the document's CSS.
   * @returns {HTMLButtonElement}
   */
  createEditStyleButton() {
    this.styleEditor = new StyleEditorWindow(this.editor);

    const button = document.createElement(`button`);
    button.type = `button`;
    button.className = `toolbar-edit-style`;
    button.textContent = `Edit Style`;
    button.addEventListener(`click`, () => this.styleEditor.toggle());
    this.editStyleButton = button;
    this.updateEditStyle(this.editor.viewMode);

    return button;
  }

  /**
   * Enables the Edit Style button in writing view, and in any other view
   * disables it and closes its window.
   * @param {string} mode
   */
  updateEditStyle(mode) {
    this.editStyleButton.disabled = mode !== `writing`;
    if (mode !== `writing`) this.styleEditor.close();
  }

  /**
   * Updates the view-mode toggle to name the mode it switches to.
   * Call this after the view mode changes externally (e.g. via the menu).
   * @param {string} mode
   */
  setViewMode(mode) {
    if (this.viewModeToggle) {
      this.viewModeToggle.textContent = Toolbar.viewModeToggleText(mode);
    }
    this.updateEditStyle(mode);
  }

  /**
   * Handles button clicks.
   * @param {ButtonConfig} config - The button configuration
   */
  async handleButtonClick(config) {
    const formatter = this.editor.getFormatter();
    const [actionType, actionValue] = config.action.split(`:`);

    switch (actionType) {
      case `changeType`:
        formatter.changeElementType(actionValue);
        break;
      case `format`:
        formatter.applyFormat(actionValue);
        break;
      case `list`:
        await formatter.toggleList(
          /** @type {'unordered' | 'ordered' | 'checklist'} */ (actionValue),
        );
        break;
      case `link`:
        await this.handleLinkAction(formatter);
        break;
      case `image`:
        await this.handleImageAction(formatter);
        break;
      case `video`:
      case `audio`:
        await this.handleMediaAction(formatter, actionType);
        break;
      case `table`:
        await this.handleTableAction(formatter);
        break;
    }
  }

  /**
   * Handles the link button action.
   * Opens the link modal, pre-populated with the selected text or
   * the word under the cursor as the link text.
   * @param {Formatter} formatter
   */
  async handleLinkAction(formatter) {
    if (!this.linkModal) {
      this.linkModal = new LinkModal();
    }

    if (formatter.saveCursorPosition) formatter.saveCursorPosition();

    // Pre-fill the modal with selected text or word under cursor.
    const prefill = formatter.getLinkPrefill ? formatter.getLinkPrefill() : {};
    const result = await this.linkModal.open(prefill);
    if (!result) return;

    if (formatter.restoreCursorPosition) formatter.restoreCursorPosition();
    if (formatter.insertOrUpdateLink) formatter.insertOrUpdateLink(result.text, result.url);
  }

  /**
   * Handles the image button action.
   * If the cursor is on an image, opens the modal for editing or deleting
   * it.  Otherwise opens it for insertion.
   * @param {Formatter} formatter
   */
  async handleImageAction(formatter) {
    const imageModal = this.editor.getImageModal();

    if (formatter.saveCursorPosition) formatter.saveCursorPosition();

    const target = this.editor.imageHelper.imageAtCursor();

    const result = await imageModal.open(target?.span.data);
    if (!result) return;

    if (result.delete && target) {
      await this.editor.imageHelper.deleteImage(target.block, target.span);
      return;
    }

    const src = await this.editor.imageHelper.sourceAfterModal(result);

    if (formatter.restoreCursorPosition) formatter.restoreCursorPosition();
    formatter.insertOrUpdateImage(result.alt, src, result.href, result.style, result.className);
  }

  /**
   * Handles the video and audio button actions: opens the kind's modal on
   * the element of that kind at the cursor, to edit or delete it, or empty
   * to insert a new one.
   * @param {Formatter} formatter
   * @param {string} kind
   */
  async handleMediaAction(formatter, kind) {
    const mediaKind = /** @type {'video' | 'audio'} */ (kind);
    const helper = this.editor.mediaHelper;

    if (formatter.saveCursorPosition) formatter.saveCursorPosition();

    const target = helper.targetAtCursor(mediaKind);
    const result = await helper.getModal(mediaKind).open(target && mediaData(target.markup));
    if (!result) return;

    if (result.delete && target) {
      await helper.deleteMedia(target);
      return;
    }

    const src = await this.editor.imageHelper.sourceAfterModal(result);

    if (formatter.restoreCursorPosition) formatter.restoreCursorPosition();
    await formatter.insertOrUpdateMedia(mediaKind, { ...result, src });
  }

  /**
   * Handles the table button action.
   * If the cursor is on a table node, opens the modal pre-populated for editing.
   * Otherwise opens it for insertion.
   * @param {Formatter} formatter
   */
  async handleTableAction(formatter) {
    if (!this.tableModal) {
      this.tableModal = new TableModal();
    }

    if (formatter.saveCursorPosition) formatter.saveCursorPosition();

    const currentNode = this.editor.getCurrentBlockNode();
    const existing =
      currentNode?.type === `table` ? TableModal.parseTableContent(currentNode.content) : undefined;

    const result = await this.tableModal.open(existing);
    if (!result) return;

    if (formatter.restoreCursorPosition) formatter.restoreCursorPosition();
    formatter.insertOrUpdateTable(result);
  }

  /**
   * Handles selection changes in the editor.
   * @param {CustomEvent} event - The selection change event
   */
  handleSelectionChange(event) {
    const { node } = event.detail;
    this.updateButtonStates(node);
  }

  /**
   * Maps inline node types to the toolbar button IDs they activate.
   * `bold-italic` activates both `bold` and `italic`.
   * @type {Record<string, string[]>}
   */
  static INLINE_TYPE_TO_BUTTONS = {
    bold: [`bold`],
    italic: [`italic`],
    'bold-italic': [`bold`, `italic`],
    strikethrough: [`strikethrough`],
    sub: [`subscript`],
    sup: [`superscript`],
    'inline-code': [`code`],
    link: [`link`],
    // HTML tag equivalents
    strong: [`bold`],
    b: [`bold`],
    em: [`italic`],
    i: [`italic`],
    del: [`strikethrough`],
    s: [`strikethrough`],
  };

  /**
   * Updates button states based on the current node.
   *
   * When the cursor is inside inline formatting, `node` is the inline
   * child (e.g. a `bold` SyntaxNode).  We walk up to the block parent
   * to determine block-level state (heading, list, etc.) and collect
   * the set of active inline formats along the way.  With a selection, the
   * active formats are the ones that all of the selected text has.
   *
   * @param {SyntaxNode | undefined} node - The current node
   */
  updateButtonStates(node) {
    // In source mode there is no syntax tree — enable all buttons.
    if (this.editor.viewMode === `source`) {
      for (const button of this.buttons) {
        button.setEnabled(true);
        button.setActive(false);
      }
      return;
    }

    // Walk from the (potentially inline) node up to its block parent,
    // collecting every inline format type encountered on the way.
    /** @type {Set<string>} */
    const activeFormats = new Set();
    let blockNode = node;
    if (node?.isInlineNode()) {
      /** @type {SyntaxNode | undefined} */
      let walk = node;
      while (walk?.isInlineNode()) {
        const buttons = Toolbar.INLINE_TYPE_TO_BUTTONS[walk.type];
        if (buttons) buttons.forEach((b) => activeFormats.add(b));
        walk = walk.parent;
      }
      blockNode = walk;
    }

    const blockType = blockNode?.type || `paragraph`;

    for (const button of this.buttons) {
      const config = button.config;

      // Applicable-to checks use the block-level type.
      if (config.applicableTo) {
        const isApplicable = config.applicableTo.includes(blockType);
        button.setEnabled(isApplicable);
      }

      // Block-type active state.
      if (config.action.startsWith(`changeType:`)) {
        const targetType = config.action.split(`:`)[1];
        // The Quote button is active for a block whose parent is a quote.
        button.setActive(
          targetType === `blockquote`
            ? blockNode?.parent?.type === `blockquote`
            : targetType === blockType,
        );
      } else if (config.action === `list:unordered`) {
        button.setActive(
          blockType === `list-item` &&
            !blockNode?.attributes?.ordered &&
            typeof blockNode?.attributes?.checked !== `boolean`,
        );
      } else if (config.action === `list:ordered`) {
        button.setActive(blockType === `list-item` && !!blockNode?.attributes?.ordered);
      } else if (config.action === `list:checklist`) {
        button.setActive(
          blockType === `list-item` && typeof blockNode?.attributes?.checked === `boolean`,
        );
      }

      // Inline format active state.
      if (config.action.startsWith(`format:`)) {
        button.setActive(
          this.editor.treeRange
            ? this.editor.selectionHasFormat(config.id)
            : activeFormats.has(config.id),
        );
      }
    }
  }

  /**
   * Keeps the document area's `--scrollbar-width` at the width of the
   * scrollbar its scroll container shows, so the toolbar is placed within
   * the part of the document area the scrollbar leaves.
   */
  trackScrollbarWidth() {
    const scroller = this.documentArea.querySelector(`#editor-container`);
    if (!(scroller instanceof HTMLElement)) return;
    const update = () => {
      const width = scroller.offsetWidth - scroller.clientWidth;
      this.documentArea.style.setProperty(`--scrollbar-width`, `${width}px`);
    };
    new ResizeObserver(update).observe(scroller);
    update();
  }

  /**
   * Sets the document area's `--button-bar-width` and `--button-bar-height`
   * to the toolbar's size, none while the toolbar is hidden. While the
   * toolbar floats, the document's margin at the toolbar's edge adds the one
   * that applies there.
   */
  updateSize() {
    const { style } = this.documentArea;
    style.setProperty(`--button-bar-width`, `${this.toolbarElement?.offsetWidth ?? 0}px`);
    style.setProperty(`--button-bar-height`, `${this.toolbarElement?.offsetHeight ?? 0}px`);
  }

  /**
   * The size, in CSS pixels, the document area needs for the toolbar to fit
   * in it beside the scrollbar, with `--button-margin` to spare on every
   * side, or for the buttons of the docked toolbar to fit in it; none when
   * the toolbar is hidden.
   * @returns {{ width: number, height: number }}
   */
  requiredArea() {
    const bar = this.toolbarElement;
    if (!bar || bar.classList.contains(`hidden`)) return { width: 0, height: 0 };
    const position = bar.getAttribute(`data-position`) ?? `bottom`;
    const style = getComputedStyle(bar);
    const pixels = (/** @type {string} */ property) =>
      Number.parseFloat(style.getPropertyValue(property)) || 0;
    if (bar.classList.contains(`docked`)) {
      const range = document.createRange();
      range.selectNodeContents(bar);
      const buttons = range.getBoundingClientRect();
      return position === `top` || position === `bottom`
        ? {
            width: buttons.width + pixels(`padding-left`) + pixels(`padding-right`),
            height: bar.offsetHeight,
          }
        : {
            width: bar.offsetWidth,
            height: buttons.height + pixels(`padding-top`) + pixels(`padding-bottom`),
          };
    }
    const scrollbar =
      Number.parseFloat(this.documentArea.style.getPropertyValue(`--scrollbar-width`)) || 0;
    const offset = pixels(position);
    const margin = position === `right` ? offset - scrollbar : offset;
    return {
      width: bar.offsetWidth + 2 * margin + scrollbar,
      height: bar.offsetHeight + 2 * margin,
    };
  }

  /**
   * How much wider, in CSS pixels, the document area is than the toolbar
   * needs it to be.
   * @returns {number}
   */
  spareWidth() {
    return this.documentArea.clientWidth - this.requiredArea().width;
  }

  /**
   * Puts the toolbar at an edge of the document area.
   * @param {ToolbarPosition} position
   */
  setPosition(position) {
    this.toolbarElement?.setAttribute(`data-position`, position);
    this.updateSize();
  }

  /**
   * Docks the toolbar to the edge of the document area it is at, or makes
   * it float beside that edge.
   * @param {boolean} docked
   */
  setDocked(docked) {
    this.toolbarElement?.classList.toggle(`docked`, docked);
    this.updateSize();
  }

  /**
   * Shows the toolbar.
   */
  show() {
    if (this.toolbarElement) {
      this.toolbarElement.classList.remove(`hidden`);
      this.updateSize();
    }
  }

  /**
   * Hides the toolbar.
   */
  hide() {
    if (this.toolbarElement) {
      this.toolbarElement.classList.add(`hidden`);
      this.updateSize();
    }
  }
}
