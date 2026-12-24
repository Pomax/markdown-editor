/**
 * @fileoverview The macOS side of the WebKit test harness. WKWebView has
 * no inspector server to connect to and macOS has no virtual display, so
 * both of what WebviewPage needs go through the app's test hooks: MacInspector
 * evaluates script in the page, and MacInput sends key and mouse events to
 * the app's window inside its own process, which leaves the real pointer
 * and keyboard alone.
 */

/**
 * Evaluates script in the app's page through the test hooks.
 */
export class MacInspector {
  /** @type {import('./tauri-app.js').TauriApp} */
  #app;

  /** @type {string | undefined} */
  #window;

  /** @type {() => void} */
  #markClosed = () => {};

  /**
   * How much init script the app has been given.
   * @type {number}
   */
  #initScriptLength = 0;

  /** @type {Promise<void>} */
  closed;

  /**
   * @param {import('./tauri-app.js').TauriApp} app
   * @param {string} [window] - The label of the window, when it is not the main one.
   */
  constructor(app, window) {
    this.#app = app;
    this.#window = window;
    this.closed = new Promise((resolve) => {
      this.#markClosed = resolve;
    });
  }

  /**
   * Evaluates an expression in the page, waits for it if it is a promise,
   * and resolves with its value. A page that unloads meanwhile fails the
   * call with the error WebviewPage retries on.
   * @param {string} expression
   * @returns {Promise<any>}
   */
  async evaluate(expression) {
    try {
      return await this.#app.evaluate(expression, this.#window);
    } catch (error) {
      if (String(error).includes(`page unloaded`)) {
        throw new Error(`Cannot find context: the page unloaded`);
      }
      throw error;
    }
  }

  /**
   * Runs the inspector commands WebviewPage sends that have a macOS form.
   * WebviewPage sends every init script so far each time, and WebKit keeps
   * the ones it was given, so only the new part is added.
   * @param {string} method
   * @param {{ source?: string }} [params]
   * @returns {Promise<any>}
   */
  async send(method, params = {}) {
    if (method === `Page.enable`) return {};
    if (method === `Page.reload`) return this.evaluate(`void location.reload()`);
    if (method === `Page.setBootstrapScript`) {
      const source = params.source ?? ``;
      const added = source.slice(this.#initScriptLength);
      this.#initScriptLength = source.length;
      return this.#app.input(`initScript`, [added]);
    }
    throw new Error(`the macOS harness does not support ${method}`);
  }

  /** Marks the connection closed. */
  close() {
    this.#markClosed();
  }
}

/**
 * What the specs' Home and End mean, moving the caret along its line, as
 * macOS writes it: the Home and End keys only scroll there.
 * @type {Record<string, string>}
 */
export const LINE_KEYS = { Home: `Meta+ArrowLeft`, End: `Meta+ArrowRight` };

/**
 * The shortcuts of the Edit menu, which AppKit does not send to the menu
 * of an app that is not active.
 * @type {RegExp}
 */
const EDIT_KEY = /^Meta\+([acvx])$/;

/**
 * Has the page keep the next keydown it gets of a key that is not Meta,
 * which comes before it as it is pressed and held.
 * @type {string}
 */
const KEEP_NEXT_KEYDOWN = `(() => {
  window.__editKeydown = undefined;
  const keep = (event) => {
    if (event.key === 'Meta') return;
    window.__editKeydown = event;
    removeEventListener('keydown', keep, true);
  };
  addEventListener('keydown', keep, true);
})()`;

/**
 * Whether the page left the keydown it kept alone, with nothing preventing
 * its default, once the page has it, or after a second without one.
 * @type {string}
 */
const LEFT_ALONE = `new Promise((resolve) => {
  const deadline = Date.now() + 1000;
  const check = () => {
    const event = window.__editKeydown;
    if (event || Date.now() >= deadline) resolve(event?.defaultPrevented === false);
    else setTimeout(check, 10);
  };
  check();
})`;

/**
 * Sends input to one of the app's windows through the test hooks.
 */
export class MacInput {
  /** @type {import('./tauri-app.js').TauriApp} */
  #app;

  /** @type {string | undefined} */
  #window;

  /**
   * @param {import('./tauri-app.js').TauriApp} app
   * @param {string} [window] - The label of the window, when it is not the main one.
   */
  constructor(app, window) {
    this.#app = app;
    this.#window = window;
  }

  /**
   * Runs one input command and resolves with its answer. A shortcut of the
   * Edit menu goes to the page first, and when the page leaves it alone,
   * the menu's command runs, as AppKit does in the app the user is in.
   * @param {string} command
   * @param {...(string | number)} args
   * @returns {Promise<any>}
   */
  async run(command, ...args) {
    const letter = command === `keys` && args.length === 1 && EDIT_KEY.exec(String(args[0]))?.[1];
    if (letter) await this.#app.evaluate(KEEP_NEXT_KEYDOWN, this.#window);
    const sent = args.map((arg) => (command === `keys` && LINE_KEYS[arg]) || String(arg));
    const answer = await this.#app.input(command, sent, this.#window);
    if (letter && (await this.#app.evaluate(LEFT_ALONE, this.#window))) {
      await this.#app.input(`edit`, [letter], this.#window);
    }
    return answer;
  }
}

/**
 * The line WebKit writes to the app's error output each time a page asks
 * for a frame while its window is on no display, as the pages of the hidden
 * windows the tests run with do. WebKit took the line out of its general
 * output in 2025 (bugs.webkit.org 279830); it says nothing about the app.
 * @type {string}
 */
const NO_DISPLAY_LINE = `RemoteLayerTreeDrawingAreaProxyMac::scheduleDisplayLink(): page has no displayID`;

/**
 * Passes the app's error output on, a whole line at a time, without the
 * lines that are NO_DISPLAY_LINE. What is left without a line end when the
 * output ends is passed on then.
 * @param {{ on(event: string, listener: (chunk?: Buffer) => void): unknown }} output - The app's error output.
 * @param {(text: string) => unknown} write - Takes what is passed on.
 */
export function passErrors(output, write) {
  let pending = ``;
  output.on(`data`, (chunk) => {
    const lines = (pending + String(chunk)).split(`\n`);
    pending = lines.pop() ?? ``;
    for (const line of lines) {
      if (line !== NO_DISPLAY_LINE) write(`${line}\n`);
    }
  });
  output.on(`end`, () => {
    if (pending && pending !== NO_DISPLAY_LINE) write(pending);
    pending = ``;
  });
}
