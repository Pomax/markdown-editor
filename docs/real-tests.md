# Real-input tests

The real-input tests prove the app works the way a person uses it: the real mouse, the real keyboard, and what a person sees on screen. They are the specs in `test/real-input/`, run with `npm run test:real-input` and configured in `playwright.real-input.config.js`: one worker, no retries, a 30 second limit per test, and the run stops at the first failure.

Every check in them answers one question: would a person looking at the screen see this? A check that reads app state through the test hooks ("the markdown has two fences", "the stub recorded a dialog") is not enough on its own. It has to be backed by what is drawn ("a code block is on screen, in a fixed-width font, on a background of its own", "a file dialog is on screen").

This document describes how the framework is built on Windows and macOS, what was learned making it work on macOS, and what a Linux version needs to match them.

## How it fits together

```
spec (test/real-input/*.spec.js)
  ├─ launchApp([], { visible: true })   test/integration/test-utils.js
  │    the test build (feature `test-hooks`) with TESTING_VISIBLE: windows on screen
  ├─ page / app                          Playwright page on the document's webview, and the
  │                                      app's test hooks (settings, documents state, clipboard…)
  └─ runner(command, pid, …args)         test/real-input/runner.js
       └─ spawns the platform runner binary, one process per command
            win-runner  src/tauri/bin/win-runner.rs   (SendInput)
            mac-runner  src/tauri/bin/mac-runner.rs   (Core Graphics events + Accessibility)
            x11-runner  src/tauri/bin/x11-runner.rs   (XTEST, or the desktop portal; not wired to these specs yet)
```

`scripts/build-input-runner.js` builds the platform's runner into the test build's target directory with the `test-hooks` feature, so it shares that build's compiled dependencies. On macOS it then checks the Accessibility and Screen Recording permissions, opens the System Settings pane of any that is missing, and waits for a Start/Cancel dialog before any test takes the mouse.

### The runner binaries

A runner is a small program that takes one command on its command line and prints one JSON answer on standard output. An error is a message on standard error and exit code 1. Every command names the app's process id, and the runner finds the app's window from it.

The commands the specs use, and which runner has them:

| Command | What it does | Windows | macOS | X11 |
|---|---|---|---|---|
| `window <pid>` | title, visible, in front, client area on screen in physical pixels | yes | yes | yes |
| `focus <pid>` | brings the app's window to the front | yes | yes | yes |
| `keys <pid> <combo>…` | presses key combinations written as Playwright writes them | yes | yes | yes |
| `type <pid> <text>` | types text, one key at a time | yes | yes | yes |
| `click <pid> <x> <y>` | clicks at a point of the client area, physical pixels | yes | yes | yes |
| `drag <pid> <x1> <y1> <x2> <y2>` | presses, moves in steps, releases | yes | yes | no (has `move`, `down`, `up`) |
| `watch <pid> <x1> <y1> <x2> <y2>` | drags while recording the screen, counts black pixels per frame | yes | yes | no |
| `windows <pid>` | the process's windows: own window in the system, framed | yes | yes | no |
| `at <pid> <x> <y>` | the windows under a point, front first | yes | yes | no |
| `screenshot <pid> <path>` | the client area to a PNG | yes | yes | `shot`, desktop mode only |
| `dialogs <pid>` | the app's dialogs on screen: sheets and dialog windows, with title and frame | no | yes | no |
| `menu <pid>` | whether the menu bar is in menu mode, and the open menu's items | yes | refused (no menu mode) | no |
| `permissions [ask]` | Accessibility and Screen Recording | n/a | yes | n/a |

Every runner refuses to send input anywhere but the app:

- keys go only while the app's window is in front;
- a click or the start of a drag goes only where one of the app's windows is the window under the point. If another window covers it, the runner moves nothing and its error lists every window at that point, front first, with its owner, layer and bounds, so the failure says exactly what was in the way.

### The JavaScript side

`test/real-input/runner.js` wraps the runner for the specs:

