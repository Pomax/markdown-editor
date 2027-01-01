/**
 * @fileoverview Shared helpers for the Tauri integration tests.
 *
 * Every test file that launches the app calls {@link launchApp} in its
 * `beforeAll` hook. It spawns the debug test binary (built by
 * build-test-app.js) with a per-launch DevTools port and webview
 * directory and the spec file's own settings directory, attaches
 * Playwright over the Chrome DevTools Protocol, and returns a
 * {@link TauriApp} for the main-process hooks plus the page.
 *
 * WebKitGTK has no DevTools Protocol, so on Linux each launch gets a
 * virtual X display of its own instead, and the page is a WebviewPage: the
 * part of Playwright's Page that the specs use, over WebKitGTK's own
 * inspector, with real X11 input. WKWebView has neither, so on macOS the
 * page is a WebviewPage over the app's test hooks, with key and mouse events
 * sent to the app's unseen window inside its own process.
 *
 * The standard viewport is the page of a 1920 × 1280 window so
 * layout-sensitive tests behave the same regardless of the runner's
 * physical screen.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import { TEST_APP_BINARY } from '../../scripts/build-test-app.js';
import { startServer, stopServer } from './test-http-server.js';
import { WebviewPage } from './webview-page.js';
import { MacInput, MacInspector, passErrors } from './mac-webview.js';
import { TauriApp } from './tauri-app.js';
import { WebKitInspector, passAppErrors } from './webkit-inspector.js';
import {
  DesktopInput,
  endLaunchRecording,
  followPageSizes,
  launchTraceEnvironment,
  pageSizes,
  removeAppSocket,
  reportDocumentsInTheMainWindow,
  startLaunchRecording,
  startLaunchTrace,
  traceLaunch,
  tracePageLoad,
} from './desktop-runner.js';
import { X11Input, displayEnvironment, startVirtualDisplay } from './x11-display.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const projectRoot = path.join(__dirname, `..`, `..`);

/**
 * The fixture image's absolute path, for documents whose images must load
 * in every webview: WebKitGTK can lay out an image that fails to load
 * with no width.
 */
export const FIXTURE_IMAGE = path.join(projectRoot, `test`, `fixtures`, `image.png`);

/**
 * The height of the app's top row, in CSS pixels, which the window's
 * content has above the page.
 */
export const TOP_ROW_HEIGHT = 49;

/**
 * The height of the app's tab bar, in CSS pixels, which the window's
 * content has below the page.
 */
export const TAB_BAR_HEIGHT = 32;

/**
 * Standard viewport: the page of a 1920×1280 window (typical desktop),
 * which is the window's content less the app's top row and its tab bar.
 */
export const VIEWPORT = { width: 1920, height: 1280 - TOP_ROW_HEIGHT - TAB_BAR_HEIGHT };

/**
 * Selects the wrapper of the document in a document's page, with the
 * document's page, table of contents and toolbar inside it.
 */
export const SHOWN_DOCUMENT = `.content-wrapper`;

/**
 * A script that records, in `window.firstDraw`, the toolbar's position, the
 * editor's view and whether the table of contents shows, as each is first
 * drawn, on a page it runs in before the page's own scripts.
 */
export const RECORD_FIRST_DRAW = `
  window.firstDraw = {};
  new MutationObserver(() => {
    const drawn = window.firstDraw;
    const toolbar = document.querySelector('.toolbar');
    if (toolbar && !('toolbar' in drawn)) drawn.toolbar = toolbar.dataset.position;
    const editor = document.querySelector('.editor');
    if (editor?.firstElementChild && !('view' in drawn)) drawn.view = editor.dataset.viewMode;
    const toc = document.querySelector('.toc-sidebar');
    if (toc?.querySelector('.toc-nav') && !('toc' in drawn)) drawn.toc = !toc.classList.contains('hidden');
  }).observe(document, { childList: true, subtree: true });
`;

/**
 * Platform-aware modifier key: Meta on macOS, Control everywhere else.
 * Use this for shortcuts like copy/paste/undo (Ctrl+C on Windows → Meta+C on macOS).
 */
const isMac = process.platform === `darwin`;
export const MOD = isMac ? `Meta` : `Control`;

/**
 * A letter key, pressed with {@link MOD} held, and with Shift or not.
 * @typedef {{ letter: string, shift: boolean }} LetterKey
 */

/**
 * The redo setting in each of its two states, with the key that redoes in
 * it and the key that does nothing.
 * @type {{ state: string, withShiftZ: boolean, redo: LetterKey, refused: LetterKey, rule: string }[]}
 */
export const REDO_SETTINGS = [
  {
    state: `on`,
    withShiftZ: true,
    redo: { letter: `Z`, shift: true },
    refused: { letter: `Y`, shift: false },
    rule: `Ctrl+Z undoes, Ctrl+Shift+Z redoes and Ctrl+Y does nothing`,
  },
  {
    state: `off`,
    withShiftZ: false,
    redo: { letter: `Y`, shift: false },
    refused: { letter: `Z`, shift: true },
    rule: `Ctrl+Z undoes, Ctrl+Y redoes and Ctrl+Shift+Z does nothing`,
  },
];

/**
 * Presses a letter key with {@link MOD} held.
 * @param {import('@playwright/test').Page} page
 * @param {LetterKey} key
 */
async function pressLetter(page, { letter, shift }) {
  await page.keyboard.press(`${MOD}+${shift ? `Shift+` : ``}${letter.toLowerCase()}`);
}

/**
 * Expects that a letter key does nothing when a modifier is held beside
 * {@link MOD} and Shift.
 * @param {import('@playwright/test').Page} page
 * @param {() => Promise<string>} read - Reads what the key would change.
 * @param {LetterKey} key
 */
async function expectNothingWithAnotherModifier(page, read, { letter, shift }) {
  const before = await read();
  for (const other of [`Alt`, isMac ? `Control` : `Meta`]) {
    await page.keyboard.press(`${other}+${MOD}+${shift ? `Shift+` : ``}${letter.toLowerCase()}`);
    await page.waitForTimeout(50);
    expect(await read()).toBe(before);
  }
}

/**
 * Sends the focused element the press of a letter key with {@link MOD}
 * held, as an event that has the letter in the case that Shift does not
 * give it, and no codes.
 * @param {import('@playwright/test').Page} page
 * @param {LetterKey} key
 */
