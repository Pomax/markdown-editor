/**
 * @fileoverview The markdown of mermaid's labels, read by the app's own
 * inline parser, in place of marked in the mermaid bundle. It has the one
 * function of marked that mermaid calls, and makes the tokens mermaid reads
 * from it: paragraphs of text, bold, italic and HTML tags. Any other
 * markdown in a label stays as it was typed.
 */

import { findMatchedTokenIndices, tokenizeInline } from '../src/parser/inline-tokenizer.js';

/**
 * @typedef {object} LabelToken
 * @property {string} type
 * @property {string} raw
 * @property {string} [text]
 * @property {LabelToken[]} [tokens]
 */

/**
 * The token for a label's content in each style the app's parser reads.
 * @type {Record<string, (tokens: LabelToken[]) => LabelToken>}
 */
const STYLES = {
  bold: (tokens) => ({ type: `strong`, raw: ``, tokens }),
  italic: (tokens) => ({ type: `em`, raw: ``, tokens }),
  'bold-italic': (tokens) => STYLES.italic([STYLES.bold(tokens)]),
};

/**
 * The tokens of a paragraph's text.
 * @param {string} text
 * @returns {LabelToken[]}
 */
function inlineTokens(text) {
  const tokens = tokenizeInline(text);
  const matched = findMatchedTokenIndices(tokens);
  /** @type {LabelToken[][]} */
  const open = [[]];
  for (const [index, { type, raw }] of tokens.entries()) {
    const style = matched.has(index) ? STYLES[type.replace(/-(open|close)$/, ``)] : undefined;
    if (style && type.endsWith(`-open`)) {
      open.push([]);
      continue;
    }
    const content = style ? open.pop() : undefined;
    const siblings = open[open.length - 1];
    const last = siblings[siblings.length - 1];
    if (style && content) siblings.push(style(content));
    else if (type.startsWith(`html-`) && type !== `html-entity`) {
      siblings.push({ type: `html`, raw, text: raw });
    } else if (last?.type === `text`) {
      last.raw += raw;
      last.text = last.raw;
    } else siblings.push({ type: `text`, raw, text: raw });
  }
  return open[0];
}

export const marked = {
  /**
   * The paragraphs of a label's markdown.
   * @param {string} markdown
   * @returns {LabelToken[]}
   */
  lexer(markdown) {
    return markdown
      .split(/\n[ \t]*\n\s*/)
      .filter((paragraph) => paragraph.trim())
      .map((raw) => ({ type: `paragraph`, raw, tokens: inlineTokens(raw) }));
  },
};
