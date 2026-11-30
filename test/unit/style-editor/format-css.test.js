/**
 * @fileoverview Unit tests for the CSS formatter of the Edit Style panel.
 */

import assert from 'node:assert';
import { describe, it } from 'node:test';
import { formatCss } from '../../../src/web/scripts/utility/style-editor/format-css.js';

describe(`formatCss`, () => {
  it(`puts each declaration on a line of its own, two spaces in, with a blank line between rules`, () => {
    assert.strictEqual(
      formatCss(`h1{color:red;margin:0   auto}p{margin:0}`).text,
      `h1 {\n  color: red;\n  margin: 0 auto;\n}\n\np {\n  margin: 0;\n}`,
    );
  });

  it(`indents nested rules and at-rules a level deeper`, () => {
    assert.strictEqual(
      formatCss(`@media (min-width: 10px){a{b:c;&:hover{d:e}}}`).text,
      `@media (min-width: 10px) {\n  a {\n    b: c;\n    &:hover {\n      d: e;\n    }\n  }\n}`,
    );
  });

  it(`leaves strings and comments as they are`, () => {
    assert.strictEqual(
      formatCss(`a{content:"x  ;  {y}";/* keep  this */}`).text,
      `a {\n  content: "x  ;  {y}";\n  /* keep  this */\n}`,
    );
  });

  it(`does not split a declaration at a semicolon in parentheses`, () => {
    assert.strictEqual(
      formatCss(`a{background:url(data:image/png;base64,AAA)}`).text,
      `a {\n  background: url(data:image/png;base64,AAA);\n}`,
    );
  });

  it(`puts the caret on an indented line of its own after a new line in a rule`, () => {
    assert.deepStrictEqual(formatCss(`a {\n`, 4), { text: `a {\n  `, caret: 6 });
    assert.deepStrictEqual(formatCss(`a {\n}`, 4), { text: `a {\n  \n}`, caret: 6 });
  });

  it(`keeps the caret right after a semicolon or brace that was just typed`, () => {
    assert.deepStrictEqual(formatCss(`a {\n  color:red;`, 16), {
      text: `a {\n  color: red;`,
      caret: 17,
    });
    assert.deepStrictEqual(formatCss(`a{`, 2), { text: `a {`, caret: 3 });
    assert.deepStrictEqual(formatCss(`a {\n  b: c;\n  }`, 15), {
      text: `a {\n  b: c;\n}`,
      caret: 13,
    });
  });
});