export async function pressLetterInOtherCase(page, { letter, shift }) {
  await page.evaluate(
    ({ key, shift, mac }) => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent(`keydown`, {
          key,
          ctrlKey: !mac,
          metaKey: mac,
          shiftKey: shift,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { key: shift ? letter.toLowerCase() : letter.toUpperCase(), shift, mac: isMac },
  );
}

/**
 * Expects that, after an edit, undo works, the key that a state of the redo
 * setting refuses does nothing, and the key that it chooses redoes, by the
 * letters that are pressed, whatever their case, and with exactly the
 * modifiers that they have.
 * @param {import('@playwright/test').Page} page
 * @param {() => Promise<string>} read - Reads what was edited.
 * @param {{ redo: LetterKey, refused: LetterKey }} setting
 */
export async function expectUndoAndRedo(page, read, { redo, refused }) {
  const undo = { letter: `Z`, shift: false };
  const edited = await read();
  await expectNothingWithAnotherModifier(page, read, undo);
  for (const press of [pressLetter, pressLetterInOtherCase]) {
    await press(page, undo);
    await expect.poll(read).not.toBe(edited);
    const undone = await read();
    await press(page, refused);
    await page.waitForTimeout(200);
    expect(await read()).toBe(undone);
    await expectNothingWithAnotherModifier(page, read, redo);
    await press(page, redo);
    await expect.poll(read).toBe(edited);
  }
}

/**
 * Platform-aware modifier label for tooltip assertions.
 * Matches the display text produced by `formatShortcut()` in the renderer.
 */
export const MOD_LABEL = isMac ? `⌘` : `Ctrl`;

/**
 * Platform-aware Home key: Meta+ArrowLeft on macOS, Home everywhere else.
 * Moves the cursor to the beginning of the current line.
 */
export const HOME = isMac ? `Meta+ArrowLeft` : `Home`;

/**
 * Platform-aware End key: Meta+ArrowRight on macOS, End everywhere else.
 * Moves the cursor to the end of the current line.
 */
export const END = isMac ? `Meta+ArrowRight` : `End`;

/**
 * Whether the Linux tests run the app on the user's own desktop, with
 * TEST_ON_DESKTOP set, instead of on a virtual display: its window is
 * shown on the desktop at the size it opens at, and the input goes
 * through the desktop portal, with the desktop's own pointer and keyboard
 * focus.
 */
export const ON_DESKTOP = process.platform === `linux` && !!process.env.TEST_ON_DESKTOP;

/**
 * What {@link closeApp} undoes for each returned TauriApp: `detach` before
 * the app closes (the Playwright browser attached to its process, or on
 * Linux the inspector connection), and `release` after (on Linux, the
 * app, killed when it has not exited a second after closing, as when its
 * close was cancelled, and then its X11 runner and virtual display). Also
 * `openStyleEditor`, which attaches to the page of the Edit Style window,
 * `documentPages`, which gives the pages of the open documents that the
 * harness can reach: all of them over CDP, and on Linux and macOS only the
 * page it is attached to, and over CDP `follow`, which finds the pages of
 * new document windows and says whether the one of a window is found. For
 * a launch that was recorded, on Linux, `launch` has the video of the
 * screen and `sizes`, which gives the sizes the first document's page had.
 * @type {WeakMap<TauriApp, { detach: () => Promise<unknown>, release: () => Promise<void>, openStyleEditor: () => Promise<import('@playwright/test').Page>, documentPages: () => Promise<import('@playwright/test').Page[]>, follow?: (label: string | undefined) => Promise<boolean>, launch?: { video: string, sizes: () => Promise<import('./desktop-runner.js').PageSize[]> } }>}
 */
const attachments = new WeakMap();

/**
 * The recording of the app's launch: the video of the screen from before
 * the app was started until five seconds after, and `sizes`, which gives
 * the sizes the first document's page had since the harness attached to
 * it. Only a launch with `recordLaunch` has one, on Linux.
 * @param {TauriApp} app
 * @returns {{ video: string, sizes: () => Promise<import('./desktop-runner.js').PageSize[]> }}
 */
export function launchRecording(app) {
  const launch = attachments.get(app)?.launch;
  if (!launch) throw new Error(`the app's launch was not recorded`);
  return launch;
}

/**
 * The pages of the app's open documents that the harness can reach, without
 * the page of the spare window.
 * @param {TauriApp} app
 * @returns {Promise<import('@playwright/test').Page[]>}
 */
export function documentPages(app) {
  const attachment = attachments.get(app);
  if (!attachment) throw new Error(`the app is not attached`);
  return attachment.documentPages();
}

/**
 * What every launch started that must not outlive this worker process:
 * the apps and, on Linux, their virtual displays. A test that times out
 * never reaches its closeApp, so whatever is still running when the
 * worker exits is stopped then.
 * @type {Set<{ kill: () => unknown }>}
 */
const started = new Set();

process.on(`exit`, () => {
  for (const entry of started) {
    try {
      entry.kill();
    } catch {
      /* already gone */
    }
  }
});

/**
 * What one attempt at a launch gets: the app's arguments, whether its
 * window shows, whether the page keeps the window's own size, whether the
 * screen is recorded while the app starts, whether the app checks for a
 * running instance, its webview
 * and settings directories, and a list to push what undoes each step
 * onto, for a failed attempt.
 * @typedef {object} LaunchAttempt
 * @property {string[]} extraArgs
 * @property {boolean} visible
 * @property {boolean} keepWindowSize
 * @property {boolean} recordLaunch
 * @property {boolean} singleInstance
 * @property {string} webviewDir
 * @property {string} settingsDir
 * @property {(() => void)[]} cleanup
 */

/**
 * Resolves after the given number of milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Finds a free TCP port by binding port 0 and releasing it.
 * @returns {Promise<number>}
 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on(`error`, reject);
    server.listen(0, () => {
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      server.close(() => resolve(address.port));
    });
  });
}

/**
 * Whether the DevTools endpoint on the given port answers.
 * @param {number} port
 * @returns {Promise<boolean>}
 */
function probeDevtools(port) {
  return new Promise((resolve) => {
    const req = request({ host: `127.0.0.1`, port, path: `/json/version`, timeout: 500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on(`error`, () => resolve(false));
    req.on(`timeout`, () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

/**
 * Polls until the DevTools endpoint answers or the timeout elapses.
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
async function waitForDevtools(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeDevtools(port)) return;
    await delay(100);
  }
  throw new Error(`DevTools endpoint on port ${port} did not answer`);
}

/**
 * The URL ending of the Edit Style window's page.
 * @type {string}
 */
const STYLE_EDITOR_PAGE = `web/style-editor.html`;

/**
 * Returns the page whose URL has an ending, polling past any transient
 * blank page, or throws on timeout.
 * @param {import('@playwright/test').Browser} browser
 * @param {string} ending
 * @param {number} timeoutMs
 * @returns {Promise<import('@playwright/test').Page>}
 */
async function findPage(browser, ending, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (page.url().endsWith(ending)) return page;
      }
    }
    await delay(100);
  }
  throw new Error(`the page ${ending} did not appear`);
}

/**
 * The page of the app's Edit Style window, once its CSS editor is ready
 * and has the keyboard focus.
 * @param {TauriApp} app
 * @returns {Promise<import('@playwright/test').Page>}
 */
export async function styleEditorPage(app) {
  const attachment = attachments.get(app);
  if (!attachment) throw new Error(`the app is not attached`);
  const page = await attachment.openStyleEditor();
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const ready = await page
      .evaluate(
        () =>
          document.readyState === `complete` &&
          !!document.activeElement?.classList.contains(`cm-content`),
      )
      .catch(() => false);
    if (ready) return page;
    await delay(25);
  }
  throw new Error(`the CSS editor did not become ready`);
}

/**
 * Starts the test binary with a DevTools port, attaches Playwright over
 * CDP, and waits for the app page to be ready.
 * @param {LaunchAttempt} attempt
 * @returns {Promise<{ app: TauriApp, page: import('@playwright/test').Page }>}
 */
async function startOverDevtools({
  extraArgs,
  visible,
  keepWindowSize,
  singleInstance,
  webviewDir,
  settingsDir,
  cleanup,
}) {
  const port = await freePort();
  const child = spawn(TEST_APP_BINARY, extraArgs, {
    env: {
      ...process.env,
      TESTING: `1`,
      TESTING_WEBVIEW_DIR: webviewDir,
      TESTING_DEVTOOLS_PORT: String(port),
      TESTING_SETTINGS_DIR: settingsDir,
      ...(visible ? { TESTING_VISIBLE: `1` } : {}),
      ...(singleInstance ? { TESTING_SINGLE_INSTANCE: `1` } : {}),
    },
    stdio: [`pipe`, `pipe`, `inherit`],
    windowsHide: true,
  });
  started.add(child);
  cleanup.push(() => child.kill());
  await waitForDevtools(port, 15000);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const app = new TauriApp(/** @type {any} */ (child));
  /**
   * The page of each document window, by the window's label.
   * @type {Map<string, import('@playwright/test').Page>}
   */
  const byLabel = new Map();
  /** @param {import('@playwright/test').Page} candidate */
  const register = async (candidate) => {
    if (!candidate.url().endsWith(`web/index.html`)) return;
    const label = await candidate
      .evaluate(
        () => /** @type {any} */ (window).__TAURI_INTERNALS__?.metadata?.currentWebview?.label,
      )
      .catch(() => undefined);
    if (typeof label !== `string`) return;
    byLabel.set(label, candidate);
    // The app answers the page's dialogs itself; with a listener present,
    // Playwright does not dismiss them before the app's answer arrives.
    candidate.on(`dialog`, () => {});
    if (!keepWindowSize) await candidate.setViewportSize(VIEWPORT).catch(() => {});
  };
  /**
   * Registers the pages of document windows not registered yet, and returns
   * whether a window's page is registered now.
   * @param {string | undefined} label
   * @returns {Promise<boolean>}
   */
  const follow = async (label) => {
    const known = new Set(byLabel.values());
    for (const context of browser.contexts()) {
      for (const candidate of context.pages()) {
        if (!known.has(candidate)) await register(candidate);
      }
    }
    return !!label && byLabel.has(label);
  };
  const first = await findPage(browser, `web/index.html`, 15000);
  await first.waitForFunction(() => document.readyState === `complete`);
  await register(first);
  if (!keepWindowSize) await first.setViewportSize(VIEWPORT);
  // The page the tests use is the active document's: each use of it goes
  // to the page of the window of the document the app last showed.
  const page = new Proxy(first, {
    get: (_first, property) => {
      const current = byLabel.get(app.activeWindow ?? ``) ?? first;
      const value = Reflect.get(current, property, current);
      return typeof value === `function` ? value.bind(current) : value;
    },
  });
  attachments.set(app, {
    follow,
    detach: () => browser.close(),
    release: async () => {},
    openStyleEditor: () => findPage(browser, STYLE_EDITOR_PAGE, 4000),
    documentPages: async () => {
      await follow(undefined);
      const windows = await documentWindows(app);
      return [...byLabel]
        .filter(([label, candidate]) => windows.includes(label) && !candidate.isClosed())
        .map(([, candidate]) => candidate);
    },
  });
  await waitForShownDocument(app);
  return { app, page };
}

/**
 * Starts the test binary on Linux on a virtual X display of its own, which
 * has no GPU, so with software rendering and with Skia drawing on the CPU
 * (through software GL, Skia takes over a second to draw the page's first
 * two frames, and input sent meanwhile reaches the page late), with
 * WebKitGTK's inspector on a
 * port of its own and its webview data in the webview directory, attaches
 * a WebviewPage to its page, and gives the
 * window the input focus. The window is mapped on that display, since
 * WebKitGTK stops rendering the page of a hidden window, so the standard
 * viewport is set by resizing the window.
 *
 * With `visible`, for the real-input specs, the app starts on the desktop
 * the user sits at instead, in the environment a user starts it in but
 * with what EGL and Mesa log kept out of the test output, and answers the
 * serving runner, which sends its input through the desktop.
 * @param {LaunchAttempt} attempt
 * @returns {Promise<{ app: TauriApp, page: import('@playwright/test').Page }>}
 */
async function startOnLinux({
  extraArgs,
  visible,
  keepWindowSize,
  recordLaunch,
  singleInstance,
  webviewDir,
  settingsDir,
  cleanup,
}) {
  const display =
    visible || ON_DESKTOP
      ? { name: process.env.DISPLAY ?? ``, stop: () => {} }
      : await startVirtualDisplay();
  started.add({ kill: display.stop });
  cleanup.push(() => display.stop());
  const port = await freePort();
  const recording = visible ? await startLaunchRecording(webviewDir, recordLaunch) : undefined;
  startLaunchTrace();
  const spawned = performance.now();
  const appStarted = Date.now();
  const child = spawn(TEST_APP_BINARY, extraArgs, {
    env: {
      ...(visible
        ? {
            ...process.env,
            TESTING_ON_DESKTOP: `1`,
            EGL_LOG_LEVEL: `fatal`,
            MESA_LOG_FILE: `/dev/null`,
          }
        : displayEnvironment(display)),
      XDG_DATA_HOME: webviewDir,
      XDG_CACHE_HOME: webviewDir,
      WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${port}`,
      TESTING: `1`,
      TESTING_VISIBLE: `1`,
      TESTING_SETTINGS_DIR: settingsDir,
      ...(singleInstance ? { TESTING_SINGLE_INSTANCE: `1` } : {}),
      ...launchTraceEnvironment(appStarted),
    },
    stdio: [`pipe`, `pipe`, `pipe`],
  });
  passAppErrors(child.stderr, (text) => process.stderr.write(text));
  started.add(child);
  cleanup.push(() => child.kill());
  if (visible) cleanup.push(() => removeAppSocket(child.pid ?? 0));
  const exited = new Promise((resolve) => child.once(`exit`, resolve));
  const inspector = await WebKitInspector.connect(port, `web/index.html`, 15000);
  traceLaunch(`the app starts and its inspector lists the document's page`, spawned);
  cleanup.push(() => inspector.close());
  const app = new TauriApp(/** @type {any} */ (child));
  const input = visible
    ? /** @type {any} */ (new DesktopInput(child.pid ?? 0))
    : new X11Input(display.name, child.pid ?? 0, { desktop: ON_DESKTOP });
  cleanup.push(() => input.close());
  if (visible) reportDocumentsInTheMainWindow(app, input);
  /**
   * The page object of a document window's page.
   * @param {WebKitInspector} connection
   * @returns {WebviewPage}
   */
  const documentPage = (connection) =>
    new WebviewPage(connection, input, {
      url: connection.url,
      resizeWindow: (bounds) => app.setWindowBounds(bounds),
      below: TAB_BAR_HEIGHT,
      checksClickTarget: true,
    });
  const first = documentPage(inspector);
  await followPageSizes(first, !!recording);
  const loading = performance.now();
  await first.waitForFunction(() => document.readyState === `complete`);
  traceLaunch(`the document's page finishes loading`, loading);
  if (recording) await endLaunchRecording(recording, appStarted);
  await tracePageLoad(first, appStarted);
  // On the desktop the launch sends no input: a spec brings the app to the
  // front itself, once the runner knows where the app is.
  if (!visible) await first.focusWindow();
  if (!keepWindowSize && !ON_DESKTOP) await first.setViewportSize(VIEWPORT);
  /**
   * The page of each document window, by the window's label.
   * @type {Map<string, WebviewPage>}
   */
  const byLabel = new Map();
  /**
   * The inspector's paths of the pages that are in `byLabel`: a page takes
   * one inspector connection.
   * @type {Set<string>}
   */
  const attached = new Set();
  /**
   * Keeps a document window's page by its window's label, and returns
   * whether the page has said which window it is in.
   * @param {WebviewPage} candidate
   * @param {string} listedPath
   * @returns {Promise<boolean>}
   */
  const register = async (candidate, listedPath) => {
    const label = await candidate
      .evaluate(
        () => /** @type {any} */ (window).__TAURI_INTERNALS__?.metadata?.currentWebview?.label,
      )
      .catch(() => undefined);
    if (typeof label !== `string`) return false;
    byLabel.set(label, candidate);
    attached.add(listedPath);
    return true;
  };
  await register(first, inspector.path);
  /**
   * Attaches to the pages of document windows not attached to yet, and
   * returns whether a window's page is attached to now.
   * @param {string | undefined} label
   * @returns {Promise<boolean>}
   */
  const follow = async (label) => {
    for (const listed of await WebKitInspector.listed(port, `web/index.html`)) {
      if (attached.has(listed.path) || listed.path === inspector.path) continue;
      const connection = await WebKitInspector.open(port, listed, 4000).catch(() => undefined);
      if (!connection) continue;
      if (!(await register(documentPage(connection), listed.path))) connection.close();
    }
    return !!label && byLabel.has(label);
  };
  // The page the tests use is the active document's: each use of it goes
  // to the page of the window of the document the app last showed.
  const page = new Proxy(first, {
    get: (_first, property) => {
      const current = byLabel.get(app.activeWindow ?? ``) ?? first;
      const value = Reflect.get(current, property, current);
      return typeof value === `function` ? value.bind(current) : value;
    },
  });
  const styleInput = new X11Input(display.name, child.pid ?? 0, {
    desktop: ON_DESKTOP,
    title: `Edit Style`,
  });
  attachments.set(app, {
    follow,
    launch: recording && { video: recording.video, sizes: () => pageSizes(first) },
    documentPages: async () => {
      await follow(undefined);
      const windows = await documentWindows(app);
      return /** @type {any[]} */ (
        windows.map((label) => byLabel.get(label)).filter((known) => known !== undefined)
      );
    },
    detach: async () => {
      for (const known of new Set([first, ...byLabel.values()])) known.disconnect();
    },
    release: async () => {
      await Promise.race([exited, delay(1000)]);
      child.kill();
      await Promise.race([exited, delay(1000)]);
      input.close();
      styleInput.close();
      display.stop();
      if (visible) removeAppSocket(child.pid ?? 0);
    },
    openStyleEditor: async () => {
      const styleInspector = await WebKitInspector.connect(port, STYLE_EDITOR_PAGE, 4000);
      const stylePage = new WebviewPage(styleInspector, styleInput, {
        url: styleInspector.url,
        resizeWindow: async () => {},
      });
      return /** @type {any} */ (stylePage);
    },
  });
  return { app, page: /** @type {any} */ (page) };
}

/**
 * Waits until pointer input reaches a page that has just started, which
 * WebKit drops after launch until the pointer has moved over the page, by
 * moving the pointer until the page reports seeing it, for at most a
 * second.
 * @param {TauriApp} app
 * @param {WebviewPage} page
 * @returns {Promise<void>}
 */
async function waitForPageInput(app, page) {
  const moves = () => page.evaluateWithHarness(`return harness.seen.mousemove;`);
  const before = await moves();
  const deadline = Date.now() + 1_000;
  for (let x = 1; Date.now() < deadline; x += 1) {
    await app.input(`move`, [String(x), `1`]);
    await delay(25);
    if ((await moves()) > before) return;
  }
}

/**
 * Starts the test binary on macOS, attaches a WebviewPage to its page over
 * the test hooks, and gives the window the input focus.
 * @param {LaunchAttempt} attempt
 * @returns {Promise<{ app: TauriApp, page: import('@playwright/test').Page }>}
 */
async function startOnMac({
  extraArgs,
  visible,
  keepWindowSize,
  singleInstance,
  settingsDir,
  cleanup,
}) {
  const child = spawn(TEST_APP_BINARY, extraArgs, {
    env: {
      ...process.env,
      TESTING: `1`,
      TESTING_SETTINGS_DIR: settingsDir,
      ...(visible ? { TESTING_VISIBLE: `1` } : {}),
      ...(singleInstance ? { TESTING_SINGLE_INSTANCE: `1` } : {}),
    },
    stdio: [`pipe`, `pipe`, `pipe`],
  });
  passErrors(child.stderr, (text) => process.stderr.write(text));
  started.add(child);
  cleanup.push(() => child.kill());
  const exited = new Promise((resolve) => child.once(`exit`, resolve));
  const app = new TauriApp(/** @type {any} */ (child));
  await expect.poll(() => app.activeWindow, { timeout: 15_000 }).toBeTruthy();
  const inspector = new MacInspector(app);
  exited.then(() => inspector.close());
  const page = new WebviewPage(
    /** @type {any} */ (inspector),
    /** @type {any} */ (new MacInput(app)),
    {
      url: `tauri://localhost/web/index.html`,
      resizeWindow: async ({ width, height }) => {
        const ratio = await app.evaluate(`window.devicePixelRatio`);
        const bars = Math.round((TOP_ROW_HEIGHT + TAB_BAR_HEIGHT) * ratio);
        return app.input(`resize`, [String(width), String(height + bars)]);
      },
      inputWaitMs: 4_000,
    },
  );
  await page.waitForFunction(() => document.readyState === `complete`);
  await page.focusWindow();
  if (!keepWindowSize) await page.setViewportSize(VIEWPORT);
  await waitForPageInput(app, page);
  /**
   * The page of each open document's window, by the window's label.
   * @type {Map<string, WebviewPage>}
   */
  const byLabel = new Map();
  attachments.set(app, {
    documentPages: async () => {
      const windows = await documentWindows(app);
      for (const label of [...byLabel.keys()]) {
        if (!windows.includes(label)) byLabel.delete(label);
      }
      return windows.map((label) => {
        const known = byLabel.get(label);
        if (known) return /** @type {any} */ (known);
        const documentPage = new WebviewPage(
          /** @type {any} */ (new MacInspector(app, label)),
          /** @type {any} */ (new MacInput(app, label)),
          {
            url: `tauri://localhost/web/index.html`,
            resizeWindow: async () => {},
            inputWaitMs: 4_000,
          },
        );
        byLabel.set(label, documentPage);
        return /** @type {any} */ (documentPage);
      });
    },
    detach: async () => page.disconnect(),
    release: async () => {
      await Promise.race([exited, delay(1000)]);
      child.kill();
    },
    openStyleEditor: async () => {
      const stylePage = new WebviewPage(
        /** @type {any} */ (new MacInspector(app, `style-editor`)),
        /** @type {any} */ (new MacInput(app, `style-editor`)),
        {
          url: `tauri://localhost/${STYLE_EDITOR_PAGE}`,
          resizeWindow: async () => {},
          inputWaitMs: 4_000,
        },
      );
      return /** @type {any} */ (stylePage);
    },
  });
  return { app, page: /** @type {any} */ (page) };
}

/**
 * The way the test binary is started on this platform.
 * @type {(attempt: LaunchAttempt) => Promise<{ app: TauriApp, page: import('@playwright/test').Page }>}
 */
const startApp =
  process.platform === `linux`
    ? startOnLinux
    : process.platform === `darwin`
      ? startOnMac
      : startOverDevtools;

/**
 * How much longer the test or hook that launches the app may take, in
 * milliseconds: the time the three attempts of a launch can take together,
 * each of which waits up to 15 seconds for the app.
 */
const LAUNCH_ALLOWANCE = 50_000;

/**
 * The settings directory of the apps a spec file starts: one for the spec,
 * and another one for its apps that check for a running instance, which
 * those apps share with no other app.
 * @param {string} specFile - The path of the spec file.
 * @param {boolean} singleInstance - Whether the apps check for a running instance.
 * @returns {string}
 */
export function settingsDirOf(specFile, singleInstance) {
  const name = path.basename(specFile);
  return path.join(
    projectRoot,
    `test-results`,
    `settings`,
    singleInstance ? `${name}.single-instance` : name,
  );
}

/**
 * Launches the Tauri test binary, attaches to its page, waits for the app
 * page to be ready, and sets a predictable viewport.
 *
 * Each launch gets its own DevTools port (on Linux, its own inspector
 * port and virtual display) and webview directory; the settings directory
 * is shared per spec file so its launches see the same settings, all
 * under test-results/. Retries up to three times, and gives the test or
 * hook it is called from `LAUNCH_ALLOWANCE` more time, so that its
 * timeout does not end a launch that is still being tried.
 *
 * With `visible`, the test build shows its window, for the real-input
 * specs, and the page keeps the window's own size, so a point on the page
 * is the same point in the window. With `keepWindowSize`, the page keeps
 * the window's own size without the window showing, for specs that
 * measure the window itself. With `recordLaunch`, on Linux with `visible`,
 * the screen is recorded from before the app is started until five seconds
 * after, for `launchRecording`. An app the tests start does not check for
 * a running instance, so apps with the same settings directory run beside
 * each other; with `singleInstance` it does, for the specs that test that,
 * and has a settings directory of its own, as `settingsDirOf` gives it.
 *
 * @param {string[]} [extraArgs]  Additional CLI arguments (e.g. a file path).
 * @param {{ visible?: boolean, keepWindowSize?: boolean, recordLaunch?: boolean, singleInstance?: boolean }} [options]
 * @returns {Promise<{ app: TauriApp, page: import('@playwright/test').Page }>}
 */
export async function launchApp(
  extraArgs = [],
  { visible = false, keepWindowSize = visible, recordLaunch = false, singleInstance = false } = {},
) {
  const resultsDir = path.join(projectRoot, `test-results`);
  const settingsDir = settingsDirOf(test.info().file, singleInstance);
  const maxAttempts = 3;
  test.info().setTimeout(test.info().timeout + LAUNCH_ALLOWANCE);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    /** @type {(() => void)[]} */
    const cleanup = [];
    try {
      const webviewDir = path.join(
        resultsDir,
        `webview`,
        `${process.pid}-${Date.now()}-${attempt}`,
      );
      mkdirSync(webviewDir, { recursive: true });
      mkdirSync(settingsDir, { recursive: true });
      return await startApp({
        extraArgs,
        visible,
        keepWindowSize,
        recordLaunch,
        singleInstance,
        webviewDir,
        settingsDir,
        cleanup,
      });
    } catch (err) {
      for (const undo of cleanup.reverse()) {
        try {
          undo();
        } catch {
          /* ignore */
        }
      }
      if (attempt === maxAttempts) throw err;
    }
  }
  // Unreachable, but satisfies the type checker.
  throw new Error(`launchApp: max attempts exceeded`);
}

/**
 * Load a fixture file's content into the editor via the IPC bridge, then
 * wait for the editor DOM to settle.
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} fixtureContent  Raw markdown string to load.
 */
export async function loadContent(page, fixtureContent) {
  await page.waitForFunction(() => window.editorAPI !== undefined);
  await page.evaluate(async (content) => {
    await window.editorAPI?.setContent(content);
  }, fixtureContent);
  // Wait for the editor to settle — the selector depends on the active view.
  const isSource = await page
    .locator(`${SHOWN_DOCUMENT} .editor textarea`)
    .isVisible()
    .catch(() => false);
  if (isSource) {
    await page.locator(`${SHOWN_DOCUMENT} .editor textarea`).waitFor({ state: `visible` });
  } else {
    await page.waitForSelector(`${SHOWN_DOCUMENT} .editor [data-node-id]`);
  }
  await renderingSettled(page);
}

/**
 * Move focus away from the editor so that no node is "focused" in the
 * writing renderer.  Useful after switching view modes when
 * you need to assert that heading syntax is hidden.
 *
 * Clicks a coordinate outside the editor (on the surrounding container
 * padding) so that the full blur event sequence fires naturally.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function defocusEditor(page) {
  // In Firefox, clicking on a non-focusable element (like the
  // editor-container padding) does NOT move focus away from a
  // contenteditable.  Use the native DOM blur() API instead —
  // this fires the full blur / focusout event chain.
  await page.evaluate(() => /** @type {HTMLElement|null} */ (document.activeElement)?.blur());
  // Give the editor time to re-render.
  await page.waitForTimeout(200);
}

/**
 * Click on a locator inside the editor using real mouse coordinates.
 *
 * `locator.click()` dispatches a synthetic event that skips the real
 * browser event sequence (mousedown → selectionchange → mouseup → click).
 * This helper gets the bounding box and fires a real `page.mouse.click()`
 * at the centre of the part of the element inside the viewport, as
 * Playwright's own click does, so the full event chain fires.  An image
 * is first given time to finish loading (or fail), so its box is final.
 *
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} locator
 */
export async function clickInEditor(page, locator) {
  await locator.evaluate((el) =>
    el instanceof HTMLImageElement && !el.complete
      ? new Promise((resolve) => {
          el.addEventListener(`load`, resolve, { once: true });
          el.addEventListener(`error`, resolve, { once: true });
        })
      : undefined,
  );
  const box = await locator.boundingBox();
  if (!box) throw new Error(`clickInEditor: element not visible`);
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const left = Math.max(box.x, 0);
  const top = Math.max(box.y, 0);
  const right = Math.min(box.x + box.width, viewport.width);
  const bottom = Math.min(box.y + box.height, viewport.height);
  if (right <= left || bottom <= top) throw new Error(`clickInEditor: element not in view`);
  await page.mouse.click((left + right) / 2, (top + bottom) / 2);
}

/**
 * Clicks an element with Ctrl held, or Cmd on macOS.
 * @param {import('@playwright/test').Locator} element
 */
export async function modifierClick(element) {
  await element.evaluate((target, mac) => {
    target.dispatchEvent(
      new MouseEvent(`click`, { bubbles: true, cancelable: true, ctrlKey: !mac, metaKey: mac }),
    );
  }, isMac);
}

/**
 * Wait for an element matching the given CSS selector, then click it
 * directly via page.evaluate (bypassing Playwright's coordinate-based
 * click, which can be intercepted by overlapping elements).
 *
 * @param {import('@playwright/test').Page} page
 * @param {string} qs  CSS selector
 */
export async function clickQuerySelector(page, qs) {
  await page.waitForSelector(qs);
  await page.evaluate(
    (selector) => /** @type {HTMLElement} */ (document.querySelector(selector))?.click(),
    qs,
  );
}

/**
 * A box in CSS pixels.
 * @typedef {{ x: number, y: number, width: number, height: number }} Box
 */

/**
 * A tab as the app's tab bar draws it, with its boxes in CSS pixels of the
 * tab bar, and the height of a line of its label's text.
 * @typedef {object} DrawnTab
 * @property {string} id
 * @property {string} label
 * @property {string} title
 * @property {boolean} active
 * @property {boolean} modified
 * @property {Box} rect
 * @property {Box} labelRect
 * @property {Box} closeRect
 * @property {number} textHeight
 */

/**
 * A button as the app's top row draws it, with its box in CSS pixels of the
 * top row: a file button has a label and an icon of some strokes, and the
 * other buttons have a text.
 * @typedef {object} DrawnButton
 * @property {string} id
 * @property {string | null} label
 * @property {number | null} icon
 * @property {string | null} text
 * @property {boolean} enabled
 * @property {Box} rect
 */

/**
 * The tabs the app's tab bar shows, in order.
 * @param {TauriApp} app
 * @returns {Promise<DrawnTab[]>}
 */
export async function drawnTabs(app) {
  return (await app.bars.state()).tabBar.tabs;
}

/**
 * The labels of the tabs the app's tab bar shows, in order.
 * @param {TauriApp} app
 * @returns {Promise<string[]>}
 */
export async function tabLabels(app) {
  return (await drawnTabs(app)).map((tab) => tab.label);
}

/**
 * The label of the active tab in the app's tab bar.
 * @param {TauriApp} app
 * @returns {Promise<string | undefined>}
 */
export async function activeTabLabel(app) {
  return (await drawnTabs(app)).find((tab) => tab.active)?.label;
}

/**
 * The labels of the open documents' windows, which leave out the spare
 * window until a document takes it.
 * @param {TauriApp} app
 * @returns {Promise<string[]>}
 */
async function documentWindows(app) {
  /** @type {{ window: string }[]} */
  const documents = await app.documentsState();
  return documents.map((document) => document.window);
}

/**
 * The number of the app's windows that are not a document window: neither
 * an open document's own nor the spare one kept for the next document.
 * @param {TauriApp} app
 * @returns {Promise<number>}
 */
export async function windowsBesideDocuments(app) {
  const labels = await app.windowLabels();
  return labels.filter((label) => !label.startsWith(`document-`)).length;
}

/**
 * The number of the open documents' windows, without the spare one.
 * @param {TauriApp} app
 * @returns {Promise<number>}
 */
export async function documentWindowCount(app) {
  const labels = await app.windowLabels();
  const windows = await documentWindows(app);
  return labels.filter((label) => windows.includes(label)).length;
}

/**
 * Waits for the active document to be shown: its window is the visible
 * one, and the window the harness attaches to, whose page the harness has
 * found.
 * @param {TauriApp} app
 */
export async function waitForShownDocument(app) {
  await expect.poll(() => isShownDocument(app)).toBe(true);
}

/**
 * Whether the active document is shown: its window is the visible one, and
 * the window the harness attaches to, whose page the harness has found.
 * @param {TauriApp} app
 * @returns {Promise<boolean>}
 */
export async function isShownDocument(app) {
  const follow = attachments.get(app)?.follow;
  const documents = await app.documentsState();
  const active = documents.find((document) => document.active);
  if (!active || !active.visible || active.window !== app.activeWindow) return false;
  return follow ? await follow(active.window) : true;
}

/**
 * Opens a new, untitled document with File > New, and waits for its tab
 * and for it to be shown.
 * @param {TauriApp} app
 */
export async function newDocument(app) {
  const count = (await drawnTabs(app)).length;
  await app.menu.click([`File`, `New`]);
  await expect.poll(async () => (await drawnTabs(app)).length).toBe(count + 1);
  await waitForShownDocument(app);
}

/**
 * Has the backend open a file, as a dropped file is opened, and waits for
 * its tab to be the active one.
 * @param {TauriApp} app
 * @param {import('@playwright/test').Page} page
 * @param {string} filePath
 */
export async function openDocument(app, page, filePath) {
  const result = await page.evaluate(
    (file) => window.pageToBackendBridge.loadFilePath(file),
    filePath,
  );
  if (!result?.success) throw new Error(`openDocument: ${filePath} could not be read`);
  await expect.poll(() => activeTabLabel(app)).toBe(path.basename(filePath));
  await waitForShownDocument(app);
}

/**
 * Writes a document holding `content` to a file, in a folder that is made
 * when it is not there, and opens it as `openDocument` does. The file's
 * name is to be one no open document has.
 * @param {TauriApp} app
 * @param {import('@playwright/test').Page} page
 * @param {string} filePath
 * @param {string} content
 */
export async function openDocumentWith(app, page, filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
  await openDocument(app, page, filePath);
}

/**
 * The content of each of the shown document's top-level blocks.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>}
 */
export function topLevelBlocks(page) {
  return page.evaluate(() =>
    /** @type {any} */ (window).__editor.syntaxTree.children.map(
      (/** @type {any} */ node) => node.content,
    ),
  );
}

/**
 * Presses and releases the left button at the middle of a box of one of
 * the app's bars.
 * @param {TauriApp} app
 * @param {'top' | 'tabs'} bar
 * @param {Box} box
 */
export async function clickInBar(app, bar, box) {
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await app.bars.pointer(bar, `down`, at);
  await app.bars.pointer(bar, `up`, at);
}

/**
 * Clicks a tab in the app's tab bar, on its label: the tab at an index,
 * counted from the last tab when negative, or the first tab with a label.
 * @param {TauriApp} app
 * @param {number | string} which
 */
export async function clickTab(app, which) {
  const tabs = await drawnTabs(app);
  const tab = typeof which === `number` ? tabs.at(which) : tabs.find((t) => t.label === which);
  if (!tab) throw new Error(`clickTab: the tab bar has no tab ${which}`);
  await clickInBar(app, `tabs`, tab.labelRect);
  await expect
    .poll(async () => {
      /** @type {{ tabId: string, active: boolean }[]} */
      const documents = await app.documentsState();
      return documents.find((document) => document.active)?.tabId;
    })
    .toBe(tab.id);
  await waitForShownDocument(app);
}

/**
 * A button of the app's top row: `file-new`, `file-open`, `file-save`,
 * `allow-scripts`, `edit-style` or `view-switch`.
 * @param {TauriApp} app
 * @param {string} id
 * @returns {Promise<DrawnButton>}
 */
export async function topRowButton(app, id) {
  /** @type {DrawnButton[]} */
  const buttons = (await app.bars.state()).top.buttons;
  const button = buttons.find((b) => b.id === id);
  if (!button) throw new Error(`topRowButton: the top row has no button ${id}`);
  return button;
}

/**
 * Clicks a button of the app's top row, once it is enabled.
 * @param {TauriApp} app
 * @param {string} id
 */
export async function clickTopRowButton(app, id) {
  await expect.poll(async () => (await topRowButton(app, id)).enabled).toBe(true);
  await clickInBar(app, `top`, (await topRowButton(app, id)).rect);
}

/**
 * How far the page's size is from the room the window leaves it, in CSS
 * pixels, with that room's width: the page is to be as wide as the top
 * row, and as high as what is between the top row and the tab bar.
 * @param {TauriApp} app
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ width: number, height: number, roomWidth: number }>}
 */
export async function pageMisfit(app, page) {
  const { top, tabBarTop } = await app.bars.state();
  const size = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  return {
    width: Math.abs(size.width - top.width),
    height: Math.abs(size.height - (tabBarTop - top.height)),
    roomWidth: top.width,
  };
}

/**
 * Disconnects from the page and closes the Tauri app, killing the process
 * if it does not exit within the close timeout, then releases what the
 * launch held, such as the app's virtual display on Linux.
 *
 * @param {TauriApp} app
 */
export async function closeApp(app) {
  const attachment = attachments.get(app);
  if (attachment) {
    try {
      await attachment.detach();
    } catch {
      /* already disconnected */
    }
  }
  await app.close();
  await attachment?.release();
}

/**
 * Navigate the page to about:blank to clean up browser state between tests,
 * and have its browser context close without throwing, so that a test that
 * passed is never failed by Firefox throwing a "browserContext.close"
 * protocol error while Playwright closes the context after the test.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function resetPage(page) {
  const context = page.context();
  const close = context.close.bind(context);
  context.close = async (options) => {
    try {
      await close(options);
    } catch {
      /* Firefox teardown glitch, after the test has finished */
    }
  };
  try {
    await page.goto(`about:blank`);
    await page.waitForTimeout(100);
  } catch {
    /* Firefox teardown glitch — safe to ignore */
  }
}

/**
 * Serves the app's page over HTTP and opens it in one page of the browser,
 * at the standard viewport, for a browser spec whose tests share that page.
 *
 * @param {import('@playwright/test').Browser} browser
 * @returns {Promise<{ page: import('@playwright/test').Page, close: () => Promise<void> }>}
 */
export async function openServedPage(browser) {
  const { server, baseURL } = await startServer();
  const page = await browser.newPage({ viewport: VIEWPORT });
  await page.goto(baseURL);
  await page.waitForSelector(`${SHOWN_DOCUMENT} .editor [data-node-id]`);
  return {
    page,
    close: async () => {
      await resetPage(page);
      await page.context().close();
      await stopServer(server);
    },
  };
}

/**
 * Switch the editor to writing view via the editor API.
 * If already in writing view, this is a no-op.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function setWritingView(page) {
  const current = await page.locator(`${SHOWN_DOCUMENT} .editor`).getAttribute(`data-view-mode`);
  if (current === `writing`) return;
  await page.evaluate(() => window.editorAPI?.setViewMode(`writing`));
  await page.locator(`${SHOWN_DOCUMENT} .editor[data-view-mode="writing"]`).waitFor();
  await renderingSettled(page);
}

/**
 * Waits until the page has drawn two frames, or for at most 100 ms, so
 * that what the webview leaves for its next rendering update has run. In
 * WebKit that includes scrolling the caret the editor has just placed
 * into view: a scroll made before then is undone by it, and a click
 * aimed at what that scroll showed lands somewhere else.
 *
 * @param {import('@playwright/test').Page} page
 */
async function renderingSettled(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
        setTimeout(resolve, 100);
      }),
  );
}

