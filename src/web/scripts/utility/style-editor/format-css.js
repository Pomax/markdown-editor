/**
 * @fileoverview Formats CSS for the Edit Style panel: each declaration on a
 * line of its own, two spaces in for each level of nesting, a blank line
 * after each top-level rule, a space after a declaration's colon and
 * before a rule's brace, and runs of whitespace outside strings and
 * comments made one space.
 */

/**
 * Stands in for the caret while the text is formatted.
 */
const CARET = ``;

/**
 * The indentation of one level of nesting.
 */
const INDENT = `  `;

/**
 * A piece of a statement: text whose whitespace is formatted, or a string
 * or comment, which is kept as written.
 * @typedef {{ text: string, kept: boolean }} Piece
 */

/**
 * The text of pieces, with each run of whitespace outside the kept pieces
 * made one space, and the ends trimmed.
 * @param {Piece[]} pieces
 * @returns {string}
 */
function joinPieces(pieces) {
  return pieces
    .map((piece) => (piece.kept ? piece.text : piece.text.replace(/\s+/g, ` `)))
    .join(``)
    .trim();
}

/**
 * The text of a declaration's pieces, with one space after the colon
 * between its property and its value.  An at-rule statement, or text with
 * no colon, is only joined.
 * @param {Piece[]} pieces
 * @returns {string}
 */
function declaration(pieces) {
  const joined = joinPieces(pieces);
  if (joined.startsWith(`@`)) return joined;
  const at = pieces.findIndex((piece) => !piece.kept && piece.text.includes(`:`));
  if (at === -1) return joined;
  const colon = pieces[at].text.indexOf(`:`);
  const name = [...pieces.slice(0, at), { text: pieces[at].text.slice(0, colon), kept: false }];
  const value = [{ text: pieces[at].text.slice(colon + 1), kept: false }, ...pieces.slice(at + 1)];
  const formattedValue = joinPieces(value);
  return formattedValue ? `${joinPieces(name)}: ${formattedValue}` : `${joinPieces(name)}:`;
}

/**
 * Formats CSS.  With a caret, the caret's place in the formatted text is
 * where the same text is: a caret on a line of its own after a line break
 * stays on a line of its own, indented, and a caret right after a
 * semicolon or brace stays right after it.
 * @param {string} source
 * @param {number} [caret] - The caret's offset into `source`
 * @returns {{ text: string, caret: number }}
 */
export function formatCss(source, caret) {
  const text = caret === undefined ? source : source.slice(0, caret) + CARET + source.slice(caret);
  /** @type {string[]} */
  const lines = [];
  let depth = 0;
  let blank = false;
  let parens = 0;
  /** @type {Piece[]} */
  let pieces = [];

  /** @param {string} line */
  const emit = (line) => {
    if (blank && lines.length > 0) lines.push(``);
    blank = false;
    lines.push(INDENT.repeat(depth) + line);
  };

  /**
   * Places a statement that holds nothing but the caret: on a line of its
   * own when a line break comes before it, otherwise at the end of the
   * line before.
   * @returns {boolean} Whether the statement held nothing but the caret.
   */
  const placeLoneCaret = () => {
    const raw = pieces.map((piece) => piece.text).join(``);
    if (raw.trim() !== CARET) return false;
    if (raw.slice(0, raw.indexOf(CARET)).includes(`\n`) || lines.length === 0) emit(CARET);
    else lines[lines.length - 1] += CARET;
    pieces = [];
    return true;
  };

  /** @param {string} character */
  const append = (character) => {
    const last = pieces[pieces.length - 1];
    if (last && !last.kept) last.text += character;
    else pieces.push({ text: character, kept: false });
  };

  let i = 0;
  while (i < text.length) {
    const character = text[i];

    if (character === `/` && text[i + 1] === `*`) {
      const end = text.indexOf(`*/`, i + 2);
      const stop = end === -1 ? text.length : end + 2;
      const comment = text.slice(i, stop);
      if (joinPieces(pieces) === `` || placeLoneCaret()) {
        pieces = [];
        emit(comment);
      } else {
        pieces.push({ text: comment, kept: true });
      }
      i = stop;
      continue;
    }

    if (character === `"` || character === `'`) {
      let j = i + 1;
      while (j < text.length && text[j] !== character && text[j] !== `\n`) {
        if (text[j] === `\\`) j++;
        j++;
      }
      const stop = Math.min(j + 1, text.length);
      pieces.push({ text: text.slice(i, stop), kept: true });
      i = stop;
      continue;
    }

    if (character === `(`) parens++;
    if (character === `)`) parens = Math.max(0, parens - 1);

    if (parens === 0 && character === `{`) {
      const selector = joinPieces(pieces);
      emit(selector ? `${selector} {` : `{`);
      depth++;
      pieces = [];
    } else if (parens === 0 && character === `}`) {
      if (!placeLoneCaret() && joinPieces(pieces) !== ``) {
        emit(depth > 0 ? `${declaration(pieces)};` : joinPieces(pieces));
      }
      pieces = [];
      depth = Math.max(0, depth - 1);
      emit(`}`);
      if (depth === 0) blank = true;
    } else if (parens === 0 && character === `;`) {
      if (!placeLoneCaret()) {
        emit(depth > 0 ? `${declaration(pieces)};` : `${joinPieces(pieces)};`);
      } else {
        lines[lines.length - 1] += `;`;
      }
      pieces = [];
    } else {
      append(character);
    }
    i++;
  }

  if (!placeLoneCaret() && joinPieces(pieces) !== ``) emit(joinPieces(pieces));

  const formatted = lines.join(`\n`);
  const at = formatted.indexOf(CARET);
  if (at === -1) return { text: formatted, caret: formatted.length };
  return { text: formatted.slice(0, at) + formatted.slice(at + 1), caret: at };
}
