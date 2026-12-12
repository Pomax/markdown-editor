/**
 * @fileoverview What mermaid's parser uses of the language server packages
 * of VS Code, in place of those packages in the mermaid bundle: tokens that
 * tell a parse it is cancelled, an event emitter, an error with a code, the
 * text a parse reads, and the URI that names it.
 */

/**
 * @template T
 * @typedef {(listener: (value: T) => void) => { dispose: () => void }} Event
 */

/** @template T */
export class Emitter {
  constructor() {
    /** @type {Set<(value: T) => void>} */
    this.listeners = new Set();
    /** @type {Event<T>} */
    this.event = (listener) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
  }

  /** @param {T} value */
  fire(value) {
    for (const listener of [...this.listeners]) listener(value);
  }

  dispose() {
    this.listeners.clear();
  }
}

export const CancellationToken = {
  None: Object.freeze({
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose() {} }),
  }),

  /**
   * Whether a value is a cancellation token.
   * @param {any} value
   * @returns {boolean}
   */
  is: (value) =>
    typeof value?.isCancellationRequested === `boolean` && !!value.onCancellationRequested,
};

export class CancellationTokenSource {
  constructor() {
    /** @type {Emitter<void>} */
    this.emitter = new Emitter();
    this.token = {
      isCancellationRequested: false,
      onCancellationRequested: this.emitter.event,
    };
  }

  cancel() {
    if (this.token.isCancellationRequested) return;
    this.token.isCancellationRequested = true;
    this.emitter.fire();
  }

  dispose() {
    this.emitter.dispose();
  }
}

/**
 * A place in a text: its line, and its place in that line, from 0.
 * @typedef {{ line: number, character: number }} Place
 */

export const Position = {
  /**
   * @param {number} line
   * @param {number} character
   * @returns {Place}
   */
  create: (line, character) => ({ line, character }),
};

export const Range = {
  /**
   * @param {Place} start
   * @param {Place} end
   */
  create: (start, end) => ({ start, end }),
};

export const TextDocument = {
  /**
   * A text with a URI, read by offset or by position.
   * @param {string} uri
   * @param {string} languageId
   * @param {number} version
   * @param {string} text
   */
  create(uri, languageId, version, text) {
    const lines = [0, ...[...text.matchAll(/\r\n?|\n/g)].map((end) => end.index + end[0].length)];
    /** @param {Place} place */
    const offsetAt = ({ line, character }) =>
      Math.min((lines[line] ?? text.length) + character, lines[line + 1] ?? text.length);
    return {
      uri,
      languageId,
      version,
      lineCount: lines.length,
      offsetAt,
      /** @param {{ start: Place, end: Place }} [range] */
      getText: (range) => (range ? text.slice(offsetAt(range.start), offsetAt(range.end)) : text),
      /**
       * @param {number} offset
       * @returns {Place}
       */
      positionAt(offset) {
        const after = lines.findIndex((start) => start > offset);
        const line = (after < 0 ? lines.length : after) - 1;
        return { line, character: Math.min(offset, text.length) - lines[line] };
      },
    };
  },
};

export class URI {
  /**
   * @param {string} scheme
   * @param {string} path
   */
  constructor(scheme, path) {
    this.scheme = scheme;
    this.path = path;
  }

  /**
   * The URI a text is, of a scheme and a path, as the parser names its
   * texts.
   * @param {string} text
   * @returns {URI}
   */
  static parse(text) {
    const [, scheme = `file`, path] = /^(?:([^:/?#]+):)?(.*)$/s.exec(text) ?? [];
    return new URI(scheme, path ?? ``);
  }

  toString() {
    return `${this.scheme}:${this.path}`;
  }
}

export const Utils = {
  /** @param {URI} uri */
  basename: (uri) => uri.path.split(`/`).pop() ?? ``,
  /** @param {URI} uri */
  extname: (uri) => /[^/](\.[^./]*)$/.exec(uri.path)?.[1] ?? ``,
  /** @param {URI} uri */
  dirname: (uri) => new URI(uri.scheme, uri.path.replace(/\/[^/]*$/, ``)),
  /**
   * @param {URI} uri
   * @param {string[]} parts
   */
  joinPath: (uri, ...parts) => new URI(uri.scheme, [uri.path, ...parts].join(`/`)),
  /**
   * @param {URI} uri
   * @param {string[]} parts
   */
  resolvePath: (uri, ...parts) => new URI(uri.scheme, [uri.path, ...parts].join(`/`)),
};

export const LSPErrorCodes = { ServerCancelled: -32802, RequestFailed: -32803 };

export class ResponseError extends Error {
  /**
   * @param {number} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
