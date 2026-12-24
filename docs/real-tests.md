# Real-input tests

The real-input tests prove the app works the way a person uses it: the real mouse, the real keyboard, and what a person sees on screen. They are the specs in `test/real-input/`, run with `npm run test:real-input` and configured in `playwright.real-input.config.js`: one worker, no retries, a 30 second limit per test, and the run stops at the first failure.

Every check in them answers one question: would a person looking at the screen see this? A check that reads app state through the test hooks ("the markdown has two fences", "the stub recorded a dialog") is not enough on its own. It has to be backed by what is drawn ("a code block is on screen, in a fixed-width font, on a background of its own", "a file dialog is on screen").

This document describes how the framework is built on Windows, macOS and Linux, and what was learned making it work on macOS and on Linux.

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
            x11-runner  src/tauri/bin/x11-runner.rs   (the desktop portal and a /dev/uinput mouse; XTEST for the hidden integration tests)
```

`scripts/build-input-runner.js` builds the platform's runner into the test build's target directory with the `test-hooks` feature, so it shares that build's compiled dependencies. On macOS it then checks the Accessibility and Screen Recording permissions, opens the System Settings pane of any that is missing, and waits for a Start/Cancel dialog before any test takes the mouse. On Linux it then runs the runner's `portal` command, so the desktop asks for the keyboard, the pointer and the screen, when it has not allowed them before, before any test starts.

### The runner binaries

A runner is a small program that takes one command on its command line and prints one JSON answer on standard output. An error is a message on standard error and exit code 1. Every command names the app's process id, and the runner finds the app's window from it.

The commands the specs use, and which runner has them:

| Command | What it does | Windows | macOS | Linux |
|---|---|---|---|---|
| `window <pid>` | title, visible, in front, client area on screen in physical pixels | yes | yes | yes |
| `focus <pid>` | brings the app's window to the front | yes | yes | yes |
| `keys <pid> <combo>…` | presses key combinations written as Playwright writes them | yes | yes | yes |
| `type <pid> <text>` | types text, one key at a time | yes | yes | yes |
| `click <pid> <x> <y>` | clicks at a point of the client area, physical pixels | yes | yes | yes |
| `drag <pid> <x1> <y1> <x2> <y2>` | presses, moves in steps, releases | yes | yes | yes |
| `watch <pid> <x1> <y1> <x2> <y2>` | drags while recording the screen, counts black pixels per frame | yes | yes | yes |
| `windows <pid>` | the process's windows: own window in the system, framed | yes | yes | yes |
| `at <pid> <x> <y>` | the windows under a point, front first | yes | yes | yes |
| `screenshot <pid> <path>` | the client area to a PNG | yes | yes | yes |
| `dialogs <pid>` | the app's dialogs on screen: sheets and dialog windows, with title and frame | no | yes | yes |
| `menu <pid>` | whether the menu bar is in menu mode, and the open menu's items | yes | refused (no menu mode) | no |
| `permissions [ask]` | Accessibility and Screen Recording | n/a | yes | n/a (`portal` has the desktop ask) |

Every runner refuses to send input anywhere but the app:

- keys go only while the app's window is in front;
- a click or the start of a drag goes only where one of the app's windows is the window under the point. If another window covers it, the runner moves nothing and its error lists every window at that point, front first, with its owner, layer and bounds, so the failure says exactly what was in the way.

On Linux the runner cannot ask the desktop what is in front or what is under a point, so it asks the app: keys go only while the app says one of its windows has the keyboard, and a button is pressed only once the app itself sees the pointer at the point the runner put it at.

### The JavaScript side

`test/real-input/runner.js` wraps the runner for the specs:

- **`runner(command, pid, …args)`** paces input like a person: a pause before the first input to a freshly opened app (`FIRST_INPUT_PAUSE`, 500 ms), the time to point the mouse before every click and drag (`POINTING_PAUSE`, 400 ms), and one key press's time between keys (`KEY_PAUSE`, 60 ms). Key pacing counts from the start of the previous key, so the runner's own start-up time is part of the key press, not added to it. A whole text goes to one runner process, which takes the key time between its keys itself. On Linux the runner's mouse takes the pointing time itself, travelling to the point.
- **`platformCombo`** turns the Windows-style combinations the specs are written in into what a Mac user presses: Control is Command; Ctrl+Home and Ctrl+End are Command+Up and Command+Down. A plain Home or End becomes `LineStart` / `LineEnd`, which the macOS runner turns into Command+Left / Command+Right. If text is selected, it first presses the arrow key to drop the caret at that end of the selection, as a person who sees the selection does.
- **`clientPoint(locator)`** gives the middle of an element in the window's client area in physical pixels, adding the app's own top row above the page.
- **`clickElement(app, locator)`** focuses the app and clicks that point.
- **`pickInFileDialog(app, path)`** picks a file in the real file dialog. It puts the path on the clipboard, then:
  - on macOS: Cmd+Shift+G, Cmd+V, Return;
  - on Windows and Linux: Ctrl+V, which Windows takes in the file name box and GTK's dialog takes as the path to go to.
  Then it presses Return, only while the dialog is still on screen, until the dialog is gone, and puts the clipboard back as it was.
- **`expectNoBlackFieldWhileDragging(app, from, to)`** runs `watch` and fails if any frame has 1000 or more black pixels more than before the drag.
- **`screenshotTheResult(() => app)`**, used as a `test.afterEach`, writes a screenshot of every test's result to `screen.png` in the test's output folder and attaches it. After a failure it also attaches the documents as the backend has them. Look at these screenshots before saying anything about a result.
- **`lookAtTheResult`**, another `afterEach`, waits a second, as a person looks at what their input did.

### What the app does for the tests

With the `test-hooks` feature and `TESTING_VISIBLE` set, the app shows its windows as it normally does. A few things differ from the hidden integration tests:

- **File dialogs are real.** `show_open_dialog` and `show_save_dialog` in `src/tauri/ipc_handler.rs` still record each dialog for the test hooks, but when the windows are on screen they show the real dialog. Only the hidden integration tests answer from the stub. On Linux the integration tests' windows are shown too, on a virtual display nobody sees, so there the stub answers unless the app runs on the user's desktop, which `TESTING_ON_DESKTOP` marks (`file_dialogs_are_stubbed` in `src/tauri/main.rs`).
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
| `mouse.spec.js` | the mouse on its own: dragging over a line selects its text, and clicks on the Bold and Italic buttons format it |
| `placement.spec.js` | Linux only, sends no input: the screen shows the title bar, the menu bar, the top row, the document's page and the tab bar where the app's own drawing of its window has them, with the bars at their heights |
| `launch.spec.js` | Linux only, sends no input: in a recording of the app starting, the top row and the tab bar come in the same picture, nothing in the window moves or changes size afterwards, and the document's page is not resized |

## How it works on Linux

The specs are the same ones, unchanged in what they check. They run on the desktop the user sits at, where a person can watch them: `launchApp([], { visible: true })` starts the test build there as a user starts it, with `TESTING_ON_DESKTOP` set as well as `TESTING_VISIBLE`. All of this was built and measured on GNOME on Wayland.

On a Wayland desktop nothing outside an app can ask where the app's windows are, which of them has the keyboard, or what is under a point, and input reaches an app only through the desktop itself. So the runner has a mode of its own for these specs, `serve native` in `src/tauri/bin/x11-runner/native.rs`, built of four parts:

- **Keys** go through the desktop portal's RemoteDesktop session (`x11-runner/portal.rs`). The desktop delivers them to whatever has its keyboard focus, as it delivers a keyboard's. A key press takes 60 ms.
- **The pointer** is a mouse the kernel makes for the runner through `/dev/uinput` (`x11-runner/mouse.rs`), which the desktop takes up as it takes up a mouse that is plugged in. It says where the pointer is on the desktop, as a tablet does, and it never jumps: it travels to a point in 200 ms along a straight line, a step every 8 ms, slower at the start and at the end. The README says how to give a user account access to `/dev/uinput`.
- **Pictures** of the screen come from the same portal session's ScreenCast stream of the monitor (`x11-runner/screen.rs`), with the pointer left out of them. `gst-launch-1.0` reads the stream with `pipewiresrc`, one picture at a time or as a recording of ten pictures a second, and `ffmpeg` reads a recording's pictures back. Both programs have to be installed.
- **The app answers for itself.** With `TESTING_ON_DESKTOP` set, the test build listens on a socket named after its process id (`src/tauri/linux_input.rs`) and tells the runner what GTK knows: `state` (the main window's title and scale, whether the app has the keyboard, which window has it, how many dialogs are on screen, where the client area is in the main window, and which window and which part of it the pointer is over), `windows`, `dialogs`, `document <label>` (where a document's webview is in the main window and whether it is the one shown) and `picture <path>` (the main window as the app draws it, with the rectangle of the title bar, the menu bar, the top row, the document area and the tab bar).

The desktop asks the person at the machine once to allow the keyboard, the pointer and the screen. The token it answers with is kept in a `portal` directory next to the runner, so later runs are not asked. The portal session is opened once for a run: `startDesktopRunner` in `test/integration/desktop-runner.js` starts one serving runner per test process, and every `runner(…)` call starts a runner that finds the serving one's socket in `REAL_INPUT_RUNNER`, hands it the command and prints its answer.

The client area on Linux is the part of the main window from the top of the top row to the bottom of the tab bar. The GTK window has its menu bar, and on Wayland the title bar GTK draws, inside it, above the top row. A document's own window is never on the screen: its webview is placed in the main window's page area between the bars, and `windowState` for a document's window is answered from where that webview is (`reportDocumentsInTheMainWindow` in `test/integration/desktop-runner.js`).

### Where the app is, and what gets input

The runner never trusts a place it has not seen:

- **The window is found on the screen.** The app draws its main window to a picture, and a picture of the screen has to show the top row of that drawing at exactly one place (`x11-runner/picture.rs`). A window that is covered there, off the screen, or not drawn as the app draws it has no place, and no input is sent.
- **A button is pressed only where the app sees the pointer.** After the mouse has travelled to a point, the app has to see the pointer at that point of its main window, or over another window of its own. If it sees it elsewhere, the window is looked for on the screen again, and if it still does, the command fails without a press.
- **Keys go only while the app has the keyboard:** a dialog of the app while one is on the screen, and otherwise any window of the app.
- **`focus`** brings the app to the front as a person does, with a click on a part of the menu bar that opens nothing.
- **`at`** moves the pointer to the point to ask, as the desktop tells an app what is under the pointer and nothing else.

### Waiting as a person does

A person looks at what their input did before they point at the next thing. The serving runner does the same, and no spec has a wait added for it:

- Before an input it keeps what the app's part of the screen shows. Before the next click, drag or `focus`, it waits until that part shows something else, or a second has passed with nothing to see, and then until two pictures in a row are the same but for a blinking caret. Keys wait this way only after a click or a drag.
- When another window of the app has taken the keyboard since the last input, such as a dialog that has just come up, it waits until the screen there has stopped changing before it types or points.
- `screenshot` is taken once the app's part of the screen has stayed the same for a second, so it shows what a person ends up looking at.

### Commands only the Linux runner has

- `state`, `document <label>` and `picture <path>` pass the app's own answers on.
- `monitor <path>` writes a picture of the whole screen. `find`, `shown` and `crop` compare saved pictures: where a part of one is shown in another, how much of it is the same at a place, and a rectangle cut out.
- `record <path>` and `stop` record the screen, and `launch` reads what a recording shows of the window while the app starts. `launchApp([], { visible: true, recordLaunch: true })` records from before the app is started until five seconds after.

### Looking at a run

- `REAL_INPUT_LOOK=<folder>` writes a picture of the whole screen to that folder after every command that sends input, numbered in order.
- `REAL_INPUT_TRACE=1` has the serving runner print every command with its arguments and how long it took, and how long after an input the screen showed a change.
- `TRACE_LAUNCH=1` prints the steps of a launch with their times and the app's own trace of its windows, webviews and bars as they are made, placed, shown and painted, and writes the pictures of the launch's recording next to its video.

## What making it work on Linux taught

Each of these was measured on GNOME on Wayland, on a machine that draws without a graphics card.

1. **A place that is not verified sends input outside the app.** The first runner worked out where the window was without looking, and clicked and typed on the desktop next to the app. Hence the top row found on the screen, and the pointer seen by the app, before anything is pressed.
2. **A test that reads only app state passes on a broken window.** `placement.spec.js` compares the screen with the app's own drawing, part by part. Run it first on a machine the tests have not run on.
3. **The desktop takes up a new mouse a moment after it is made,** and what the mouse says before then is lost. The runner says the place again until the app sees the pointer there. The kernel passes on only a place that differs from the last one, so each place is come to from one step of the axes further on.
4. **What an input does takes 290 to 480 ms to show** on that machine. A click sent 163 ms after the click that scrolled the preferences dialog landed where its target had been before the scroll. Waiting for the screen to show a change, and then to be still, fixed it in the runner, with the spec unchanged.
5. **GTK draws an overlay's children in the order they are in its list, whatever the stacking of their GDK windows,** and on every layout it shows every child's GDK window again. With every document's webview in the page area, one that was not the document shown could be drawn over it, and could take the clicks meant for it. Now only the shown document's webview is drawn, and the others' GDK windows are hidden so the pointer reaches the shown one, which is redone after each layout (`stack_documents` in `src/tauri/app_bars.rs`). Reordering the list instead queues a layout, which a tab switch must not cause.
6. **WebKitGTK holds the app's main thread up to half a second when a webview whose page has a new size is drawn before the page has a picture of that size.** DevTools docking into a document that is not shown resized its page, and each drawing of that webview stopped the app for 500 ms. Not drawing the webviews of documents that are not shown removed it.
7. **A webview taken off the screen while its page loads shows its first picture about two seconds late,** and one taken off and put back in the same turn of the main loop stays blank until its page next changes. So a document that is not shown keeps its place and size in the page area and is only not drawn.
8. **GTK draws its own title bar and its shadow on the window's surface,** and GDK counts the whole surface as the window's frame. The window's bounds come from where the title bar and the content are laid out on the surface (`drawn_frame` in `src/tauri/linux_window.rs`).
9. **On Wayland, GTK 3 gives the whole monitor as the work area.** The part the desktop leaves free of its own bars is read from the X server the desktop runs for X11 programs (`free_area` in `src/tauri/linux_window.rs`).
10. **A dialog covers the top row the window is found by.** While one of the app's dialogs is on the screen, commands that send no input use the place the window last had.
11. **A dialog takes the keyboard a moment after it comes up.** Keys wait until the dialog has it.
12. **GTK draws the menu bar's labels lighter until the desktop has made the window the active one,** which is after the window's first picture. `launch.spec.js` allows that one change.
13. **A hidden integration run shows its windows too.** On Linux they are shown on a virtual display nobody sees, so whether a file dialog is answered from the stub goes by whether the app runs on the user's desktop, not by whether its windows are hidden.