- **`runner(command, pid, …args)`** paces input like a person: a pause before the first input to a freshly opened app (`FIRST_INPUT_PAUSE`, 500 ms), the time to point the mouse before every click and drag (`POINTING_PAUSE`, 400 ms), and one key press's time between keys (`KEY_PAUSE`, 60 ms). Key pacing counts from the start of the previous key, so the runner's own start-up time is part of the key press, not added to it. A whole text goes to one runner process, which takes the key time between its keys itself.
- **`platformCombo`** turns the Windows-style combinations the specs are written in into what a Mac user presses: Control is Command; Ctrl+Home and Ctrl+End are Command+Up and Command+Down. A plain Home or End becomes `LineStart` / `LineEnd`, which the macOS runner turns into Command+Left / Command+Right. If text is selected, it first presses the arrow key to drop the caret at that end of the selection, as a person who sees the selection does.
- **`clientPoint(locator)`** gives the middle of an element in the window's client area in physical pixels, adding the app's own top row above the page.
- **`clickElement(app, locator)`** focuses the app and clicks that point.
- **`pickInFileDialog(app, path)`** picks a file in the real file dialog. It puts the path on the clipboard, then:
  - on macOS: Cmd+Shift+G, Cmd+V, Return;
  - on Windows: Ctrl+V into the file name box.
  Then it presses Return, only while the dialog is still on screen, until the dialog is gone, and puts the clipboard back as it was.
- **`expectNoBlackFieldWhileDragging(app, from, to)`** runs `watch` and fails if any frame has 1000 or more black pixels more than before the drag.
- **`screenshotTheResult(() => app)`**, used as a `test.afterEach`, writes a screenshot of every test's result to `screen.png` in the test's output folder and attaches it. After a failure it also attaches the documents as the backend has them. Look at these screenshots before saying anything about a result.
- **`lookAtTheResult`**, another `afterEach`, waits a second, as a person looks at what their input did.

### What the app does for the tests

With the `test-hooks` feature and `TESTING_VISIBLE` set, the app shows its windows as it normally does. A few things differ from the hidden integration tests:

- **File dialogs are real.** `show_open_dialog` and `show_save_dialog` in `src/tauri/ipc_handler.rs` still record each dialog for the test hooks, but when the windows are on screen they show the real dialog. Only the hidden integration tests answer from the stub.
- **Window placement.** With no saved bounds, the test build's window starts centred across the work area, 10 points below its top when there is room, so its edges are clear of the Dock and the screen's edges for drags (`centered_at_top` in `src/tauri/main.rs`). Saved bounds are restored as they are.
- **Key tracing.** With `TRACE_KEY_PATH=1` in the environment, the macOS test app prints a `[key path]` line for every key and mouse event (window, key window, main window, first responder, menu items for that key, timestamp), every window that is made, shown or hidden (by label and window number), and every menu event. The runner prints its own timings. One traced run shows where a key or click went:

  ```
  TRACE_KEY_PATH=1 npx playwright test --config playwright.real-input.config.js test/real-input/shortcuts.spec.js -g "F12 opens DevTools"
  ```

## What making it work on macOS taught

Each of these was found by measuring, not by reading code. Most of them will have a Linux counterpart.