/**
 * Switch the editor to source view via the editor API.
 * If already in source view, this is a no-op.
 *
 * @param {import('@playwright/test').Page} page
 */
export async function setSourceView(page) {
  const current = await page.locator(`${SHOWN_DOCUMENT} .editor`).getAttribute(`data-view-mode`);
  if (current === `source`) return;
  await page.evaluate(() => window.editorAPI?.setViewMode(`source`));
  await page.locator(`${SHOWN_DOCUMENT} .editor[data-view-mode="source"]`).waitFor();
  await renderingSettled(page);
}

/**
 * Returns the raw markdown text of a specific line in source view.
 * @param {import('@playwright/test').Page} pg
 * @param {number} index - 0-based line index.
 * @returns {Promise<string>}
 */
export async function getSourceLineText(pg, index) {
  const value = await pg.locator(`${SHOWN_DOCUMENT} .editor textarea`).inputValue();
  return value.split(`\n`)[index] ?? ``;
}

/**
 * The selected text in the writing view, and the text before it in the
 * top-level block that it starts in.
 * @param {import('@playwright/test').Page} pg
 * @returns {Promise<{ before: string, selected: string } | undefined>}
 */
export async function selectionInLine(pg) {
  return pg.evaluate(() => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return undefined;
    const range = selection.getRangeAt(0);
    const line = range.startContainer.parentElement?.closest(`.editor > [data-node-id]`);
    if (!line) return undefined;
    const head = document.createRange();
    head.setStart(line, 0);
    head.setEnd(range.startContainer, range.startOffset);
    return { before: head.toString(), selected: selection.toString() };
  });
}

