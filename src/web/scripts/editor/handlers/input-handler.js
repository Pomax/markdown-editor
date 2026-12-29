/**
 * @fileoverview Keyboard and beforeinput event dispatch.
 *
 * This is the single entry-point for all keyboard-driven edits: the
 * default browser action is always prevented, and instead the edit is
 * applied to the tree, which is then re-rendered.
 */

/// <reference path="../../../../types.d.ts" />

import { isMac } from '../../utility/toolbar/toolbar-button.js';
import { applyTextareaEdit } from '../formatters/source-formatter.js';
import { withCompletedEntity } from '../edit-operations/insert.js';
import { isRedoKey, isUndoKey } from '../managers/undo-manager.js';
import { InputHandlerData } from '../types.js';
import { holdsExactly, isShortcut } from './keyboard-handler.js';

/**
 * Whether each arrow key moves the caret forward through the document.
 * @type {Record<string, boolean>}
 */
const ARROW_FORWARD = { ArrowDown: true, ArrowRight: true, ArrowUp: false, ArrowLeft: false };

/**
 * Dispatches keyboard and beforeinput events to the appropriate editor
 * operations.
 */
export class InputHandler extends InputHandlerData {
  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    super();
    this.editor = editor;
  }

  /**
   * Catches `beforeinput` as a safety net: any input that was not already
   * handled by `handleKeyDown` is prevented so the DOM stays in sync with
   * the tree.  Paste is handled here as well.
   * @param {InputEvent} event
   */
  async handleBeforeInput(event) {
    if (this.editor.viewMode === `source`) return;

    if (this.editor.isRendering) {
      event.preventDefault();
      return;
    }

    // If the cursor is inside the phantom paragraph, promote it
    // to a real tree node before processing any input.
    if (this.editor.promotePhantomParagraph()) {
      // For paste we still need to continue; for other input types
      // the keydown handler already drove the edit, so prevent.
      if (event.inputType !== `insertFromPaste`) {
        event.preventDefault();
        return;
      }
    }

    // Handle paste
    if (event.inputType === `insertFromPaste`) {
      event.preventDefault();
      const text = event.dataTransfer?.getData(`text/plain`) ?? ``;
      if (text) {
        await this.editor.editOperations.insertTextAtCursor(text);
      }
      return;
    }

    // Handle cut — the clipboard was already written by the 'cut'
    // event handler; here we just delete the selected range via the tree.
    if (event.inputType === `deleteByCut`) {
      event.preventDefault();
      this.editor.syncCursorFromDOM();
      if (this.editor.treeRange) {
        const rangeResult = this.editor.rangeOperations.deleteSelectedRange();
        if (rangeResult) {
          this.editor.editOperations.cleanupEmptyNodeAfterDelete(rangeResult);
          this.editor.recordAndRender(rangeResult.before, rangeResult.hints);
        }
      }
      return;
    }

    // All other mutations are prevented — we drive edits through the tree.
    event.preventDefault();
  }

  /**
   * Handles keydown events.  This is the single entry-point for all
   * keyboard-driven edits: the default browser action is always prevented,
   * and instead the edit is applied to the tree, which is then re-rendered.
   * @param {KeyboardEvent} event
   */
  async handleKeyDown(event) {
    // Tab by key or by key code: WebKitGTK names Shift+Tab `Unidentified`.
    const isTab = event.key === `Tab` || event.code === `Tab`;
    const isPlainTab = isTab && (holdsExactly(event) || holdsExactly(event, { shift: true }));

    if (this.editor.viewMode === `source`) {
      // In the source view Tab types a tab character, and Shift+Tab does nothing.
      if (isPlainTab) {
        event.preventDefault();
        const textarea = this.editor.sourceRendererV2.textarea;
        if (!event.shiftKey && textarea) {
          const { selectionStart, selectionEnd } = textarea;
          const caret = selectionStart + 1;
          applyTextareaEdit(textarea, selectionStart, selectionEnd, `\t`, caret, caret);
        }
        return;
      }
      // A typed `;` that completes an HTML entity outside a fenced code
      // block puts the entity's text in the entity's place.
      const textarea = this.editor.sourceRendererV2.textarea;
      if (
        textarea &&
        event.key === `;` &&
        !event.ctrlKey &&
        !event.metaKey &&
        (isMac || !event.altKey)
      ) {
        const { value, selectionStart, selectionEnd } = textarea;
        const lineStart = value.lastIndexOf(`\n`, selectionStart - 1) + 1;
        const nextBreak = value.indexOf(`\n`, selectionEnd);
        const lineEnd = nextBreak === -1 ? value.length : nextBreak;
        const fences = value
          .slice(0, lineStart)
          .split(`\n`)
          .filter((line) => /^ {0,3}(```|~~~)/.test(line)).length;
        const { left, text } = withCompletedEntity(
          value.slice(lineStart, selectionStart),
          event.key,
          value.slice(selectionEnd, lineEnd),
        );
        if (fences % 2 === 0 && text !== event.key) {
          event.preventDefault();
          const entityStart = lineStart + left.length;
          const caret = entityStart + text.length;
          applyTextareaEdit(textarea, entityStart, selectionEnd, text, caret, caret);
          return;
        }
      }
      await this.handleHistoryKey(event);
      return;
    }

    if ([`Enter`, `Backspace`, `Delete`].includes(event.key)) event.preventDefault();

    // Signal that the next selectionchange was caused by an
    // in-editor interaction, so treeRange may be cleared.
    this.editor.editorInteractionPending = true;

    // A plain arrow key moves the caret from the block the cursor is in,
    // forward or backward, which the next selectionchange is checked
    // against for a drawn block the caret went past, and for a details
    // block the caret stopped in outside its summary and content.
    this.editor.arrowMove =
      event.key in ARROW_FORWARD && holdsExactly(event)
        ? {
            blockId: this.editor.getBlockNodeId(),
            forward: ARROW_FORWARD[event.key],
            byLine: event.key === `ArrowUp` || event.key === `ArrowDown`,
            caretMovesToBlock: 0,
          }
        : undefined;

    // A typed character is a single character, with no modifier held but
    // Shift, and on macOS Option, which both type characters.
    const isTyped =
      event.key.length === 1 && !event.ctrlKey && !event.metaKey && (isMac || !event.altKey);

    // If the cursor is inside the phantom paragraph (the view-only
    // element after a trailing code block), promote it to a real
    // tree node so that editing operations have a target.
    if (isTyped && this.editor.promotePhantomParagraph()) {
      // The phantom was promoted and cursor placed.  Now let the
      // normal insertTextAtCursor path handle the character.
    }

    // Reset select-all cycling for any key that is not Ctrl/Cmd+A
    // and not a bare modifier key (pressing Ctrl alone should not
    // reset the cycle so that repeated Ctrl+A works).
    const isSelectAll = isShortcut(event, `a`, { ctrl: true });
    const isModifierOnly =
      event.key === `Control` ||
      event.key === `Shift` ||
      event.key === `Alt` ||
      event.key === `Meta`;
    if (!isSelectAll && !isModifierOnly) {
      this.editor.rangeOperations.resetSelectAllLevel();
    }

    if (event.ctrlKey || event.metaKey) {
      if (await this.handleHistoryKey(event)) return;

      if (isSelectAll) {
        event.preventDefault();
        this.editor.rangeOperations.handleSelectAll();
        return;
      }

      if (event.key === `ArrowLeft` || event.key === `ArrowRight`) {
        event.preventDefault;
      }
    }

    if (isShortcut(event, `Enter`)) {
      // If the cursor is inside the phantom paragraph, promoting it
      // is all we need — an empty real paragraph already exists.
      if (this.editor.promotePhantomParagraph()) return;
      this.editor.editOperations.handleEnterKey();
      return;
    }

    if (isShortcut(event, `Backspace`)) {
      await this.editor.editOperations.handleBackspace();
      return;
    }

    if (isShortcut(event, `Delete`)) {
      await this.editor.editOperations.handleDelete();
      return;
    }

    if (isTyped) {
      event.preventDefault();
      await this.editor.editOperations.insertTextAtCursor(event.key);
      return;
    }

    if (isPlainTab && this.editor.viewMode === `writing`) {
      this.editor.syncCursorFromDOM();
      const node = this.editor.getCurrentBlockNode();
      if (node?.type === `table`) {
        if (this.editor.syntaxTree?.treeCursor?.cellRow !== undefined) {
          event.preventDefault();
          this.editor.tableManager.handleTableTab(event.shiftKey);
        }
        return;
      }
      // Tab never moves the focus out of the document.
      event.preventDefault();
      await this.editor.editOperations.handleTab(event.shiftKey);
      return;
    }

    const isLineEdge = isShortcut(event, `Home`) || isShortcut(event, `End`);
    if (isLineEdge && this.editor.viewMode === `writing`) {
      this.editor.syncCursorFromDOM();
      const node = this.editor.getCurrentBlockNode();
      if (node?.type === `table` && this.editor.syntaxTree?.treeCursor?.cellRow !== undefined) {
        event.preventDefault();
        this.editor.tableManager.handleTableHomeEnd(event.key === `End`);
        return;
      }
    }

    // Navigation keys (arrows, Home, End, Page Up/Down), Tab, Escape, etc.
    // are left to their default browser behaviour so the cursor moves
    // naturally.  After the key is processed, `selectionchange` will fire
    // and we update the tree cursor from the DOM.
  }

  /**
   * Runs undo for Ctrl+Z, and redo for Ctrl+Shift+Z or Ctrl+Y, the one that
   * the redo setting chose, in either view, so that both views share the
   * editor's one history. The other redo key does nothing.
   * @param {KeyboardEvent} event
   * @returns {Promise<boolean>} whether the key was undo or a redo key
   */
  async handleHistoryKey(event) {
    if (isUndoKey(event)) {
      event.preventDefault();
      await this.editor.undo();
      return true;
    }
    if (!isRedoKey(event, this.editor.redoWithShiftZ)) return false;
    event.preventDefault();
    await this.editor.redo();
    return true;
  }
}