1. **A window that should be hidden can be on screen.** Giving a document window a parent at build time put the hidden spare window on screen over the document, because AppKit shows a child window as soon as it is added to a visible parent. It took the clicks and keys. Document windows now get no parent until they are shown (`finish_window` in `src/tauri/documents.rs`). The trace's `window … made / shown` lines, with `visible` and `parent`, showed it.
2. **The pointer is a window.** macOS draws the pointer in a Window Server window called "Cursor". The check for what is under a point has to skip it, as it has to skip the Dock's full-screen windows.
3. **Synthetic keys must look like a keyboard's.** Events from the HID system state source, with each modifier's flag plus its left-key bit and the non-coalesced flag, and no forced text while Command or Control is held. Otherwise AppKit's menu ignored Cmd+N.
4. **A document window has to give its web view the keyboard.** When it becomes key it makes the WKWebView first responder, or there is no caret and no typing (`part_of_main_window` in `src/tauri/app_bars.rs`).
5. **Keys too far apart change behaviour.** A runner process per key took about 185 ms each, so " a" arrived as two keys 300 ms apart and became two undo steps (the merge window is 300 ms). Pace keys from the previous key's start and send a text to one process.
6. **Posting keys and exiting at once loses them.** The runner waits a key press's time after each key before it moves on or exits.
7. **A plain function key never reaches the menu.** AppKit offers keys to the menu first only with Command held, and the web view hands an unhandled F12 back to its window. The app now passes F1 to F20 pressed with no modifier to the menu item that has that key (`offer_function_keys_to_the_menu` in `src/tauri/app_bars.rs`).
8. **Native text-field behaviour is not Windows behaviour.** With all text selected, Command+Right goes to the end of the first line, not the last. The runner handles that the way a person does, by dropping the caret first. It does not change the app or the test.
9. **Another app can take the front between `focus` and `click`.** The runner brings the app back in front before a click if another window covers the point.
10. **A black-pixel count is not a black field.** The pointer is black. Record without it (`screencapture -v` without `-C`), and look at frames before believing a count.
11. **Recording the screen:** `screencapture -v -T 0 -x file.mov` records with no user input. Its standard output must go nowhere. A character on its standard input stops it, right after the drag. Frames come out afterwards with `ffmpeg -i file.mov -vf crop=…,scale=… -r 10 -f rawvideo -pix_fmt rgb24 pipe:1`, ten a second.
12. **Long lines wrap differently per view.** End goes to the end of the visual line, so a line a test puts the caret at the end of must fit on one line in both the writing view and the source view.

## What the tests check

Each spec loads a document whose text says what the test does, so a person watching knows what they are looking at. Text a test depends on is pasted when the test is not about typing, and typed when it is (`typing.spec.js`, `tab-switch.spec.js`).

| Spec | Covers |
|---|---|
| `document-window.spec.js` | the window is in the free part of the screen; dragging the edge shows no black; a document window is no window of its own to the system; the main window stays in front while the document has the keyboard; a menu shortcut runs from the document; a visible document window covers the area between the bars; a hidden one is not visible |
| `image.spec.js` | Ctrl+Shift+I, Browse, picking the file in the real Open dialog, Insert: the image is shown and loaded; selecting and deleting the paragraph of a broken image |
| `shortcuts.spec.js` | in both views: undo and redo by the redo setting, copy/paste/cut, Ctrl+Shift+C draws a code block (writing view: on screen, fixed-width font, own background, after the caret leaves it; source view: the line between fences), Ctrl+F, Ctrl+Shift+I, Ctrl+comma, Ctrl+N/W, Ctrl+O/S/Shift+S show exactly one real file dialog on screen and Escape closes it, Ctrl+Shift+R reloads once; Ctrl+2/1; F12 docks DevTools and the page gets shorter; Alt/F10 menu keys (Windows only) |
| `tab-switch.spec.js` | typing after a tab switch lands in the visible document; switching lays nothing out; a new document's window is where the others are |
| `toolbar.spec.js` | Bold with the toolbar on each side; corner drags stop where the toolbar fits; the table of contents edge drag; no black while dragging the corner out and back |
| `typing.spec.js` | a click and typing reach the editor; arrow and End/Enter around a link |
| `alt-f4.spec.js` | Alt+F4 closes the window and the app (Windows only) |

## Making it work on Linux

The goal is the same specs, unchanged in what they check, passing on Linux with real input on a screen a person can watch. Work through it in this order, one failing test at a time.

### 1. Wire the runner into the specs

- In `test/real-input/runner.js`, make `HAS_RUNNER` include `linux`, and keep `platformCombo` returning the Windows combinations there: Linux uses Control, Home and End as Windows does.
- In `scripts/build-input-runner.js`, build `x11-runner` on Linux and point `INPUT_RUNNER_BINARY` at it.
- The X11 runner is already used by the integration harness (`test/integration/x11-display.js`), with an Xvfb display per launch. The real-input tests should **not** run on Xvfb: a person cannot watch them there. Run them on the desktop the user is at:
  - on an X11 session, with `DISPLAY` set to it, through XTEST;
  - on Wayland, through the runner's `serve desktop` mode, which uses the desktop portal's RemoteDesktop session for input and its ScreenCast stream for pictures. The desktop asks once and the token is kept next to the runner.
