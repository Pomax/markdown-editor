//! The macOS runner for the real-input tests, with the commands and the
//! answers of the Windows runner (`win-runner.rs`). It finds the app's
//! window by the app's process id through Accessibility, brings it to the
//! front, sends real keyboard and mouse input through Core Graphics events,
//! and reads the screen with `screencapture`. It sends keys only while the
//! app is in front, and clicks and starts drags only where a window of the
//! app is the one under the point, so input never goes to another program.
//! The process that runs it needs the Accessibility and Screen Recording
//! permissions. One command per run; the answer is one JSON line on
//! standard output, an error a message on standard error and exit code 1.
//!
//! Points are of the main window's client area, its content below the
//! title bar, in physical pixels.
//!
//! Commands:
//! - `window <pid>`: the window's title, whether it is visible and in
//!   front, and its client area on screen, in physical pixels
//! - `focus <pid>`: brings the window to the front
//! - `keys <pid> <combination>...`: presses each key combination in turn,
//!   written as Playwright writes them: `Meta+Shift+Z`, `End`, `F10`
//! - `type <pid> <text>`: types the text
//! - `click <pid> <x> <y>`: clicks at a point of the client area
//! - `drag <pid> <x> <y> <x> <y>`: presses the left button at the first
//!   point, moves to the second in steps and lets go there
//! - `watch <pid> <x> <y> <x> <y>`: drags while `screencapture` records
//!   the screen, and counts the black pixels of the client area in ten
//!   frames a second of the recording, the first from before the drag
//! - `windows <pid>`: the process's windows, with whether each is a window
//!   of its own in the system and whether it has a frame
//! - `at <pid> <x> <y>`: the titles of the windows under a point, front
//!   first
//! - `screenshot <pid> <path>`: writes the client area to a PNG file
//! - `menu <pid>`: refused; the menu bar of a macOS app has no menu mode
//! - `permissions [ask]`: whether the process that runs the runner has the
//!   Accessibility and Screen Recording permissions; with `ask`, the system
//!   first asks the user for the ones it lacks

// A runner with a warning does not build, so no test runs on code that
// warns.
#![deny(warnings)]

#[cfg(target_os = "macos")]
#[path = "../mac_keys.rs"]
mod mac_keys;

use serde_json::Value;

/// The points a drag moves through from one point to another, in even
/// steps, ending on the second point.
fn drag_path(from: (f64, f64), to: (f64, f64), steps: u32) -> Vec<(f64, f64)> {
    let steps = steps.max(1);
    (1..=steps)
        .map(|step| {
            let part = f64::from(step) / f64::from(steps);
            (
                from.0 + (to.0 - from.0) * part,
                from.1 + (to.1 - from.1) * part,
            )
        })
        .collect()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(answer) => println!("{answer}"),
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    }
}

/// Runs one command.
#[cfg(target_os = "macos")]
fn run(args: &[String]) -> Result<Value, String> {
    mac::run(args)
}

/// The runner sends input through macOS only.
#[cfg(not(target_os = "macos"))]
fn run(_args: &[String]) -> Result<Value, String> {
    let _ = drag_path;
    Err("the runner works on macOS only".to_string())
}

