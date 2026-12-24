/**
 * @fileoverview The Linux real-input tests' runner on the desktop the user
 * sits at: one serving X11 runner (`serve native`) for each test process,
 * which sends input and takes pictures through the desktop portal and asks
 * the app itself where its windows are, and DesktopInput, which hands that
 * runner the commands for one app.
 */

import { spawn, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { X11_RUNNER_BINARY } from '../../scripts/build-test-app.js';
import { runCommand } from './x11-display.js';

/**
 * The environment variable a runner finds the serving runner's socket in.
 * @type {string}
 */
const SOCKET_VARIABLE = `REAL_INPUT_RUNNER`;

/**
 * The serving runner this process started.
 * @type {import('node:child_process').ChildProcess | undefined}
 */
let serving;

/**
 * The directory the runner's and the app's sockets are in.
 * @returns {string}
 */
function socketDirectory() {
  return process.env.XDG_RUNTIME_DIR ?? tmpdir();
}

/**
 * Starts the serving runner, once for this process, and names its socket
 * in the environment, where every runner started from here finds it. The
 * serving runner ends when this process does.
 */
export function startDesktopRunner() {
  if (serving) return;
  const socket = join(socketDirectory(), `markdown-editor-runner-${process.pid}.sock`);
  const child = spawn(X11_RUNNER_BINARY, [`serve`, `native`, socket], {
    stdio: [`pipe`, `inherit`, `inherit`],
  });
  serving = child;
  process.env[SOCKET_VARIABLE] = socket;
  process.on(`exit`, () => child.kill());
}

/**
 * Removes the socket the app with a process id answered the runner on.
 * @param {number} pid
 */
export function removeAppSocket(pid) {
  rmSync(join(socketDirectory(), `markdown-editor-test-${pid}.sock`), { force: true });
}

/**
 * When the launch being timed started, in milliseconds.
 * @type {number}
 */
let launchStarted = performance.now();

/** Starts timing a launch. */
export function startLaunchTrace() {
  launchStarted = performance.now();
}

/**
 * With `TRACE_LAUNCH` set, prints how long a step of a launch took, and
 * how long after the launch started it ended.
 * @param {string} step
 * @param {number} started - When the step started, as `performance.now()` gave it.
 */
export function traceLaunch(step, started) {
  if (!process.env.TRACE_LAUNCH) return;
  const now = performance.now();
  process.stderr.write(
    `[launch] ${step}: ${Math.round(now - started)} ms, done ${Math.round(now - launchStarted)} ms after the start\n`,
  );
}

/**
 * What a traced launch adds to the app's environment: when the app is
 * started, which the app's own trace counts from.
 * @param {number} appStarted - When the app is started, in milliseconds since 1970.
 * @returns {Record<string, string>}
 */
export function launchTraceEnvironment(appStarted) {
  return process.env.TRACE_LAUNCH ? { TRACE_LAUNCH_FROM: String(appStarted) } : {};
}

/**
 * A size a page had while the app started: when, in milliseconds since
 * 1970, what gave it (`followed from here`, `resize` or `visibility`), the
 * size, and whether the page was visible.
 * @typedef {{ at: number, what: string, width: number, height: number, visibility: string }} PageSize
 */

/**
 * For a recorded launch, and with `TRACE_LAUNCH` set, has a page keep the
 * size and the visibility it has now, and each one it is given from now
 * on, with when.
 * @param {{ evaluate: (pageFunction: () => any) => Promise<any> }} page
 * @param {boolean} recorded - Whether the launch is recorded.
 */
export async function followPageSizes(page, recorded) {
  if (!recorded && !process.env.TRACE_LAUNCH) return;
  await page.evaluate(() => {
    const seen = /** @type {any[]} */ ([]);
    const note = (/** @type {string} */ what) =>
      seen.push({
        at: performance.timeOrigin + performance.now(),
        what,
        width: window.innerWidth,
        height: window.innerHeight,
        visibility: document.visibilityState,
      });
    note(`followed from here`);
    window.addEventListener(`resize`, () => note(`resize`));
    document.addEventListener(`visibilitychange`, () => note(`visibility`));
    /** @type {any} */ (window).__launchSizes = seen;
  });
}

/**
 * The sizes {@link followPageSizes} had a page keep.
 * @param {{ evaluate: (pageFunction: () => any) => Promise<any> }} page
 * @returns {Promise<PageSize[]>}
 */
export function pageSizes(page) {
  return page.evaluate(() => /** @type {any} */ (window).__launchSizes ?? []);
}

/**
 * With `TRACE_LAUNCH` set, prints when a page's load reached each of its
 * steps, when the page was first painted and each size and visibility
 * {@link followPageSizes} kept, each as how long after the app was started.
 * @param {{ evaluate: (pageFunction: () => any) => Promise<any> }} page
 * @param {number} appStarted - When the app was started, in milliseconds since 1970.
 */
export async function tracePageLoad(page, appStarted) {
  if (!process.env.TRACE_LAUNCH) return;
  /** @type {[number, string][]} */
  const seen = await page.evaluate(() => {
    const { navigationStart, domInteractive, domContentLoadedEventEnd, loadEventStart } =
      performance.timing;
    return [
      [navigationStart, `navigation started`],
      [domInteractive, `document parsed`],
      [domContentLoadedEventEnd, `DOM content loaded`],
      [loadEventStart, `load event`],
      ...performance
        .getEntriesByType(`paint`)
        .map((paint) => [performance.timeOrigin + paint.startTime, paint.name]),
      .../** @type {any} */ (window).__launchSizes.map((/** @type {any} */ size) => [
        size.at,
        `${size.what}: ${size.width}x${size.height}, ${size.visibility}`,
      ]),
    ];
  });
  for (const [at, what] of seen.sort(([one], [other]) => one - other)) {
    process.stderr.write(`[page] ${Math.round(at - appStarted)} ms: ${what}\n`);
  }
}

/**
 * How long after the app is started the recording of its launch ends, in
 * milliseconds.
 * @type {number}
 */
const LAUNCH_RECORDED_MS = 5000;

/**
 * Starts recording the screen to a video file for a launch that is to be
 * recorded, and for every launch with `TRACE_LAUNCH` set, and returns what
 * {@link endLaunchRecording} needs, or nothing for a launch that is not
 * recorded. The recording runs before the app is started.
 * @param {string} directory - Where the video and its pictures go.
 * @param {boolean} recorded - Whether the launch is to be recorded.
 * @returns {Promise<{ recorder: DesktopInput, video: string, recordedFrom: number } | undefined>}
 */
export async function startLaunchRecording(directory, recorded) {
  if (!recorded && !process.env.TRACE_LAUNCH) return undefined;
  const recorder = new DesktopInput(0);
  const video = join(directory, `launch.mkv`);
  await recorder.run(`record`, video);
  return { recorder, video, recordedFrom: Date.now() };
}

/**
 * Ends the recording of a launch five seconds after the app was started.
 * With `TRACE_LAUNCH` set it also has ffmpeg write the recording's pictures
 * next to the video: each one as `frame-NNN.png`, ten to the second, and
 * each second's ten side by side as `second-N.png`, and `launch.json` says
 * when the recording and the app started, in milliseconds since 1970.
 * @param {{ recorder: DesktopInput, video: string, recordedFrom: number }} recording
 * @param {number} appStarted - When the app was started.
 */
export async function endLaunchRecording({ recorder, video, recordedFrom }, appStarted) {
  const left = LAUNCH_RECORDED_MS - (Date.now() - appStarted);
  if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
  const { eachSecond } = await recorder.run(`stop`);
  if (!process.env.TRACE_LAUNCH) return;
  const directory = dirname(video);
  const ffmpeg = [`-y`, `-loglevel`, `error`, `-i`, video, `-fps_mode`, `passthrough`];
  spawnSync(`ffmpeg`, [...ffmpeg, join(directory, `frame-%03d.png`)], { stdio: `inherit` });
  spawnSync(
    `ffmpeg`,
    [...ffmpeg, `-vf`, `scale=768:-1,tile=5x2`, join(directory, `second-%d.png`)],
    { stdio: `inherit` },
  );
  writeFileSync(
    join(directory, `launch.json`),
    JSON.stringify({ recordedFrom, appStarted, eachSecond }, null, 2),
  );
  process.stderr.write(
    `[launch] recorded to ${directory}: the app started ${appStarted - recordedFrom} ms into the recording\n`,
  );
}

/**
 * Has an app on the desktop answer `windowState` for a document's window
 * with where that document's webview is on the screen, as the app has it
 * in its main window and the runner has that window on the screen, and
 * with whether it is the document shown. A document's own window is never
 * on the screen there: its webview is what the main window shows of it.
 * @param {import('./tauri-app.js').TauriApp} app
 * @param {DesktopInput} input
 */
export function reportDocumentsInTheMainWindow(app, input) {
  const ownState = app.windowState.bind(app);
  app.windowState = async (label) => {
    const state = await ownState(label);
    if (!label || label === `main` || !state) return state;
    const place = await input.run(`document`, label);
    const { client } = await input.run(`window`);
    return {
      ...state,
      visible: place.shown,
      x: (client.x + place.x) / place.scale,
      y: (client.y + place.y) / place.scale,
      width: place.width / place.scale,
      height: place.height / place.scale,
    };
  };
}

/**
 * Real keyboard and mouse input to an app on the desktop the user sits at,
 * through the serving runner.
 */
export class DesktopInput {
  /** @type {number} */
  #pid;

  /**
   * @param {number} pid - The app's process id.
   */
  constructor(pid) {
    this.#pid = pid;
  }

  /**
   * Runs one runner command for the app.
   * @param {string} command
   * @param {...(string | number)} args
   * @returns {Promise<any>}
   */
  run(command, ...args) {
    startDesktopRunner();
    return runCommand(process.env.DISPLAY, this.#pid, command, args);
  }

  /** The serving runner is this process's, and ends with it. */
  close() {}
}
