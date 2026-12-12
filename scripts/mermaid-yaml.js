/**
 * @fileoverview Reads the YAML in mermaid diagrams, in place of js-yaml in
 * the mermaid bundle: the settings above a diagram, and the `@{ ... }` of a
 * node. It reads mappings, lists, both in their block and their `{}` and
 * `[]` forms, quoted, plain, `|` and `>` text, numbers, booleans, null and
 * comments, and no anchors, aliases or tags. Its errors have the name,
 * `reason` and `mark` mermaid reads from js-yaml's.
 */

/** What mermaid passes to `load`, which reads only this schema. */
export const JSON_SCHEMA = `json`;

/** What each escape in double-quoted text stands for. */
const ESCAPES = /** @type {Record<string, string>} */ ({
  0: `\0`,
  b: `\b`,
  e: `\x1b`,
  f: `\f`,
  n: `\n`,
  r: `\r`,
  t: `\t`,
  v: `\v`,
});

/** How many hex digits follow each escape that gives a character's code. */
const CODE_LENGTHS = /** @type {Record<string, number>} */ ({ x: 2, u: 4, U: 8 });

/**
 * The value of unquoted text: null, a boolean, a number or the text.
 * @param {string} text
 * @returns {unknown}
 */
function plainValue(text) {
  if (/^(~|null|Null|NULL)?$/.test(text)) return null;
  if (/^(true|True|TRUE)$/.test(text)) return true;
  if (/^(false|False|FALSE)$/.test(text)) return false;
  if (/^[-+]?(0x[\da-fA-F]+|0o[0-7]+|0b[01]+)$/.test(text)) {
    const size = Number(text.replace(/^[-+]/, ``));
    return text.startsWith(`-`) ? -size : size;
  }
  if (/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(text)) return Number(text);
  return text;
}

/**
 * Text with each line break in it as YAML reads it: one becomes a space,
 * and each one after it stays.
 * @param {string} text
 * @returns {string}
 */
function fold(text) {
  return text.replace(/[ \t]*\n[ \t]*((?:\n[ \t]*)*)/g, (_, more) =>
    more ? more.replace(/[ \t]/g, ``) : ` `,
  );
}

/** Reads one YAML document. */
class Reader {
  /** @param {string} text */
  constructor(text) {
    this.text = text.replace(/\r\n?/g, `\n`);
    this.at = 0;
  }

  /**
   * @param {string} reason
   * @returns {never}
   */
  fail(reason) {
    const before = this.text.slice(0, this.at).split(`\n`);
    const line = before.length - 1;
    const column = before[line].length;
    const error = new Error(`${reason} (${line + 1}:${column + 1})`);
    throw Object.assign(error, { name: `YAMLException`, reason, mark: { line, column } });
  }

  /** The column of the character being read. */
  get column() {
    return this.at - (this.text.lastIndexOf(`\n`, this.at - 1) + 1);
  }

  /** The character being read, or an empty string at the end. */
  get char() {
    return this.text[this.at] ?? ``;
  }

