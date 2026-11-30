/**
 * @fileoverview Unit tests for the UndoManager class.
 */

import assert from 'node:assert';
import { beforeEach, describe, it } from 'node:test';
import {
  UndoManager,
  isRedoKey,
  isUndoKey,
} from '../../../src/web/scripts/editor/managers/undo-manager.js';

const isMac = process.platform === `darwin`;

/** Neither Ctrl nor Cmd held. */
const NONE = { ctrlKey: false, metaKey: false };

/** Ctrl held in place of Cmd on macOS, and Cmd in place of Ctrl elsewhere. */
const OTHER_PLATFORM = { ctrlKey: isMac, metaKey: !isMac };

/** Each modifier that can be held beside Shift and Ctrl, or Cmd on macOS. */
const OTHERS = [{ altKey: true }, isMac ? { ctrlKey: true } : { metaKey: true }];

/**
 * A key press with Cmd held on macOS and Ctrl elsewhere, unless the
 * modifiers say otherwise.
 * @param {string} key
 * @param {{ altKey?: boolean, ctrlKey?: boolean, metaKey?: boolean, shiftKey?: boolean }} [modifiers]
 * @returns {KeyboardEvent}
 */
function keyPress(key, modifiers = {}) {
  const held = { altKey: false, ctrlKey: !isMac, metaKey: isMac, shiftKey: false };
  const event = { key, ...held, ...modifiers };
  return /** @type {KeyboardEvent} */ (event);
}

for (const [X, Y, Z] of [
  [`x`, `y`, `z`],
  [`X`, `Y`, `Z`],
]) {
  describe(`isUndoKey with ${Z} as the letter`, () => {
    it(`should undo with Cmd and Z on macOS, and Ctrl and Z elsewhere`, () => {
      assert.strictEqual(isUndoKey(keyPress(Z)), true);
      assert.strictEqual(isUndoKey(keyPress(Z, OTHER_PLATFORM)), false);
    });

    it(`should not undo with Shift held, with neither Ctrl nor Cmd, or with another key`, () => {
      assert.strictEqual(isUndoKey(keyPress(Z, { shiftKey: true })), false);
      assert.strictEqual(isUndoKey(keyPress(Z, NONE)), false);
      assert.strictEqual(isUndoKey(keyPress(Y)), false);
    });

    it(`should not undo with any other modifier held too`, () => {
      for (const other of OTHERS) assert.strictEqual(isUndoKey(keyPress(Z, other)), false);
    });
  });

  describe(`isRedoKey with ${Y} and ${Z} as the letters`, () => {
    it(`should redo with Shift+Z and refuse Y when Shift+Z is chosen`, () => {
      assert.strictEqual(isRedoKey(keyPress(Z, { shiftKey: true }), true), true);
      assert.strictEqual(isRedoKey(keyPress(Y), true), false);
    });

    it(`should redo with Y and refuse Shift+Z when Y is chosen`, () => {
      assert.strictEqual(isRedoKey(keyPress(Y), false), true);
      assert.strictEqual(isRedoKey(keyPress(Z, { shiftKey: true }), false), false);
    });

    it(`should leave every other key alone`, () => {
      for (const withShiftZ of [true, false]) {
        assert.strictEqual(isRedoKey(keyPress(Z), withShiftZ), false);
        assert.strictEqual(isRedoKey(keyPress(Y, NONE), withShiftZ), false);
        assert.strictEqual(isRedoKey(keyPress(X), withShiftZ), false);
      }
    });

    it(`should leave a redo key with any other modifier held alone`, () => {
      for (const withShiftZ of [true, false]) {
        for (const other of [...OTHERS, OTHER_PLATFORM]) {
          const shiftZ = keyPress(Z, { ...other, shiftKey: true });
          assert.strictEqual(isRedoKey(shiftZ, withShiftZ), false);
          assert.strictEqual(isRedoKey(keyPress(Y, other), withShiftZ), false);
        }
      }
    });
  });
}