- `runner.js` spawns one process per command. The X11 runner also has a `serve` mode, one process taking a JSON line per command. Prefer that, as it removes the per-command start-up that caused the key spacing trouble on macOS.

### 2. Give the X11 runner the missing commands

It has `window`, `focus`, `keys`, `type`, `click`, `move`, `down`, `up` and `shot`. The specs also need:

- **`drag`**: `down`, `move` in 20 even steps with a short pause, `up`. The first point may be on the window manager's frame, for edge and corner drags, so the under-the-point check must accept the frame around the app's window, as `click` already does.
- **`watch`**: the drag while recording, and the black-pixel count of the client area in ten frames a second, the first from before the drag, in the same JSON shape as the other runners (`{ before, during: [{ count, top, bottom, right, … }] }`). On X11, `ffmpeg -f x11grab -framerate 10 -video_size WxH -i :0+X,Y` records the client area directly. In desktop mode use the ScreenCast stream. Leave the pointer out: x11grab has `-draw_mouse 0`.
- **`windows`**: the process's toplevel windows, with whether each has a taskbar entry (`_NET_WM_STATE_SKIP_TASKBAR` absent) and a frame (`_NET_FRAME_EXTENTS` non-zero).
- **`at`**: the windows under a point, front first, from the stacking order (`_NET_CLIENT_LIST_STACKING`) and each window's geometry.
- **`screenshot`**: the client area to a PNG on X11 too, not only in desktop mode (`XGetImage` on the root window, cropped).
- **`dialogs`**: the app's dialogs on screen. A GTK file chooser is a toplevel of the app's process with `_NET_WM_WINDOW_TYPE_DIALOG`, transient for the main window. List those with title and frame.
- **`menu`**: GTK's menu bar has Alt access keys and F10 like Windows, so the Alt/F10 tests may apply on Linux. Report whether a menu is open and its items; through AT-SPI is the reliable way to read a GTK menu's items.

Keep the safety rules of the other runners:

- keys only while the app's window has the input focus;
- pointer input only where the app's window, or the frame around it, is under the point;
- errors that list what was under the point.

### 3. Fill in `pickInFileDialog` for GTK

A person with a path on the clipboard opens the location bar with Ctrl+L, pastes, and presses Return. Add a `linux` branch doing exactly that, keeping the "Return only while the dialog is still on screen" loop.

### 4. Fix the app where the tests show it is wrong

`docs/linux-deficiencies.md` lists what is known to be unbuilt or untested on Linux: document window placement, focus, the menu's shortcuts from a document window, and pages that stop rendering in hidden windows. Expect the macOS lessons above to show up again in GTK form:

- **A hidden window on screen.** Check that the spare document window is not mapped until it is shown. Use the runner's `at` on a point in the document area: the only app window there should be the visible document's.
- **Keyboard focus.** After `focus` and a click, check that typing reaches the document's editor and that the caret is drawn. A GTK document window is a toplevel of its own, so the main window may show as inactive.
- **Menu shortcuts and function keys.** Check that Ctrl+N and F12 reach the menu while a document window has the focus. Measure where the key goes before changing anything.
- **Edge drags and black.** A document window moved after the main window lags behind it. `watch` will show whether that leaves a gap or black.

### 5. Run it like the other platforms

- Build warnings stop the run (`deny(warnings)`). Write no code that warns.
- Run the single failing test, then its spec file, then the whole real-input suite.
- Run every command in a terminal the user can see.
- Look at each `screen.png` before calling a test passed.
- A real-input test that passes only because it read app state, with nothing on screen to back it, has not passed.

### Known breakage

The X11 runner's `portal.rs` does not compile against `ashpd` 0.14.3, which the dependency update brought in: `DeviceType::Keyboard` and `DeviceType::Pointer` are gone, `streams()` returns a slice, and some calls changed arity. That has to be fixed before any of the above can be built.