#[cfg(target_os = "macos")]
mod mac {
    use super::drag_path;
    use super::mac_keys::{Key, Modifier, parse_combo};
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use objc2_app_kit::NSEventModifierFlags;
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use serde_json::{Value, json};
    use std::ffi::c_void;
    use std::time::Duration;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> *const c_void;
        fn AXUIElementCopyAttributeValue(
            element: *const c_void,
            attribute: *const c_void,
            value: *mut *const c_void,
        ) -> i32;
        fn AXUIElementSetAttributeValue(
            element: *const c_void,
            attribute: *const c_void,
            value: *const c_void,
        ) -> i32;
        fn AXUIElementPerformAction(element: *const c_void, action: *const c_void) -> i32;
        fn AXValueGetValue(value: *const c_void, kind: u32, out: *mut c_void) -> bool;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const c_void;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
        fn CGEventCreateKeyboardEvent(source: *const c_void, key: u16, down: bool)
        -> *const c_void;
        fn CGEventSourceCreate(state: i32) -> *const c_void;
        fn CGEventCreateMouseEvent(
            source: *const c_void,
            kind: u32,
            point: NSPoint,
            button: u32,
        ) -> *const c_void;
        fn CGEventSetFlags(event: *const c_void, flags: u64);
        fn CGEventKeyboardSetUnicodeString(event: *const c_void, length: usize, text: *const u16);
        fn CGEventSetIntegerValueField(event: *const c_void, field: u32, value: i64);
        fn CGEventPost(tap: u32, event: *const c_void);
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(object: *const c_void);
        static kCFBooleanTrue: *const c_void;
    }

    /// The event tap events are posted at: where the system's own input
    /// devices' events come in.
    const HID_EVENT_TAP: u32 = 0;

    /// The Core Graphics mouse event types the runner sends.
    const LEFT_MOUSE_DOWN: u32 = 1;
    const LEFT_MOUSE_UP: u32 = 2;
    const MOUSE_MOVED: u32 = 5;
    const LEFT_MOUSE_DRAGGED: u32 = 6;

    /// The field of a mouse event that holds its click count.
    const CLICK_STATE: u32 = 1;

    /// The kinds of Accessibility value: a point and a size.
    const AX_POINT: u32 = 1;
    const AX_SIZE: u32 = 2;

    /// The window list options: windows on screen, without the desktop.
    const ON_SCREEN_ONLY: u32 = 1;
    const EXCLUDE_DESKTOP: u32 = 16;

    /// The style of a window with a title bar, as Tauri makes the main
    /// window: titled, closable, miniaturizable and resizable.
    const TITLED_WINDOW: usize = 1 | 2 | 4 | 8;

    /// How long `focus` waits for the app to come to the front.
    const FOCUS_TRIES: u32 = 50;

    /// How many steps a drag moves in, and a watched drag.
    const DRAG_STEPS: u32 = 20;
    const WATCH_STEPS: u32 = 60;

    /// How long a typist at 200 words a minute, 1000 characters a minute,
    /// takes for one key press: the time `type` takes between its keys.
    const KEY_PRESS: Duration = Duration::from_millis(60);

    /// How long a drag waits after pressing the button and after each step.
    const DRAG_PAUSE: Duration = Duration::from_millis(15);

    /// How wide the bands at the window's edges are in which black pixels
    /// are counted apart.
    const EDGE: i64 = 50;

    /// A Core Foundation object this runner owns, released when dropped.
    struct Owned(*const c_void);

    impl Drop for Owned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // Safe: the runner holds the one reference it was given.
                unsafe { CFRelease(self.0) };
            }
        }
    }

    /// A Core Foundation object as the Objective-C object it bridges to.
    fn object(pointer: *const c_void) -> &'static AnyObject {
        // Safe: Core Foundation objects bridge toll-free to Objective-C
        // objects, and callers keep them alive while they use them.
        unsafe { &*pointer.cast::<AnyObject>() }
    }

    /// An Accessibility attribute of an element, owned.
    fn attribute(element: *const c_void, name: &str) -> Option<Owned> {
        let name = NSString::from_str(name);
        let mut value: *const c_void = std::ptr::null();
        // Safe: the element is live, the name is a string, and the
        // out-pointer points at a local.
        let error = unsafe {
            AXUIElementCopyAttributeValue(element, Retained::as_ptr(&name).cast(), &mut value)
        };
        (error == 0 && !value.is_null()).then(|| Owned(value))
    }

    /// A string attribute of an element.
    fn string_attribute(element: *const c_void, name: &str) -> String {
        attribute(element, name)
            .map(|value| {
                // Safe: the attribute is a string, kept alive by `value`.
                let text: &NSString = unsafe { &*value.0.cast::<NSString>() };
                text.to_string()
            })
            .unwrap_or_default()
    }

    /// A boolean attribute of an element.
    fn bool_attribute(element: *const c_void, name: &str) -> bool {
        attribute(element, name).is_some_and(|value| {
            // Safe: a boolean attribute bridges to an NSNumber.
            unsafe { msg_send![object(value.0), boolValue] }
        })
    }

    /// The frame of an element on screen, in points from the top left of
    /// the main display.
    fn frame(element: *const c_void) -> NSRect {
        let mut origin = NSPoint::new(0.0, 0.0);
        let mut size = NSSize::new(0.0, 0.0);
        // Safe: the values are of the kinds asked for, and the out-pointers
        // point at locals of those kinds.
        unsafe {
            if let Some(value) = attribute(element, "AXPosition") {
                AXValueGetValue(value.0, AX_POINT, (&mut origin as *mut NSPoint).cast());
            }
            if let Some(value) = attribute(element, "AXSize") {
                AXValueGetValue(value.0, AX_SIZE, (&mut size as *mut NSSize).cast());
            }
        }
        NSRect::new(origin, size)
    }

    /// The kind of Accessibility value that is a range of text.
    const AX_RANGE: u32 = 4;

    /// Whether the element that has the app's keyboard focus has text
    /// selected, as it shows on screen.
    fn has_selection(app: &App) -> bool {
        let Some(focused) = attribute(app.element.0, "AXFocusedUIElement") else {
            return false;
        };
        let Some(range) = attribute(focused.0, "AXSelectedTextRange") else {
            return false;
        };
        let mut selected: [isize; 2] = [0, 0];
        // Safe: the value is a range, two signed integers, and the
        // out-pointer points at two of them.
        let read = unsafe { AXValueGetValue(range.0, AX_RANGE, selected.as_mut_ptr().cast()) };
        read && selected[1] > 0
    }

    /// A window of the app, as Accessibility gives it.
    struct Window {
        element: *const c_void,
        title: String,
        frame: NSRect,
        standard: bool,
        framed: bool,
        main: bool,
        minimized: bool,
    }

    /// The app's Accessibility element and its windows, which the element
    /// and the list keep alive.
    struct App {
        element: Owned,
        _list: Option<Owned>,
        windows: Vec<Window>,
    }

    impl App {
        fn of(pid: i32) -> Result<App, String> {
            // Safe: asks whether this process may use Accessibility.
            if !unsafe { AXIsProcessTrusted() } {
                return Err("this terminal needs the Accessibility permission (System Settings, Privacy & Security, Accessibility)".to_string());
            }
            // Safe: makes the Accessibility element of a process.
            let element = Owned(unsafe { AXUIElementCreateApplication(pid) });
            let list = attribute(element.0, "AXWindows");
            let mut windows = Vec::new();
            if let Some(list) = &list {
                let array = object(list.0);
                // Safe: the list is an array of window elements.
                let count: usize = unsafe { msg_send![array, count] };
                for index in 0..count {
                    // Safe: the index is within the array.
                    let window: *const AnyObject =
                        unsafe { msg_send![array, objectAtIndex: index] };
                    let window = window.cast::<c_void>();
                    windows.push(Window {
                        element: window,
                        title: string_attribute(window, "AXTitle"),
                        frame: frame(window),
                        standard: string_attribute(window, "AXSubrole") == "AXStandardWindow",
                        framed: attribute(window, "AXCloseButton").is_some(),
                        main: bool_attribute(window, "AXMain"),
                        minimized: bool_attribute(window, "AXMinimized"),
                    });
                }
            }
            Ok(App {
                element,
                _list: list,
                windows,
            })
        }

        /// The app's main window: its largest standard window.
        fn main_window(&self) -> Option<&Window> {
            self.windows
                .iter()
                .filter(|window| window.standard)
                .max_by(|a, b| {
                    let area = |window: &Window| window.frame.size.width * window.frame.size.height;
                    area(a).total_cmp(&area(b))
                })
        }

        /// Whether the app is the one in front.
        fn in_front(&self) -> bool {
            bool_attribute(self.element.0, "AXFrontmost")
        }
    }

    /// The number of physical pixels to a point on the main screen.
    fn scale() -> f64 {
        // Safe: reads the main screen's scale.
        unsafe {
            let screen: *const AnyObject = msg_send![class!(NSScreen), mainScreen];
            if screen.is_null() {
                return 1.0;
            }
            msg_send![screen, backingScaleFactor]
        }
    }

    /// The height of a window's title bar, in points.
    fn title_bar_height() -> f64 {
        let content = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(800.0, 600.0));
        // Safe: asks AppKit how large a window is for a content area.
        let whole: NSRect = unsafe {
            msg_send![class!(NSWindow), frameRectForContentRect: content, styleMask: TITLED_WINDOW]
        };
        whole.size.height - content.size.height
    }

    /// The window's client area on screen, in points: everything below its
    /// title bar.
    fn client_area(window: &Window) -> NSRect {
        let bar = if window.framed {
            title_bar_height()
        } else {
            0.0
        };
        NSRect::new(
            NSPoint::new(window.frame.origin.x, window.frame.origin.y + bar),
            NSSize::new(
                window.frame.size.width,
                (window.frame.size.height - bar).max(0.0),
            ),
        )
    }

    /// A point of the client area, in physical pixels, on screen in points.
    fn screen_point(window: &Window, x: f64, y: f64) -> NSPoint {
        let client = client_area(window);
        let scale = scale();
        NSPoint::new(client.origin.x + x / scale, client.origin.y + y / scale)
    }

    /// The whole numbers a command's arguments give, as many as it needs,
    /// or the error that says what it needs.
    fn numbers(arguments: &[String], count: usize, needs: &str) -> Result<Vec<f64>, String> {
        (0..count)
            .map(|index| {
                arguments
                    .get(index)
                    .and_then(|value| value.parse::<f64>().ok())
                    .ok_or_else(|| needs.to_string())
            })
            .collect()
    }

    /// Whether this process has the Accessibility and the Screen Recording
    /// permissions, after asking the system to ask the user for the ones it
    /// lacks when `ask` is given.
    fn permissions(ask: bool) -> Value {
        // Safe: builds the options dictionary Accessibility reads, and asks
        // the system about, or for, this process's permissions.
        let (accessibility, screen_recording) = unsafe {
            if ask {
                let prompt = NSString::from_str("AXTrustedCheckOptionPrompt");
                let yes: *const AnyObject = msg_send![class!(NSNumber), numberWithBool: true];
                let options: *const AnyObject = msg_send![
                    class!(NSDictionary),
                    dictionaryWithObject: yes,
                    forKey: &*prompt
                ];
                let accessibility = AXIsProcessTrustedWithOptions(options.cast());
                let screen_recording =
                    CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess();
                (accessibility, screen_recording)
            } else {
                (AXIsProcessTrusted(), CGPreflightScreenCaptureAccess())
            }
        };
        json!({ "accessibility": accessibility, "screenRecording": screen_recording })
    }

    /// Runs one command.
    pub fn run(args: &[String]) -> Result<Value, String> {
        let (command, rest) = args
            .split_first()
            .ok_or_else(|| "a command is needed".to_string())?;
        if command == "permissions" {
            return Ok(permissions(rest.first().map(String::as_str) == Some("ask")));
        }
        let pid: i32 = rest
            .first()
            .and_then(|pid| pid.parse().ok())
            .ok_or_else(|| "a process id is needed".to_string())?;
        let arguments = &rest[1..];
        let app = App::of(pid)?;
        if command == "windows" {
            return Ok(process_windows(&app));
        }
        if command == "dialogs" {
            return Ok(dialogs(&app));
        }
        let window = app
            .main_window()
            .ok_or_else(|| format!("no app window for process {pid}"))?;
        match command.as_str() {
            "window" => Ok(describe_window(&app, window)),
            "focus" => focus(&app, window, pid),
            "keys" => {
                for combo in arguments {
                    let combo = match combo.as_str() {
                        "LineEnd" | "LineStart" => {
                            let end = combo == "LineEnd";
                            require_in_front(pid)?;
                            // A person who sees text selected and wants the
                            // caret at the end of its line first drops the
                            // caret at that end of the selection with the
                            // arrow key, as Cmd and an arrow go from the
                            // other end of a selection on macOS.
                            if has_selection(&app) {
                                let (_, arrow) =
                                    parse_combo(if end { "ArrowRight" } else { "ArrowLeft" })?;
                                press(&[], arrow.as_ref());
                                std::thread::sleep(Duration::from_millis(50));
                            }
                            if end {
                                "Meta+ArrowRight"
                            } else {
                                "Meta+ArrowLeft"
                            }
                        }
                        other => other,
                    };
                    let (modifiers, key) = parse_combo(combo)?;
                    require_in_front(pid)?;
                    press(&modifiers, key.as_ref());
                    std::thread::sleep(Duration::from_millis(50));
                }
                Ok(json!(true))
            }
            "type" => {
                require_in_front(pid)?;
                for character in arguments.join(" ").chars() {
                    let key = Key::typing(character);
                    let shift = if key.needs_shift {
                        vec![Modifier::Shift]
                    } else {
                        Vec::new()
                    };
                    press(&shift, Some(&key));
                    std::thread::sleep(KEY_PRESS);
                }
                Ok(json!(true))
            }
            "click" => {
                let point = numbers(arguments, 2, "click needs x and y")?;
                click(pid, screen_point(window, point[0], point[1]))?;
                Ok(json!(true))
            }
            "drag" => {
                let points = numbers(arguments, 4, "drag needs x and y to start and to end at")?;
                let from = screen_point(window, points[0], points[1]);
                let to = screen_point(window, points[2], points[3]);
                drag(pid, from, to, DRAG_STEPS, || {})?;
                Ok(json!(true))
            }
            "watch" => {
                let points = numbers(arguments, 4, "watch needs x and y to start and to end at")?;
                let from = screen_point(window, points[0], points[1]);
                let to = screen_point(window, points[2], points[3]);
                watch(pid, window, from, to)
            }
            "at" => {
                let point = numbers(arguments, 2, "at needs x and y")?;
                Ok(json!(owners(screen_point(window, point[0], point[1]))))
            }
            "screenshot" => {
                let path = arguments
                    .first()
                    .ok_or_else(|| "screenshot needs the path of the file to write".to_string())?;
                let client = client_area(window);
                capture(client, path, "png")?;
                let scale = scale();
                Ok(json!({
                    "path": path,
                    "width": (client.size.width * scale).round(),
                    "height": (client.size.height * scale).round(),
                }))
            }
            "menu" => Err("the menu bar of a macOS app has no menu mode".to_string()),
            other => Err(format!("unknown command {other}")),
        }
    }

    /// The window's title, visibility, whether the app is in front, whether
    /// the window itself is the app's main window while it is, and its
    /// client area in physical pixels.
    fn describe_window(app: &App, window: &Window) -> Value {
        let client = client_area(window);
        let scale = scale();
        let in_front = app.in_front();
        json!({
            "title": window.title,
            "visible": !window.minimized,
            "inFront": in_front,
            "foreground": in_front && window.main,
            "client": {
                "x": (client.origin.x * scale).round(),
                "y": (client.origin.y * scale).round(),
                "width": (client.size.width * scale).round(),
                "height": (client.size.height * scale).round(),
            },
        })
    }

    /// The windows of the process that are not minimized, each with its
    /// title, whether the system shows it as a window of its own (a
    /// standard window, which Mission Control and the Window menu list),
    /// and whether it has a title bar.
    /// The app's dialogs on screen, as a person sees them: each sheet on one
    /// of its windows and each dialog window, with its kind, title and
    /// frame in points from the top left of the main display.
    fn dialogs(app: &App) -> Value {
        let describe = |element: *const c_void, kind: &str| {
            let frame = frame(element);
            json!({
                "kind": kind,
                "title": string_attribute(element, "AXTitle"),
                "frame": {
                    "x": frame.origin.x,
                    "y": frame.origin.y,
                    "width": frame.size.width,
                    "height": frame.size.height,
                },
            })
        };
        let mut found = Vec::new();
        for window in app.windows.iter().filter(|window| !window.minimized) {
            let subrole = string_attribute(window.element, "AXSubrole");
            if subrole == "AXDialog" || subrole == "AXSystemDialog" {
                found.push(describe(window.element, "window"));
            }
            let Some(children) = attribute(window.element, "AXChildren") else {
                continue;
            };
            let array = object(children.0);
            // Safe: the children are an array of elements.
            let count: usize = unsafe { msg_send![array, count] };
            for index in 0..count {
                // Safe: the index is within the array.
                let child: *const AnyObject = unsafe { msg_send![array, objectAtIndex: index] };
                let child = child.cast::<c_void>();
                if string_attribute(child, "AXRole") == "AXSheet" {
                    found.push(describe(child, "sheet"));
                }
            }
        }
        Value::Array(found)
    }

    fn process_windows(app: &App) -> Value {
        app.windows
            .iter()
            .filter(|window| !window.minimized)
            .map(|window| {
                json!({
                    "title": window.title,
                    "inTaskbar": window.standard,
                    "framed": window.framed,
                })
            })
            .collect()
    }

    /// Refuses input unless the app is in front.
    fn require_in_front(pid: i32) -> Result<(), String> {
        if App::of(pid)?.in_front() {
            Ok(())
        } else {
            Err("the app's window is not in front; no input was sent".to_string())
        }
    }

    /// Brings the app to the front, with the window raised and made its
    /// main window.
    fn focus(app: &App, window: &Window, pid: i32) -> Result<Value, String> {
        let frontmost = NSString::from_str("AXFrontmost");
        let main = NSString::from_str("AXMain");
        let raise = NSString::from_str("AXRaise");
        // Safe: sets attributes of, and performs an action on, live
        // Accessibility elements, and asks a running app to activate.
        unsafe {
            AXUIElementSetAttributeValue(
                app.element.0,
                Retained::as_ptr(&frontmost).cast(),
                kCFBooleanTrue,
            );
            AXUIElementSetAttributeValue(
                window.element,
                Retained::as_ptr(&main).cast(),
                kCFBooleanTrue,
            );
            AXUIElementPerformAction(window.element, Retained::as_ptr(&raise).cast());
            let running: *const AnyObject = msg_send![
                class!(NSRunningApplication),
                runningApplicationWithProcessIdentifier: pid
            ];
            if !running.is_null() {
                let _: bool = msg_send![running, activateWithOptions: 3usize];
            }
        }
        for _ in 0..FOCUS_TRIES {
            let now = App::of(pid)?;
            if now.in_front() {
                if let Some(window) = now.main_window() {
                    return Ok(describe_window(&now, window));
                }
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Err("the app's window did not come to the front".to_string())
    }

    /// Posts an event at the system's input, and lets it go.
    fn post(event: *const c_void) {
        if event.is_null() {
            return;
        }
        let started = std::time::Instant::now();
        // Safe: posts and releases an event the runner made.
        unsafe {
            CGEventPost(HID_EVENT_TAP, event);
            CFRelease(event);
        }
        if std::env::var_os("TRACE_KEY_PATH").is_some() {
            eprintln!("[runner] posting an event took {:?}", started.elapsed());
        }
    }

    /// `kCGEventSourceStateHIDSystemState`: the state of the keyboard and
    /// mouse the system itself has, which a real keyboard's events come from.
    const HID_SYSTEM_STATE: i32 = 1;

    /// `NX_NONCOALSESCEDMASK`, set on every event a real keyboard sends.
    const NON_COALESCED: u64 = 0x100;

    /// The bit a real keyboard sets for the left one of a modifier key, as
    /// its key goes down and while it is held.
    fn left_key_bit(modifier: Modifier) -> u64 {
        match modifier {
            Modifier::Control => 0x01,
            Modifier::Shift => 0x02,
            Modifier::Command => 0x08,
            Modifier::Option => 0x20,
        }
    }

    /// The flags a real keyboard sets on its events while modifier keys
    /// are held: each one's flag and its left-key bit.
    fn held_flags(held: &[Modifier]) -> u64 {
        held.iter().fold(NON_COALESCED, |flags, modifier| {
            flags | modifier.flag().0 as u64 | left_key_bit(*modifier)
        })
    }

    /// Prints how long a step took, when it ends, if `TRACE_KEY_PATH` asks
    /// for the runner's timings.
    struct Timed(std::time::Instant, &'static str);

    impl Drop for Timed {
        fn drop(&mut self) {
            if std::env::var_os("TRACE_KEY_PATH").is_some() {
                eprintln!("[runner] {} took {:?}", self.1, self.0.elapsed());
            }
        }
    }

    thread_local! {
        /// The event source of the system's keyboard state, made once:
        /// making one takes about a third of a second, longer than a person
        /// takes between two keys.
        static KEYBOARD_SOURCE: *const c_void =
            // Safe: makes an event source, which the runner keeps for as
            // long as it runs.
            unsafe { CGEventSourceCreate(HID_SYSTEM_STATE) };
    }

    /// The event source of the system's keyboard state.
    fn keyboard_source() -> *const c_void {
        KEYBOARD_SOURCE.with(|source| *source)
    }

    /// A key event as a real keyboard sends it: from the system's keyboard
    /// state, with the flags of the modifier keys held. A key that types
    /// with no modifier key but Shift held carries its text.
    fn key_event(
        source: *const c_void,
        code: u16,
        down: bool,
        flags: u64,
        text: &str,
    ) -> *const c_void {
        let started = std::time::Instant::now();
        let _timed = Timed(started, "making a key event");
        // Safe: makes an event and sets its fields; the text outlives the
        // call that copies it.
        unsafe {
            let event = CGEventCreateKeyboardEvent(source, code, down);
            if !event.is_null() {
                CGEventSetFlags(event, flags);
                if !text.is_empty() {
                    let units: Vec<u16> = text.encode_utf16().collect();
                    CGEventKeyboardSetUnicodeString(event, units.len(), units.as_ptr());
                }
            }
            event
        }
    }

    /// Presses a key with the modifiers held, or just the modifiers, as a
    /// person does on a real keyboard: each modifier down, the key down and
    /// up, each modifier up.
    fn press(modifiers: &[Modifier], key: Option<&Key>) {
        let mut held = modifiers.to_vec();
        if key.is_some_and(|key| key.needs_shift) && !held.contains(&Modifier::Shift) {
            held.push(Modifier::Shift);
        }
        let source = keyboard_source();
        let mut down = Vec::new();
        for modifier in &held {
            down.push(*modifier);
            post(key_event(
                source,
                modifier.code(),
                true,
                held_flags(&down),
                "",
            ));
        }
        if let Some(key) = key {
            let shift = held.contains(&Modifier::Shift);
            let only_shift = held.iter().all(|modifier| *modifier == Modifier::Shift);
            let text = if !only_shift {
                ""
            } else if shift {
                &key.shifted
            } else {
                &key.plain
            };
            let mut flags = held_flags(&held);
            if key.function {
                flags |= NSEventModifierFlags::Function.0 as u64;
            }
            post(key_event(source, key.code, true, flags, text));
            post(key_event(source, key.code, false, flags, text));
        }
        for modifier in held.iter().rev() {
            down.retain(|held| held != modifier);
            post(key_event(
                source,
                modifier.code(),
                false,
                held_flags(&down),
                "",
            ));
        }
    }

    /// A mouse event at a point on screen.
    fn mouse_event(kind: u32, point: NSPoint) -> *const c_void {
        // Safe: makes an event and sets its click count.
        unsafe {
            let event = CGEventCreateMouseEvent(std::ptr::null(), kind, point, 0);
            if !event.is_null() {
                CGEventSetIntegerValueField(event, CLICK_STATE, 1);
            }
            event
        }
    }

    /// The windows on screen at a point, or within a number of points of
    /// it, front first: each window's owner process, its title, and a line
    /// that describes it in full, with its owner's name, its layer and its
    /// bounds.
    fn windows_at(point: NSPoint, slack: f64) -> Vec<(i32, String, String)> {
        // Safe: copies the window list, which `list` releases.
        let list =
            Owned(unsafe { CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP, 0) });
        if list.0.is_null() {
            return Vec::new();
        }
        let array = object(list.0);
        let key = |name: &str| NSString::from_str(name);
        let number = |dictionary: &AnyObject, name: &str| -> f64 {
            // Safe: reads a number of a window's description.
            unsafe {
                let value: *const AnyObject = msg_send![dictionary, objectForKey: &*key(name)];
                if value.is_null() {
                    0.0
                } else {
                    msg_send![value, doubleValue]
                }
            }
        };
        let text = |dictionary: &AnyObject, name: &str| -> String {
            // Safe: reads a string of a window's description.
            unsafe {
                let value: *const NSString = msg_send![dictionary, objectForKey: &*key(name)];
                value.as_ref().map(NSString::to_string).unwrap_or_default()
            }
        };
        // Safe: the list is an array of window descriptions.
        let count: usize = unsafe { msg_send![array, count] };
        let mut found = Vec::new();
        for index in 0..count {
            // Safe: the index is within the array, and each description
            // holds its bounds as a dictionary.
            let (description, bounds) = unsafe {
                let description: *const AnyObject = msg_send![array, objectAtIndex: index];
                let description = &*description;
                let bounds: *const AnyObject =
                    msg_send![description, objectForKey: &*key("kCGWindowBounds")];
                (description, bounds)
            };
            // The Dock's windows span the whole screen and pass the mouse
            // on to the window below them away from the Dock itself, which
            // `in_free_area` stands in for. The pointer is drawn in a window
            // of the Window Server's, which is where the pointer is and
            // takes no click.
            if bounds.is_null()
                || number(description, "kCGWindowAlpha") <= 0.0
                || text(description, "kCGWindowOwnerName") == "Dock"
                || (text(description, "kCGWindowOwnerName") == "Window Server"
                    && text(description, "kCGWindowName") == "Cursor")
            {
                continue;
            }
            // Safe: the bounds are live while the list is.
            let bounds = unsafe { &*bounds };
            let (x, y) = (number(bounds, "X"), number(bounds, "Y"));
            let (width, height) = (number(bounds, "Width"), number(bounds, "Height"));
            if point.x >= x - slack
                && point.x < x + width + slack
                && point.y >= y - slack
                && point.y < y + height + slack
            {
                let owner = number(description, "kCGWindowOwnerPID") as i32;
                let title = text(description, "kCGWindowName");
                let detail = format!(
                    "{:?} of {} (process {owner}), layer {}, at {x},{y} {width}x{height}",
                    title,
                    text(description, "kCGWindowOwnerName"),
                    number(description, "kCGWindowLayer"),
                );
                found.push((owner, title, detail));
            }
        }
        found
    }

    /// The titles of the windows at a point, front first.
    fn owners(point: NSPoint) -> Vec<String> {
        windows_at(point, 0.0)
            .into_iter()
            .map(|(_, title, _)| title)
            .collect()
    }

    /// How far outside a window a drag may start, in points: the band of a
    /// window's edge that resizes it lies just outside its frame.
    const EDGE_SLACK: f64 = 5.0;

    /// Whether a point, in points from the top left of the first screen, is
    /// in the part of a screen that the menu bar and the Dock leave free.
    fn in_free_area(point: NSPoint) -> bool {
        // Safe: reads the frames of the screens, which AppKit counts up
        // from the first screen's bottom.
        unsafe {
            let screens: *const AnyObject = msg_send![class!(NSScreen), screens];
            let count: usize = msg_send![screens, count];
            if count == 0 {
                return true;
            }
            let first: *const AnyObject = msg_send![screens, objectAtIndex: 0usize];
            let primary: NSRect = msg_send![first, frame];
            let y = primary.size.height - point.y;
            (0..count).any(|index| {
                let screen: *const AnyObject = msg_send![screens, objectAtIndex: index];
                let free: NSRect = msg_send![screen, visibleFrame];
                point.x >= free.origin.x
                    && point.x < free.origin.x + free.size.width
                    && y > free.origin.y
                    && y <= free.origin.y + free.size.height
            })
        }
    }

    /// Refuses a point that a window of another process covers, or within a
    /// number of points of which no window is.
    fn require_under_point(pid: i32, point: NSPoint, slack: f64, what: &str) -> Result<(), String> {
        if !in_free_area(point) {
            return Err(format!(
                "the mouse was not moved, as {what} ({}, {}) is on the menu bar or the Dock, outside the part of the screen they leave free",
                point.x, point.y
            ));
        }
        let windows = windows_at(point, slack);
        match windows.first() {
            Some((owner, _, _)) if *owner == pid => Ok(()),
            Some((owner, title, _)) => Err(format!(
                "the mouse was not moved, as {what} ({}, {}) is not on the app's window: the window there is \"{title}\" of process {owner}, and the app is process {pid}; the windows there, front first: {:#?}",
                point.x,
                point.y,
                windows
                    .iter()
                    .map(|(_, _, detail)| detail)
                    .collect::<Vec<_>>()
            )),
            None => Err(format!(
                "the mouse was not moved, as {what} ({}, {}) is not on the app's window: no window is there",
                point.x, point.y
            )),
        }
    }

    /// Clicks at a point on screen, if a window of the app is the one under
    /// it.
    fn click(pid: i32, point: NSPoint) -> Result<(), String> {
        // Another app's window that came in front since the app was
        // brought forward is put behind it again, as a person brings back
        // the window they are working in, before the point is checked.
        if require_under_point(pid, point, 0.0, "that point").is_err() {
            if let Ok(app) = App::of(pid) {
                if let Some(window) = app.main_window() {
                    let _ = focus(&app, window, pid);
                }
            }
        }
        require_under_point(pid, point, 0.0, "that point")?;
        post(mouse_event(MOUSE_MOVED, point));
        std::thread::sleep(DRAG_PAUSE);
        post(mouse_event(LEFT_MOUSE_DOWN, point));
        post(mouse_event(LEFT_MOUSE_UP, point));
        Ok(())
    }

    /// Presses the left button at a point on screen, moves to another point
    /// in steps, and lets go there, if a window of the app is the one under
    /// the first point. `after_step` runs after each step's wait.
    fn drag(
        pid: i32,
        from: NSPoint,
        to: NSPoint,
        steps: u32,
        mut after_step: impl FnMut(),
    ) -> Result<(), String> {
        require_under_point(pid, from, EDGE_SLACK, "the starting point")?;
        post(mouse_event(MOUSE_MOVED, from));
        std::thread::sleep(DRAG_PAUSE);
        post(mouse_event(LEFT_MOUSE_DOWN, from));
        std::thread::sleep(DRAG_PAUSE);
        for (x, y) in drag_path((from.x, from.y), (to.x, to.y), steps) {
            post(mouse_event(LEFT_MOUSE_DRAGGED, NSPoint::new(x, y)));
            std::thread::sleep(DRAG_PAUSE);
            after_step();
        }
        post(mouse_event(LEFT_MOUSE_UP, to));
        Ok(())
    }

    /// Writes an area of the screen, in points, to a file of a type.
    fn capture(area: NSRect, path: &str, kind: &str) -> Result<(), String> {
        let region = format!(
            "{},{},{},{}",
            area.origin.x.round(),
            area.origin.y.round(),
            area.size.width.round(),
            area.size.height.round()
        );
        let status = std::process::Command::new("screencapture")
            .args(["-x", "-R", &region, "-t", kind, path])
            .status()
            .map_err(|error| format!("could not run screencapture: {error}"))?;
        if !status.success() {
            return Err("screencapture failed; this terminal needs the Screen Recording permission (System Settings, Privacy & Security, Screen Recording)".to_string());
        }
        Ok(())
    }

    /// The black pixels of a frame of `width` by `height` pixels of three
    /// bytes each, red, green and blue, row by row from the top left: how
    /// many there are, how many of them lie in its right, bottom and top
    /// bands of `edge` pixels, and the frame's size.
    fn count_black_frame(frame: &[u8], width: usize, height: usize, edge: usize) -> Value {
        let (mut count, mut at_right, mut at_bottom, mut at_top) = (0, 0, 0, 0);
        for (y, row) in frame.chunks_exact(width * 3).take(height).enumerate() {
            for (x, pixel) in row.chunks_exact(3).enumerate() {
                if pixel != [0, 0, 0] {
                    continue;
                }
                count += 1;
                if x + edge >= width {
                    at_right += 1;
                }
                if y + edge >= height {
                    at_bottom += 1;
                }
                if y < edge {
                    at_top += 1;
                }
            }
        }
        json!({
            "count": count,
            "right": at_right,
            "bottom": at_bottom,
            "top": at_top,
            "width": width,
            "height": height,
        })
    }

    /// How long the screen recorder takes to start recording.
    const RECORDING_START: Duration = Duration::from_millis(1000);

    /// How long the recording goes on after the drag's button is let go.
    const SETTLE_AFTER_DRAG: Duration = Duration::from_millis(200);

    /// Drags from one point to another at full speed while macOS's own
    /// `screencapture` records the screen, stops the recording once the
    /// button is let go, and then has ffmpeg split the recording into ten
    /// frames a second of the main window's client area, one frame a point
    /// to a pixel, and counts the black pixels of every frame. The first
    /// frame, recorded before the drag starts, is the one before it.
    fn watch(pid: i32, window: &Window, from: NSPoint, to: NSPoint) -> Result<Value, String> {
        let area = client_area(window);
        let (width, height) = (
            area.size.width.round() as usize,
            area.size.height.round() as usize,
        );
        let movie = std::env::temp_dir().join(format!("mac-runner-{}.mov", std::process::id()));
        let _ = std::fs::remove_file(&movie);
        // screencapture records until a character is typed into its input,
        // without the pointer, which is black and no black field.
        let mut recorder = std::process::Command::new("screencapture")
            .args(["-v", "-T", "0", "-x"])
            .arg(&movie)
            .stdin(std::process::Stdio::piped())
            // Its prompt goes nowhere: the runner's own output is its answer.
            .stdout(std::process::Stdio::null())
            .spawn()
            .map_err(|error| format!("could not run screencapture: {error}"))?;
        let mut typing = recorder
            .stdin
            .take()
            .ok_or_else(|| "screencapture took no input to stop it with".to_string())?;
        std::thread::sleep(RECORDING_START);
        let dragged = drag(pid, from, to, WATCH_STEPS, || {});
        // The frames the window draws as it settles after the button is let
        // go are recorded too; then screencapture is told to stop.
        std::thread::sleep(SETTLE_AFTER_DRAG);
        let stopped = std::io::Write::write_all(&mut typing, b"x\n");
        drop(typing);
        let recorded = recorder
            .wait()
            .map_err(|error| format!("screencapture did not finish: {error}"))?;
        dragged?;
        stopped.map_err(|error| format!("could not tell screencapture to stop: {error}"))?;
        if !recorded.success() {
            return Err(format!(
                "screencapture failed with {recorded}; this terminal needs the Screen Recording permission (System Settings, Privacy & Security, Screen Recording)"
            ));
        }
        // The recording is of the main screen, at a size of its own: the
        // client area is cut out of it in proportion to the screen's size
        // in points.
        // Safe: reads the main screen's frame.
        let screen: NSRect = unsafe {
            let main: *const AnyObject = msg_send![class!(NSScreen), mainScreen];
            msg_send![main, frame]
        };
        let filter = format!(
            "crop=iw*{w}:ih*{h}:iw*{x}:ih*{y},scale={width}:{height}:flags=neighbor",
            w = area.size.width / screen.size.width,
            h = area.size.height / screen.size.height,
            x = area.origin.x / screen.size.width,
            y = area.origin.y / screen.size.height,
        );
        let mut splitter = std::process::Command::new("ffmpeg")
            .args(["-nostdin", "-loglevel", "error", "-i"])
            .arg(&movie)
            .args([
                "-vf", &filter, "-r", "10", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .map_err(|error| {
                format!("could not run ffmpeg, which splits the recording into frames: {error}")
            })?;
        let mut output = splitter
            .stdout
            .take()
            .ok_or_else(|| "ffmpeg gave no output to read".to_string())?;
        let edge = (EDGE as f64 / scale()).round() as usize;
        // Each frame is counted as it is read, so no more than one frame is
        // ever held.
        let mut frame = vec![0u8; width * height * 3];
        let mut counted = Vec::new();
        let read = loop {
            match std::io::Read::read_exact(&mut output, &mut frame) {
                Ok(()) => counted.push(count_black_frame(&frame, width, height, edge)),
                Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => break Ok(()),
                Err(error) => break Err(error),
            }
        };
        let split = splitter
            .wait()
            .map_err(|error| format!("ffmpeg did not finish: {error}"))?;
        let _ = std::fs::remove_file(&movie);
        read.map_err(|error| format!("could not read the frames of the recording: {error}"))?;
        if !split.success() {
            return Err(format!(
                "ffmpeg could not split the recording into frames: {split}"
            ));
        }
        let mut frames = counted.into_iter();
        let before = frames
            .next()
            .ok_or_else(|| "the recording of the drag has no frames".to_string())?;
        let during: Vec<Value> = frames.collect();
        if during.is_empty() {
            return Err("the recording of the drag has only the frame before it".to_string());
        }
        Ok(json!({ "before": before, "during": during }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mac_runner_drags_in_even_steps_to_the_end_point() {
        assert_eq!(
            drag_path((0.0, 0.0), (40.0, -20.0), 4),
            vec![(10.0, -5.0), (20.0, -10.0), (30.0, -15.0), (40.0, -20.0)]
        );
        assert_eq!(drag_path((5.0, 5.0), (5.0, 5.0), 0), vec![(5.0, 5.0)]);
    }
}
