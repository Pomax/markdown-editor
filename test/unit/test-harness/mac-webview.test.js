/**
 * @fileoverview Unit tests for what the macOS test harness does with the
 * app's error output: every line is passed on as it was written, also one
 * that arrives in pieces or without a line end before the output closes,
 * except the line WebKit writes each time a page asks for a frame while its
 * window is on no display, which every hidden window of the tests has it
 * write and which says nothing about the app.
 */

import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { passErrors } from '../../integration/mac-webview.js';

const NOISE = `RemoteLayerTreeDrawingAreaProxyMac::scheduleDisplayLink(): page has no displayID`;

/**
 * The app's error output, and what the harness passed on of it.
 * @returns {{ output: EventEmitter, passed: string[] }}
 */
function errorOutput() {
  const output = new EventEmitter();
  /** @type {string[]} */
  const passed = [];
  passErrors(output, (text) => passed.push(text));
  return { output, passed };
}

describe(`the app's error output on macOS`, () => {
  it(`is passed on line by line`, () => {
    const { output, passed } = errorOutput();
    output.emit(`data`, Buffer.from(`first\nsecond\n`));
    assert.deepStrictEqual(passed, [`first\n`, `second\n`]);
  });

  it(`is passed on without WebKit's line about a page with no display`, () => {
    const { output, passed } = errorOutput();
    output.emit(`data`, Buffer.from(`before\n${NOISE}\n${NOISE}\nafter\n`));
    assert.deepStrictEqual(passed, [`before\n`, `after\n`]);
  });

  it(`is passed on whole when a line arrives in pieces`, () => {
    const { output, passed } = errorOutput();
    output.emit(`data`, Buffer.from(`thread 'main' pan`));
    output.emit(`data`, Buffer.from(`icked\n${NOISE.slice(0, 20)}`));
    output.emit(`data`, Buffer.from(`${NOISE.slice(20)}\n`));
    assert.deepStrictEqual(passed, [`thread 'main' panicked\n`]);
  });

  it(`is passed on to its end when the last line has no line end`, () => {
    const { output, passed } = errorOutput();
    output.emit(`data`, Buffer.from(`one\nlast words`));
    output.emit(`end`);
    assert.deepStrictEqual(passed, [`one\n`, `last words`]);
  });

  it(`keeps a line that only mentions WebKit's line`, () => {
    const { output, passed } = errorOutput();
    output.emit(`data`, Buffer.from(`saw: ${NOISE}\n`));
    assert.deepStrictEqual(passed, [`saw: ${NOISE}\n`]);
  });
});