/**
 * The fixture that is a normal markdown document, with every kind of
 * block and inline markup in it.
 */
export const FIXTURE_DOCUMENT = path.join(
  projectRoot,
  `test`,
  `fixtures`,
  `document-with-every-markdown-feature.md`,
);

/**
 * Clicks in the writing view just inside the right edge of the last
 * character of `before`, where the writing view shows `before` followed
 * by `after`, so that the caret lands between the two.  Fails when the
 * writing view does not show that text exactly once.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {string} before - The text just before the place, at least one character.
 * @param {string} after - The text just after the place.
 */
export async function clickWritingViewBetween(pg, before, after) {
  const point = await pg.evaluate(
    ({ before, after }) => {
      const editor = /** @type {HTMLElement} */ (document.querySelector(`.editor`));
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      /** @type {{ node: Text, start: number }[]} */
      const texts = [];
      let text = ``;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        texts.push({ node: /** @type {Text} */ (node), start: text.length });
        text += node.textContent ?? ``;
      }
      const index = text.indexOf(before + after);
      if (index === -1 || text.indexOf(before + after, index + 1) !== -1) return undefined;
      const last = index + before.length - 1;
      const holder = texts.find((t) => t.start <= last && last < t.start + t.node.length);
      if (!holder) return undefined;
      holder.node.parentElement?.scrollIntoView({ block: `center`, behavior: `instant` });
      const range = document.createRange();
      range.setStart(holder.node, last - holder.start);
      range.setEnd(holder.node, last - holder.start + 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.right - 1, y: rect.top + rect.height / 2 };
    },
    { before, after },
  );
  if (!point) {
    throw new Error(
      `clickWritingViewBetween: the writing view does not show "${before}${after}" once`,
    );
  }
  await pg.mouse.click(point.x, point.y);
}

