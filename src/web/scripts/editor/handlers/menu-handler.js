/// <reference path="../../../../types.d.ts" />

import { buildHtmlDocument } from '../../utility/export/html-export.js';
import { PreferencesModal } from '../../utility/preferences/preferences-modal.js';
import { WordCountModal } from '../../utility/word-count/word-count-modal.js';
import { MenuHandlerData } from '../types.js';

const { pageToBackendBridge } = window;

/**
 * Handles menu actions from the main process.
 */
export class MenuHandler extends MenuHandlerData {
  /**
   * @param {Editor} editor - The editor instance
   * @param {MenuHandlerData['app']} app - The app, for its Edit Style window and its view mode
   */
  constructor(editor, app) {
    super();
    this.editor = editor;
    this.app = app;
  }

  /**
   * Initializes the menu handler.
   */
  initialize() {
    if (!pageToBackendBridge) {
      console.warn(`pageToBackendBridge not available, menu handler will not work`);
      return;
    }

    // Register for menu actions
    this.cleanupMenuListener = pageToBackendBridge.onMenuAction(this.handleMenuAction.bind(this));
  }

  /**
   * Cleans up event listeners.
   */
  destroy() {
    if (this.cleanupMenuListener) {
      this.cleanupMenuListener();
      this.cleanupMenuListener = undefined;
    }
  }

  /**
   * Handles a menu action.
   * @param {string} action - The action identifier
   * @param {...any} args - Additional arguments
   */
  async handleMenuAction(action, ...args) {
    switch (action) {
      case `document:open`:
      case `document:hiding`:
      case `document:shown`:
      case `document:closing`:
        document.dispatchEvent(new CustomEvent(action, { detail: args[0] }));
        break;
      case `file:save`:
        this.handleSave();
        break;
      case `file:saveAs`:
        this.handleSaveAs();
        break;
      case `file:exportHtml`:
        await this.handleExportHtml();
        break;
      case `file:wordCount`:
        this.handleWordCount();
        break;
      case `edit:undo`:
        await this.handleUndo();
        break;
      case `edit:redo`:
        await this.handleRedo();
        break;
      case `view:writing`:
        await this.handleViewWriting();
        break;
      case `view:source`:
        await this.handleViewSource();
        break;
      case `edit:preferences`:
        this.handlePreferences();
        break;
      case `view:toggle`:
      case `scripts:show`:
      case `file:changed`:
        document.dispatchEvent(new CustomEvent(action));
        break;
      case `view:numbering`:
        document.dispatchEvent(new CustomEvent(action, { detail: args[0] }));
        break;
      case `file:restructureHeadings`:
        this.editor.restructureHeadings();
        break;
      case `utilities:convertHtmlEntities`:
        this.editor.convertHtmlEntities();
        break;
      case `element:changeType`:
        this.handleChangeType(args[0]);
        break;
      case `element:format`:
        this.handleFormat(args[0]);
        break;
      case `style:show`:
      case `style:changed`:
      case `style:closed`:
        document.dispatchEvent(new CustomEvent(action, { detail: args[0] }));
        break;
      default:
        console.warn(`Unknown menu action: ${action}`);
    }
  }

  /**
   * Handles the Save action.
   */
  async handleSave() {
    if (!pageToBackendBridge) return;

    const content = this.editor.getMarkdown();
    const result = await pageToBackendBridge.saveFile(content);

    if (result.success) {
      this.editor.currentFilePath = result.filePath;
      this.editor.setUnsavedChanges(false);
    }
  }

  /**
   * Handles the Save As action.
   */
  async handleSaveAs() {
    if (!pageToBackendBridge) return;

    const content = this.editor.getMarkdown();
    const result = await pageToBackendBridge.saveFileAs(content);

    if (result.success) {
      this.editor.currentFilePath = result.filePath;
      this.editor.setUnsavedChanges(false);
    }
  }

  /**
   * Handles the Export > HTML action: writes the document as HTML next to
   * the current markdown file.
   */
  async handleExportHtml() {
    if (!pageToBackendBridge) return;

    const filePath = this.editor.currentFilePath;
    if (!filePath) {
      console.warn(`Save the document before exporting`);
      return;
    }

    const html = await buildHtmlDocument(this.editor, filePath);
    if (!html) return;

    const result = await pageToBackendBridge.exportHtml(html);
    if (!result.success) {
      console.warn(result.message);
    }
  }

  /**
   * Handles the Undo action.
   */
  async handleUndo() {
    await this.editor.undo();
  }

  /**
   * Handles the Redo action.
   */
  async handleRedo() {
    await this.editor.redo();
  }

  /**
   * Handles switching to Writing view.
   */
  async handleViewWriting() {
    await this.editor.setViewMode(`writing`);
    this.app.setViewMode();
  }

  /**
   * Handles switching to Source view.
   */
  async handleViewSource() {
    await this.editor.setViewMode(`source`);
    this.app.setViewMode();
  }

  /**
   * Handles changing the element type.
   * @param {string} elementType - The new element type
   */
  handleChangeType(elementType) {
    this.editor.changeElementType(elementType);
  }

  /**
   * Handles applying formatting.
   * @param {string} format - The format to apply
   */
  handleFormat(format) {
    this.editor.applyFormat(format);
  }

  /**
   * Handles opening the Preferences modal.
   */
  handlePreferences() {
    if (!this.preferencesModal) {
      this.preferencesModal = new PreferencesModal(this.editor.settings);
    }
    this.preferencesModal.open();
  }

  /**
   * Handles opening the Word Count modal.
   */
  handleWordCount() {
    if (!this.wordCountModal) {
      this.wordCountModal = new WordCountModal();
    }
    this.wordCountModal.open(this.editor.syntaxTree ?? undefined);
  }
}