  /**
   * Skips spaces and a comment, and line breaks too when told to.
   * @param {boolean} lines
   */
  skip(lines) {
    const blank = lines ? /(?:\s+|(?<=^|\s)#[^\n]*)*/y : /[ \t]*(?:(?<=^|\s)#[^\n]*)?/y;
    blank.lastIndex = this.at;
    this.at += blank.exec(this.text)?.[0].length ?? 0;
  }

  /** @returns {unknown} */
  document() {
    this.skip(true);
    if (/^---(?=\s|$)/.test(this.text.slice(this.at, this.at + 4))) {
      this.at += 3;
      this.skip(true);
    }
    if (!this.char) return undefined;
    const value = this.node(-1);
    this.skip(true);
    if (this.char) this.fail(`end of the stream or a document separator is expected`);
    return value;
  }

  /**
   * The value that starts here, which belongs to something indented by
   * `indent`.
   * @param {number} indent
   * @returns {unknown}
   */
  node(indent) {
    if (/^-(?=\s|$)/.test(this.text.slice(this.at, this.at + 2))) return this.list();
    const start = this.at;
    const isMapping = this.key() !== null;
    this.at = start;
    return isMapping ? this.mapping() : this.scalar(indent);
  }

  /**
   * The key that starts here, up to and with its colon, or null when there
   * is none on this line.
   * @returns {string | null}
   */
  key() {
    if (this.char === `"` || this.char === `'`) {
      const key = this.quoted();
      this.skip(false);
      if (!/^:(?=\s|$)/.test(this.text.slice(this.at, this.at + 2))) return null;
      this.at += 1;
      return key;
    }
    const plain = /(?![[\]{},#&*!|>%@`])[^\n]*?(?=[ \t]*:(?:\s|$))/y;
    plain.lastIndex = this.at;
    const key = plain.exec(this.text)?.[0];
    if (!key || / #/.test(key)) return null;
    this.at = this.text.indexOf(`:`, this.at + key.length) + 1;
    return key;
  }

  /**
   * Sets a key of a mapping, once.
   * @param {Record<string, unknown>} mapping
   * @param {string} key
   * @param {unknown} value
   */
  set(mapping, key, value) {
    if (Object.hasOwn(mapping, key)) this.fail(`duplicated mapping key`);
    Object.defineProperty(mapping, key, {
      value,
      configurable: true,
      enumerable: true,
      writable: true,
    });
  }

  /**
   * The value after a key or a dash of something at `column`: on the same
   * line, or further in on the lines below it.
   * @param {number} column
   * @param {boolean} listsAlign - Whether a list at the same column is it.
   * @returns {unknown}
   */
  entry(column, listsAlign) {
    this.skip(false);
    if (this.char && this.char !== `\n`) {
      return listsAlign ? this.scalar(column) : this.node(column);
    }
    this.skip(true);
    const isList = listsAlign && /^-(?=\s|$)/.test(this.text.slice(this.at, this.at + 2));
    const inside = this.column > column || (isList && this.column === column);
    return this.char && inside ? this.node(column) : null;
  }

  /**
   * Moves to the next entry of a mapping or list at `column`.
   * @param {number} column
   * @returns {boolean} Whether there is one.
   */
  more(column) {
    const onNewLine = /\n[ \t]*$/.test(this.text.slice(0, this.at));
    this.skip(false);
    if (!onNewLine && this.char && this.char !== `\n`) this.fail(`a line break is expected`);
    this.skip(true);
    if (this.char && this.column > column) this.fail(`bad indentation of a mapping entry`);
    return !!this.char && this.column === column;
  }

  /** @returns {Record<string, unknown>} */
  mapping() {
    const { column } = this;
    /** @type {Record<string, unknown>} */
    const mapping = {};
    do {
      const key = this.key();
      if (key === null) return this.fail(`a mapping entry is expected`);
      this.set(mapping, key, this.entry(column, true));
    } while (this.more(column));
    return mapping;
  }

  /** @returns {unknown[]} */
  list() {
    const { column } = this;
    const list = [];
    do {
      if (!/^-(?=\s|$)/.test(this.text.slice(this.at, this.at + 2))) break;
      this.at += 1;
      list.push(this.entry(column, false));
    } while (this.more(column));
    return list;
  }

  /**
   * A value that is not a block mapping or list.
   * @param {number} indent
   * @returns {unknown}
   */
  scalar(indent) {
    if (this.char === `{` || this.char === `[`) return this.flow();
    if (this.char === `"` || this.char === `'`) return this.quoted();
    if (this.char === `|` || this.char === `>`) return this.block(indent);
    if (/[\]},&*!%@`]/.test(this.char)) this.fail(`unexpected character`);
    const lines = [this.plainLine()];
    for (;;) {
      const end = this.at;
      this.skip(true);
      const start = this.at;
      const continues = this.char && this.column > indent && start > end && this.key() === null;
      this.at = continues ? start : end;
      if (!continues || this.text.slice(end, start).includes(`#`)) {
        this.at = end;
        break;
      }
      lines.push(this.text.slice(end, start).replace(/[^\n]/g, ``), this.plainLine());
    }
    return plainValue(fold(lines.join(``)));
  }

  /** The rest of a line of unquoted text, without a comment after it. */
  plainLine() {
    const line = /[^\n]*?(?=[ \t]*(?:\n|$|[ \t]#))/y;
    line.lastIndex = this.at;
    const text = line.exec(this.text)?.[0] ?? ``;
    if (/:(\s|$)/.test(text)) this.fail(`bad indentation of a mapping entry`);
    this.at += text.length;
    return text;
  }

  /** @returns {string} */
  quoted() {
    const quote = this.char;
    let text = ``;
    let from = ++this.at;
    for (; ; this.at++) {
      if (!this.char) this.fail(`unexpected end of the stream within a quoted scalar`);
      if (this.char === quote) {
        text += fold(this.text.slice(from, this.at));
        this.at += 1;
        if (quote === `"` || this.char !== `'`) return text;
        from = this.at;
      } else if (quote === `"` && this.char === `\\`) {
        text += fold(this.text.slice(from, this.at));
        this.at += 1;
        const escaped = this.text[this.at] ?? ``;
        const digits = CODE_LENGTHS[escaped] ?? 0;
        const code = this.text.slice(this.at + 1, this.at + 1 + digits);
        if (digits && !/^[\da-fA-F]+$/.test(code)) this.fail(`expected hexadecimal character`);
        if (digits) text += String.fromCodePoint(Number.parseInt(code, 16));
        else if (escaped !== `\n`) text += ESCAPES[escaped] ?? escaped;
        this.at += digits;
        from = this.at + 1;
      }
    }
  }

  /**
   * The text of the lines below a `|` or `>`, which are indented by more
   * than `indent`.
   * @param {number} indent
   * @returns {string}
   */
  block(indent) {
    const [header, style, keep] = /^([|>])([-+]?)/.exec(this.text.slice(this.at)) ?? [``];
    this.at += header.length;
    this.skip(false);
    if (this.char && this.char !== `\n`) this.fail(`a line break is expected`);
    const lines = [];
    let depth = 0;
    while (this.char === `\n`) {
      const end = this.text.indexOf(`\n`, this.at + 1);
      const line = this.text.slice(this.at + 1, end < 0 ? undefined : end);
      const spaces = /^ */.exec(line)?.[0].length ?? 0;
      if (line.trim() && !depth) depth = spaces;
      if (line.trim() && (spaces <= indent || spaces < depth)) break;
      lines.push(line.slice(depth));
      this.at = end < 0 ? this.text.length : end;
    }
    const all = lines.join(`\n`);
    const body = all.replace(/\s+$/, ``);
    const text =
      style === `>` ? body.replace(/\n+(?=[^\n ])/g, (breaks) => breaks.slice(1) || ` `) : body;
    if (keep === `-` || !body) return text;
    return keep === `+` ? `${text}${all.slice(body.length)}\n` : `${text}\n`;
  }

  /**
   * A `{}` mapping or `[]` list.
   * @returns {unknown}
   */
  flow() {
    const isMapping = this.char === `{`;
    const close = isMapping ? `}` : `]`;
    /** @type {Record<string, unknown>} */
    const mapping = {};
    /** @type {unknown[]} */
    const list = [];
    this.at += 1;
    for (;;) {
      this.skip(true);
      if (this.char === close) break;
      const key = this.flowValue();
      this.skip(true);
      if (isMapping) {
        const hasValue = this.text[this.at] === `:`;
        if (hasValue) {
          this.at += 1;
          this.skip(true);
        }
        this.set(mapping, String(key), hasValue ? this.flowValue() : null);
        this.skip(true);
      } else list.push(key);
      if (this.char === `,`) this.at += 1;
      else if (!this.char) this.fail(`unexpected end of the stream within a flow collection`);
      else if (this.char !== close) this.fail(`missed comma between flow collection entries`);
    }
    this.at += 1;
    return isMapping ? mapping : list;
  }

  /**
   * A key or value in a `{}` mapping or `[]` list.
   * @returns {unknown}
   */
  flowValue() {
    if (this.char === `{` || this.char === `[`) return this.flow();
    if (this.char === `"` || this.char === `'`) return this.quoted();
    const plain = /(?:(?!\s#|:(?=[\s,[\]{}]|$))[^,[\]{}])*/y;
    plain.lastIndex = this.at;
    const text = plain.exec(this.text)?.[0] ?? ``;
    if (!text && this.char !== `,` && this.char !== `}`) this.fail(`unexpected character`);
    this.at += text.length;
    return plainValue(fold(text.trim()));
  }
}

/**
 * The value of a YAML document, or undefined when it is empty.
 * @param {string} text
 * @returns {unknown}
 */
export function load(text) {
  return new Reader(text).document();
}