/**
 * Clicks in the source view just inside the right edge of the last
 * character of `before`, where the markdown has `before` followed by
 * `after`, so that the caret lands between the two.  The character is
 * found in the mirror behind the textarea.  Fails when the markdown does
 * not have that text exactly once.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {string} before - The text just before the place, at least one character.
 * @param {string} after - The text just after the place.
 */
export async function clickSourceViewBetween(pg, before, after) {
  const point = await pg.evaluate(
    ({ before, after }) => {
      const textarea = /** @type {HTMLTextAreaElement} */ (
        document.querySelector(`.editor textarea`)
      );
      const mirror = textarea.parentElement?.querySelector(`pre`)?.firstChild;
      const scroller = document.querySelector(`.editor`)?.parentElement;
      const index = textarea.value.indexOf(before + after);
      if (!mirror || !scroller || index === -1) return undefined;
      if (textarea.value.indexOf(before + after, index + 1) !== -1) return undefined;
      const last = index + before.length - 1;
      const range = document.createRange();
      range.setStart(mirror, last);
      range.setEnd(mirror, last + 1);
      const top = range.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += top - scroller.clientHeight / 2;
      const rect = range.getBoundingClientRect();
      return { x: rect.right - 1, y: rect.top + rect.height / 2 };
    },
    { before, after },
  );
  if (!point) {
    throw new Error(`clickSourceViewBetween: the markdown does not have "${before}${after}" once`);
  }
  await pg.mouse.click(point.x, point.y);
}