describe(`UndoManager`, () => {
  /** @type {UndoManager} */
  let undoManager;

  beforeEach(() => {
    undoManager = new UndoManager();
  });

  describe(`initial state`, () => {
    it(`should start with empty stacks`, () => {
      assert.strictEqual(undoManager.getUndoCount(), 0);
      assert.strictEqual(undoManager.getRedoCount(), 0);
    });

    it(`should not be able to undo or redo`, () => {
      assert.strictEqual(undoManager.canUndo(), false);
      assert.strictEqual(undoManager.canRedo(), false);
    });
  });

  describe(`recordChange`, () => {
    it(`should add a change to the undo stack`, () => {
      undoManager.recordChange({
        type: `input`,
        before: ``,
        after: `Hello`,
      });
      assert.strictEqual(undoManager.getUndoCount(), 1);
    });

    it(`should clear the redo stack`, () => {
      undoManager.recordChange({ type: `input`, before: ``, after: `A` });
      undoManager.undo();
      assert.strictEqual(undoManager.getRedoCount(), 1);

      undoManager.recordChange({ type: `input`, before: ``, after: `B` });
      assert.strictEqual(undoManager.getRedoCount(), 0);
    });
  });

  describe(`undo`, () => {
    it(`should return the last change`, () => {
      undoManager.recordChange({
        type: `input`,
        before: `A`,
        after: `B`,
      });

      const change = undoManager.undo();
      assert.ok(change !== undefined);
      assert.strictEqual(change.before, `A`);
      assert.strictEqual(change.after, `B`);
    });

    it(`should return undefined when stack is empty`, () => {
      const change = undoManager.undo();
      assert.strictEqual(change, undefined);
    });

    it(`should move change to redo stack`, () => {
      undoManager.recordChange({ type: `input`, before: ``, after: `A` });
      undoManager.undo();

      assert.strictEqual(undoManager.getUndoCount(), 0);
      assert.strictEqual(undoManager.getRedoCount(), 1);
    });
  });

  describe(`redo`, () => {
    it(`should return the last undone change`, () => {
      undoManager.recordChange({
        type: `input`,
        before: `A`,
        after: `B`,
      });
      undoManager.undo();

      const change = undoManager.redo();
      assert.ok(change !== undefined);
      assert.strictEqual(change.before, `A`);
      assert.strictEqual(change.after, `B`);
    });

    it(`should return undefined when stack is empty`, () => {
      const change = undoManager.redo();
      assert.strictEqual(change, undefined);
    });

    it(`should move change back to undo stack`, () => {
      undoManager.recordChange({ type: `input`, before: ``, after: `A` });
      undoManager.undo();
      undoManager.redo();

      assert.strictEqual(undoManager.getUndoCount(), 1);
      assert.strictEqual(undoManager.getRedoCount(), 0);
    });
  });

  describe(`canUndo and canRedo`, () => {
    it(`should return true when operations are available`, () => {
      undoManager.recordChange({ type: `input`, before: ``, after: `A` });
      assert.strictEqual(undoManager.canUndo(), true);
      assert.strictEqual(undoManager.canRedo(), false);

      undoManager.undo();
      assert.strictEqual(undoManager.canUndo(), false);
      assert.strictEqual(undoManager.canRedo(), true);
    });
  });

  describe(`clear`, () => {
    it(`should clear all history`, () => {
      undoManager.recordChange({ type: `input`, before: ``, after: `A` });
      undoManager.recordChange({ type: `input`, before: `A`, after: `AB` });
      undoManager.undo();

      undoManager.clear();

      assert.strictEqual(undoManager.getUndoCount(), 0);
      assert.strictEqual(undoManager.getRedoCount(), 0);
    });
  });

  describe(`multiple operations`, () => {
    it(`should handle multiple undo/redo cycles`, () => {
      undoManager.batchTimeout = 0;
      undoManager.recordChange({ type: `input`, before: ``, after: `A` });
      undoManager.recordChange({ type: `input`, before: `A`, after: `AB` });
      undoManager.recordChange({ type: `input`, before: `AB`, after: `ABC` });

      assert.strictEqual(undoManager.getUndoCount(), 3);

      undoManager.undo();
      undoManager.undo();

      assert.strictEqual(undoManager.getUndoCount(), 1);
      assert.strictEqual(undoManager.getRedoCount(), 2);

      undoManager.redo();

      assert.strictEqual(undoManager.getUndoCount(), 2);
      assert.strictEqual(undoManager.getRedoCount(), 1);
    });
  });
});