/**
 * The text just before and just after the caret in the writing view, as
 * many characters of each as asked for, and whether the editor has the
 * focus, or undefined when there is no collapsed caret.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {number} beforeLength
 * @param {number} afterLength
 * @returns {Promise<{ before: string, after: string, focused: boolean } | undefined>}
 */
export async function writingViewTextAroundCaret(pg, beforeLength, afterLength) {
  return pg.evaluate(
    ({ beforeLength, afterLength }) => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return undefined;
      const caret = selection.getRangeAt(0);
      const editor = /** @type {HTMLElement} */ (document.querySelector(`.editor`));
      const head = document.createRange();
      head.setStart(editor, 0);
      head.setEnd(caret.startContainer, caret.startOffset);
      const tail = document.createRange();
      tail.setStart(caret.startContainer, caret.startOffset);
      tail.setEnd(editor, editor.childNodes.length);
      const textBefore = head.toString();
      return {
        before: textBefore.slice(Math.max(0, textBefore.length - beforeLength)),
        after: tail.toString().slice(0, afterLength),
        focused: editor.contains(document.activeElement),
      };
    },
    { beforeLength, afterLength },
  );
}

/**
 * The markdown just before and just after the caret in the source view,
 * as many characters of each as asked for, and whether the textarea has
 * the focus, or undefined when there is no collapsed caret.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {number} beforeLength
 * @param {number} afterLength
 * @returns {Promise<{ before: string, after: string, focused: boolean } | undefined>}
 */
export async function sourceViewTextAroundCaret(pg, beforeLength, afterLength) {
  return pg.locator(`${SHOWN_DOCUMENT} .editor textarea`).evaluate(
    (element, { beforeLength, afterLength }) => {
      const textarea = /** @type {HTMLTextAreaElement} */ (element);
      const { value, selectionStart, selectionEnd } = textarea;
      if (selectionStart !== selectionEnd) return undefined;
      return {
        before: value.slice(Math.max(0, selectionStart - beforeLength), selectionStart),
        after: value.slice(selectionStart, selectionStart + afterLength),
        focused: document.activeElement === textarea,
      };
    },
    { beforeLength, afterLength },
  );
}

/**
 * The type of the block the editor's tree cursor is in, and that block's
 * content, or the text of the table cell the tree cursor is in, just
 * before and just after the tree cursor's offset, as many characters of
 * each as asked for, or undefined when there is no tree cursor.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {number} beforeLength
 * @param {number} afterLength
 * @returns {Promise<{ type: string, before: string, after: string } | undefined>}
 */
export async function treeCursorTextAround(pg, beforeLength, afterLength) {
  return pg.evaluate(
    ({ beforeLength, afterLength }) => {
      const editor = /** @type {any} */ (window).__editor;
      const cursor = editor?.syntaxTree?.treeCursor;
      const node = cursor && editor.syntaxTree.findNodeById(cursor.nodeId);
      if (!node) return undefined;
      const text =
        cursor.cellRow === undefined
          ? node.content
          : editor.tableManager.getTableCellText(node, cursor.cellRow, cursor.cellCol);
      return {
        type: node.type,
        before: text.slice(Math.max(0, cursor.offset - beforeLength), cursor.offset),
        after: text.slice(cursor.offset, cursor.offset + afterLength),
      };
    },
    { beforeLength, afterLength },
  );
}

/**
 * How far the toolbar is from each edge of the part of the document area
 * beside its scrollbar, and its size, in whole CSS pixels, with the
 * `--button-margin` it keeps from the edges.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ margin: number, top: number, right: number, bottom: number, left: number, width: number, height: number }>}
 */
export function toolbarLayout(page) {
  return page.evaluate(() => {
    const area = /** @type {HTMLElement} */ (document.querySelector(`.document-area`));
    const scroller = /** @type {HTMLElement} */ (document.querySelector(`.editor-container`));
    const bar = /** @type {HTMLElement} */ (document.querySelector(`.toolbar`));
    const probe = document.createElement(`div`);
    probe.style.width = `var(--button-margin)`;
    area.appendChild(probe);
    const margin = probe.getBoundingClientRect().width;
    probe.remove();
    const scrollbar = scroller.offsetWidth - scroller.clientWidth;
    const outer = area.getBoundingClientRect();
    const box = bar.getBoundingClientRect();
    return {
      margin: Math.round(margin),
      top: Math.round(box.top - outer.top),
      right: Math.round(outer.right - scrollbar - box.right),
      bottom: Math.round(outer.bottom - box.bottom),
      left: Math.round(box.left - outer.left),
      width: Math.round(box.width),
      height: Math.round(box.height),
    };
  });
}

/**
 * Puts the toolbar at an edge of the document area, as its Bar position
 * preference does.
 * @param {import('@playwright/test').Page} page
 * @param {ToolbarPosition} position
 */
export async function setToolbarPosition(page, position) {
  await page
    .locator(`.toolbar`)
    .evaluate((bar, edge) => bar.setAttribute(`data-position`, edge), position);
}

/**
 * Waits for the toolbar to be at least `--button-margin` from every edge of
 * the document area, and fails with its layout when it does not get there.
 * @param {import('@playwright/test').Page} page
 */
export async function expectToolbarToFit(page) {
  await expect
    .poll(async () => {
      const layout = await toolbarLayout(page);
      const edges = [layout.top, layout.right, layout.bottom, layout.left];
      return Math.min(...edges) >= layout.margin || JSON.stringify(layout);
    })
    .toBe(true);
}

/**
 * The document's margin at each edge, in CSS pixels: how far the page is
 * from that edge of the area it scrolls in, scrolled as far as it goes
 * towards the top for the top margin and the bottom for the bottom margin.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ top: number, right: number, bottom: number, left: number }>}
 */
export async function pageMargins(page) {
  await renderingSettled(page);
  return page.evaluate(() => {
    const scroller = /** @type {HTMLElement} */ (document.querySelector(`.editor-container`));
    const paper = /** @type {HTMLElement} */ (document.querySelector(`.editor`));
    const area = scroller.getBoundingClientRect();
    scroller.scrollTop = scroller.scrollHeight;
    const bottom = area.top + scroller.clientHeight - paper.getBoundingClientRect().bottom;
    scroller.scrollTop = 0;
    const box = paper.getBoundingClientRect();
    return {
      top: box.top - area.top,
      right: area.left + scroller.clientWidth - box.right,
      bottom,
      left: box.left - area.left,
    };
  });
}

/**
 * Waits for the page to be clear of the toolbar, scrolled as far as it goes
 * towards the edge the toolbar is at.
 * @param {import('@playwright/test').Page} page
 * @param {ToolbarPosition} position
 */
export async function expectPageClearOfToolbar(page, position) {
  await expect
    .poll(() =>
      page.evaluate((edge) => {
        const scroller = /** @type {HTMLElement} */ (document.querySelector(`.editor-container`));
        scroller.scrollTop = edge === `bottom` ? scroller.scrollHeight : 0;
        const paper = /** @type {HTMLElement} */ (
          document.querySelector(`.editor`)
        ).getBoundingClientRect();
        const bar = /** @type {HTMLElement} */ (
          document.querySelector(`.toolbar`)
        ).getBoundingClientRect();
        return {
          top: paper.top - bar.bottom,
          right: bar.left - paper.right,
          bottom: bar.top - paper.bottom,
          left: paper.left - bar.right,
        }[edge];
      }, position),
    )
    .toBeGreaterThanOrEqual(0);
}

/** How many mermaid blocks `manyDiagrams` makes. */
export const DIAGRAMS = 17;

/**
 * A document of a paragraph, then DIAGRAMS mermaid blocks of diagrams of
 * their own, each followed by a paragraph.
 * @param {string} name - Names the diagrams' nodes, so that mermaid has drawn none of them
 * @returns {string}
 */
export function manyDiagrams(name) {
  const blocks = Array.from(
    { length: DIAGRAMS },
    (_, i) => `\`\`\`mermaid\ngraph TD; ${name}${i}-->${name}${i}b\n\`\`\`\n\nparagraph ${i}`,
  );
  return [`start`, ...blocks].join(`\n\n`);
}

/**
 * Has a page count, in `window.drawnMermaidRenders`, how often its writing
 * renderer renders again the blocks of diagrams mermaid has drawn, from
 * zero, also on a page that counts them already.
 * @param {import('@playwright/test').Page} on
 * @returns {Promise<void>}
 */
export function countDrawnMermaidRenders(on) {
  return on.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.drawnMermaidRenders = 0;
    const renderer = w.__editor.writingRenderer;
    if (renderer.countsDrawnMermaidRenders) return;
    renderer.countsDrawnMermaidRenders = true;
    const original = renderer.renderDrawnMermaid.bind(renderer);
    renderer.renderDrawnMermaid = (/** @type {string} */ source) => {
      w.drawnMermaidRenders += 1;
      original(source);
    };
  });
}

/**
 * How often a page's writing renderer rendered again the blocks of diagrams
 * mermaid has drawn, since `countDrawnMermaidRenders`.
 * @param {import('@playwright/test').Page} on
 * @returns {Promise<number>}
 */
export function drawnMermaidRenders(on) {
  return on.evaluate(() => /** @type {any} */ (window).drawnMermaidRenders);
}

/**
 * Types text into a fresh paragraph by loading empty content, clicking
 * the editor, then pressing each key individually.  Returns the cursor
 * offset (character position within the line) after all keys have been
 * typed.
 *
 * @param {import('@playwright/test').Page} pg
 * @param {string} text - The text to type character by character
 * @returns {Promise<{cursorOffset: number, lineText: string}>}
 */
export async function typeAndGetCursor(pg, text) {
  await loadContent(pg, ``);
  await setWritingView(pg);

  // Click the editor to focus it.
  const editor = pg.locator(`.editor`);
  await editor.click();
  await pg.waitForTimeout(100);

  // Type each character individually so the editor processes each keystroke.
  for (const ch of text) {
    await pg.keyboard.press(ch);
    await pg.waitForTimeout(50);
  }
  await pg.waitForTimeout(100);

  // Read the cursor position and line text content from the DOM.
  const result = await pg.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    const offset = range.startOffset;

    // Walk up to find the [data-node-id] element
    let el = node instanceof HTMLElement ? node : node.parentElement;
    while (el && !el.dataset.nodeId) {
      el = el.parentElement;
    }
    if (!el) return;

    // Compute the character offset from the start of the line's
    // text content up to the cursor position.
    const contentEl = el.querySelector(`.md-content`) ?? el;
    const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT, null);
    let charOffset = 0;
    let textNode = walker.nextNode();
    while (textNode) {
      if (textNode === node) {
        charOffset += offset;
        break;
      }
      charOffset += textNode.textContent?.length ?? 0;
      textNode = walker.nextNode();
    }

    return {
      cursorOffset: charOffset,
      lineText: contentEl.textContent || ``,
    };
  });

  return result ?? { cursorOffset: -1, lineText: `` };
}

/**
 * Right-clicks a tab and waits for its menu to be recorded.
 * @param {TauriApp} app
 * @param {string} label
 * @returns {Promise<{ x: number, y: number, items: any[] }>} The recorded menu.
 */
export async function rightClickTab(app, label) {
  const count = (await app.contextMenus()).length;
  const tab = (await drawnTabs(app)).find((drawn) => drawn.label === label);
  if (!tab) throw new Error(`the tab bar has no tab ${label}`);
  const x = Math.round(tab.rect.x + tab.rect.width / 2);
  const y = Math.round(tab.rect.y + tab.rect.height / 2);
  await app.bars.pointer(`tabs`, `menu`, { x, y });
  await expect.poll(async () => (await app.contextMenus()).length).toBe(count + 1);
  const menu = (await app.contextMenus()).at(-1);
  expect({ x: menu.x, y: menu.y }).toEqual({ x, y });
  return menu;
}

/**
 * Types a string character by character, waits for editor to settle.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
export async function typeText(page, text) {
  for (const char of text) {
    await page.keyboard.type(char);
  }
}

/**
 * Returns the trimmed inner text of the editor.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string>}
 */
export async function editorText(page) {
  return (await page.locator(`.editor`).innerText()).trim();
}

/**
 * Calls a method of the CSS editor in the Edit Style panel.
 * @param {import('@playwright/test').Page} panelPage
 * @param {string} method
 * @param {...number} args
 * @returns {Promise<any>}
 */
export function panelCssEditor(panelPage, method, ...args) {
  return panelPage.evaluate(
    ([name, values]) => /** @type {any} */ (window).cssEditor[name](...values),
    /** @type {[string, number[]]} */ ([method, args]),
  );
}

/**
 * Whether the CSS editor in the Edit Style panel has the keyboard focus.
 * @param {import('@playwright/test').Page} panelPage
 * @returns {Promise<boolean>}
 */
export function panelCssEditorHasFocus(panelPage) {
  return panelPage.evaluate(() => !!document.activeElement?.classList.contains(`cm-content`));
}

/**
 * The style content of the document a page shows.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string>}
 */
export function documentStyleOf(page) {
  return page.evaluate(() => /** @type {any} */ (window).__editor.documentStyle());
}
