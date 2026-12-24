//! What the Linux input runner asks the app itself, for the real-input
//! tests on the desktop the user sits at, compiled only with the
//! `test-hooks` feature. On a Wayland desktop nothing outside an app can
//! ask where the app's windows are, which of them has the keyboard or what
//! is under the pointer, so the runner (`bin/x11-runner/native.rs`) asks
//! the app, which has all of it from GTK.
//!
//! With `TESTING_ON_DESKTOP` set, the app listens on a socket named after
//! its process id. The runner sends one command per line, the JSON array of
//! its words, and gets one JSON answer per line: `{"ok": answer}`, or
//! `{"error": message}`.
//!
//! Commands:
//! - `state`: the main window's title and scale, whether it is on the
//!   screen, whether the app has the keyboard (`active`) and whether the
//!   main window itself has it (`mainActive`), which of the app's windows
//!   has it, a menu or list that is popped up counted, and whether that
//!   one is a dialog (`front`), how many of the
//!   app's dialogs are on the screen (`dialogs`), the client area, which is
//!   the part from the top of the top row to the bottom of the tab bar, as
//!   a rectangle of the main window in physical pixels, that window's size
//!   (`surface`), where GDK says that window is on the screen (`root`), a
//!   point of the menu bar where a click opens nothing (`quiet`), and the
//!   pointer: which of the app's windows it is over,
//!   whether that is the main window, what part of the main window (`top`,
//!   `tabs`, `page` or `frame`), and where from the client area's top left
//!   corner. The pointer is null when it is over no window of the app. Also
//!   how wide and high the desktop is (`desktop`), in the desktop's units,
//!   from its top left corner to the far edges of its monitors, which the
//!   runner's mouse is told its places in.
//! - `document <label>`: where the webview of the document window with a
//!   label is in the main window, from the client area's top left corner,
//!   and how large, in physical pixels, the scale, and whether it is the
//!   document shown.
//! - `windows`: the app's windows, each with its title, its label when it
//!   is one of Tauri's, whether it is on the screen (`mapped`), whether it
//!   is a window of its own on the desktop (`inTaskbar`), whether it has a
//!   frame (`framed`), and where GDK says it is (`root`). A window that is
//!   not on the screen is neither a window of its own nor framed.
//! - `dialogs`: the app's dialogs on the screen, each with its title and
//!   size.
//! - `picture <path>`: writes a picture of the main window, drawn by the
//!   app as it draws it for the screen, to a PNG file, and answers with
//!   the rectangle each part has in that picture: the title bar, the menu
//!   bar, the top row, the document area and the tab bar. What the screen
//!   shows is compared with it.
//!
//! With `TRACE_LAUNCH_FROM` set to when the app was started, in
//! milliseconds since 1970, the app also prints a trace of its launch to
//! stderr, each line with how long after the start it was: `trace_launch`
//! has what is in it.

use gtk::glib::gobject_ffi;
use gtk::glib::translate::{IntoGlib, from_glib_none};
use gtk::prelude::*;
use serde_json::{Value, json};
use std::io::BufReader;
use std::os::unix::net::{UnixListener, UnixStream};
use tauri::{AppHandle, Manager};
use webkit2gtk::WebViewExt;

#[path = "bin/x11-runner/wire.rs"]
mod wire;

/// When the launch being traced started, in milliseconds since 1970.
static TRACED_FROM: std::sync::OnceLock<u128> = std::sync::OnceLock::new();

/// The signals of every widget that a traced launch hooks. GTK emits a
/// widget's `size-allocate` and `draw` only when something listens to that
/// widget, so those two are listened to on each widget the hooks see.
const TRACED: [&std::ffi::CStr; 4] = [c"parent-set", c"realize", c"map", c"unmap"];

thread_local! {
    /// The widgets whose `size-allocate` and `draw` a traced launch listens
    /// to, by their addresses.
    static FOLLOWED: std::cell::RefCell<std::collections::HashSet<usize>> =
        std::cell::RefCell::new(std::collections::HashSet::new());
}

/// Prints a line of a traced launch, with how long after the start it is.
fn trace(what: &str) {
    let Some(from) = TRACED_FROM.get() else {
        return;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis());
    eprintln!("[app] {} ms: {what}", now.saturating_sub(*from));
}

/// What a traced launch prints of a widget: its kind and which one it is,
/// its place and size, and the title of the window it is in. Nothing for a
/// widget that is no window of the app, page area, webview or bar.
fn traced_widget(widget: &gtk::Widget) -> Option<String> {
    let kind = widget.type_().name();
    let which = match kind {
        "WebKitWebView" => widget
            .downcast_ref::<webkit2gtk::WebView>()
            .and_then(|webview| webview.uri())
            .map(|uri| uri.to_string())
            .unwrap_or_default(),
        "GtkApplicationWindow" | "GtkOverlay" | "GtkDrawingArea" => String::new(),
        _ => return None,
    };
    let inside = widget
        .toplevel()
        .and_then(|toplevel| toplevel.downcast::<gtk::Window>().ok())
        .map(|window| {
            let shown = if window.is_mapped() {
                "shown"
            } else {
                "hidden"
            };
            format!("{:?}, {shown}", title(&window))
        })
        .unwrap_or_default();
    let place = widget.allocation();
    Some(format!(
        "{kind} {:p} {which} {}x{} at {},{} in {inside}",
        widget.as_ptr(),
        place.width(),
        place.height(),
        place.x(),
        place.y(),
    ))
}

/// Has a traced launch print each place and size a widget is given and
/// each time it is painted, from now on.
fn follow(widget: &gtk::Widget) {
    let known = FOLLOWED.with(|followed| !followed.borrow_mut().insert(widget.as_ptr() as usize));
    if known {
        return;
    }
    widget.connect_size_allocate(|widget, _| {
        if let Some(widget) = traced_widget(widget) {
            trace(&format!("size-allocate {widget}"));
        }
    });
    widget.connect_draw(|widget, _| {
        if let Some(widget) = traced_widget(widget) {
            trace(&format!("draw {widget}"));
        }
        gtk::glib::Propagation::Proceed
    });
}

/// Follows a widget and everything in it.
fn follow_all(widget: &gtk::Widget) {
    if let Some(described) = traced_widget(widget) {
        trace(&format!("there is {described}"));
        follow(widget);
    }
    if let Some(container) = widget.downcast_ref::<gtk::Container>() {
        container.forall(follow_all);
    }
}

/// Prints one hooked signal of a traced launch: its name, a webview's load
/// step, and the widget it is of, which is followed from then on.
unsafe extern "C" fn traced(
    hint: *mut gobject_ffi::GSignalInvocationHint,
    count: std::ffi::c_uint,
    values: *const gobject_ffi::GValue,
    _data: gtk::glib::ffi::gpointer,
) -> gtk::glib::ffi::gboolean {
    if count == 0 {
        return gtk::glib::ffi::GTRUE;
    }
    // Safe: GObject hands a hook the emission's hint and its values, of
    // which the first is the widget the signal is of.
    let (widget, signal) = unsafe {
        let object = gobject_ffi::g_value_get_object(values);
        let widget: gtk::Widget = from_glib_none(object.cast::<gtk::ffi::GtkWidget>());
        let name = gobject_ffi::g_signal_name((*hint).signal_id);
        let signal = std::ffi::CStr::from_ptr(name)
            .to_string_lossy()
            .into_owned();
        (widget, signal)
    };
    let Some(described) = traced_widget(&widget) else {
        return gtk::glib::ffi::GTRUE;
    };
    let step = if signal == "load-changed" && count > 1 {
        // Safe: the second value of `load-changed` is the load event.
        format!(" {}", unsafe {
            gobject_ffi::g_value_get_enum(values.add(1))
        })
    } else {
        String::new()
    };
    trace(&format!("{signal}{step} {described}"));
    follow(&widget);
    gtk::glib::ffi::GTRUE
}

/// With `TRACE_LAUNCH_FROM` set, prints how long after the start each
/// window of the app, the page area, each webview and each bar is put in
/// another widget, is given its place and size, is put on the screen, is
/// taken off it and is painted, each step of a webview's page load (0
/// started, 2 committed, 3 finished), and each title the main window takes.
fn trace_launch(app: &AppHandle) {
    let Some(from) = std::env::var("TRACE_LAUNCH_FROM")
        .ok()
        .and_then(|from| from.parse().ok())
    else {
        return;
    };
    let _ = TRACED_FROM.set(from);
    let widget = gtk::Widget::static_type().into_glib();
    let webview = webkit2gtk::WebView::static_type().into_glib();
    let hook = |signal: &std::ffi::CStr, of| {
        // Safe: the signal is one of the type's, and the hook takes no data.
        unsafe {
            let id = gobject_ffi::g_signal_lookup(signal.as_ptr(), of);
            gobject_ffi::g_signal_add_emission_hook(
                id,
                0,
                Some(traced),
                std::ptr::null_mut(),
                None,
            );
        }
    };
    for signal in TRACED {
        hook(signal, widget);
    }
    hook(c"load-changed", webview);
    let main = app
        .get_webview_window("main")
        .and_then(|main| main.gtk_window().ok());
    trace("the app has set itself up");
    if let Some(main) = main {
        main.connect_title_notify(|main| trace(&format!("title {:?}", title(main.upcast_ref()))));
        trace(&format!(
            "the main window is realized: {}",
            main.is_realized()
        ));
        follow_all(main.upcast_ref());
    }
}

/// Listens for the runner when the test app is on the desktop the user
/// sits at, and traces the launch when asked to.
pub fn start(app: AppHandle) {
    trace_launch(&app);
    if std::env::var_os("TESTING_ON_DESKTOP").is_none() {
        return;
    }
    let path = wire::app_socket_path(std::process::id());
    let _ = std::fs::remove_file(&path);
    let Ok(listener) = UnixListener::bind(&path) else {
        return;
    };
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || answer_runner(&app, stream));
        }
    });
}

/// Answers the commands of one runner until it hangs up.
fn answer_runner(app: &AppHandle, stream: UnixStream) {
    let Ok(answers) = stream.try_clone() else {
        return;
    };
    let _ = wire::serve(BufReader::new(stream), answers, |words| run(app, words));
}

/// Runs one command on the main thread, where GTK is asked.
fn run(app: &AppHandle, words: &[String]) -> Result<Value, String> {
    let words = words.to_vec();
    let handle = app.clone();
    let (sender, receiver) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let answer = match words.first().map(String::as_str) {
            Some("state") => state(&handle),
            Some("windows") => Ok(windows(&handle)),
            Some("dialogs") => Ok(dialogs()),
            Some("document") => document(&handle, words.get(1)),
            Some("picture") => picture(words.get(1)),
            Some(other) => Err(format!("the app answers no {other}")),
            None => Err("a command is needed".to_string()),
        };
        let _ = sender.send(answer);
    })
    .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .map_err(|_| "the main thread did not answer".to_string())?
}

/// Every window GTK has for the app, menus and tooltips included.
fn gtk_windows() -> Vec<gtk::Window> {
    gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .collect()
}

/// The app's windows that are no menu or tooltip.
fn toplevels() -> Vec<gtk::Window> {
    gtk_windows()
        .into_iter()
        .filter(|window| window.window_type() == gtk::WindowType::Toplevel)
        .collect()
}

/// The window of the app that takes the keys: the one the desktop has made
/// the active one, or, while one of the app's menus or lists is popped up,
/// which takes the keyboard from its window, that popup. A tooltip is a
/// popup that takes no keys.
fn front() -> Option<gtk::Window> {
    use gtk::gdk::WindowTypeHint as Hint;
    let windows = gtk_windows();
    windows
        .iter()
        .find(|window| window.is_active())
        .or_else(|| {
            windows.iter().find(|window| {
                window.is_mapped()
                    && window.window_type() == gtk::WindowType::Popup
                    && !matches!(
                        window.type_hint(),
                        Hint::Tooltip | Hint::Notification | Hint::Dnd
                    )
            })
        })
        .cloned()
}

/// A window's title, or nothing without one.
fn title(window: &gtk::Window) -> String {
    window
        .title()
        .map(|title| title.to_string())
        .unwrap_or_default()
}

/// The label of the Tauri window a GTK window is.
fn label(app: &AppHandle, window: &gtk::Window) -> Option<String> {
    app.webview_windows()
        .into_iter()
        .find(|(_, candidate)| {
            candidate
                .gtk_window()
                .is_ok_and(|gtk| gtk.upcast_ref::<gtk::Window>() == window)
        })
        .map(|(label, _)| label)
}

/// The window of the app the pointer is over, and where the pointer is in
/// it, in GTK's units. The desktop tells the app only while the pointer is
/// over one of its windows.
fn pointer(main: &gtk::Window) -> Option<(gtk::Window, i32, i32)> {
    let device = main.display().default_seat()?.pointer()?;
    let (under, _, _) = device.window_at_position();
    let surface = under?.effective_toplevel();
    let owner = gtk_windows()
        .into_iter()
        .find(|window| window.window().as_ref() == Some(&surface))?;
    let (_, x, y, _) = surface.device_position(&device);
    Some((owner, x, y))
}

/// Where GDK says a window is on the screen, and how large: its own place
/// and size, and those of its frame, in physical pixels, or null for a
/// window that has never been on the screen. On Wayland the desktop does
/// not tell an app where its windows are.
fn root(window: &gtk::Window) -> Value {
    let Some(surface) = window.window() else {
        return Value::Null;
    };
    let scale = f64::from(window.scale_factor());
    let physical = |value: i32| f64::from(value) * scale;
    let (_, x, y) = surface.origin();
    let frame = surface.frame_extents();
    json!({
        "x": physical(x),
        "y": physical(y),
        "width": physical(surface.width()),
        "height": physical(surface.height()),
        "frame": {
            "x": physical(frame.x()),
            "y": physical(frame.y()),
            "width": physical(frame.width()),
            "height": physical(frame.height()),
        },
    })
}

/// The first menu bar on the screen inside a widget.
fn menu_bar(widget: &gtk::Widget) -> Option<gtk::MenuBar> {
    if let Some(bar) = widget.downcast_ref::<gtk::MenuBar>() {
        return bar.is_mapped().then(|| bar.clone());
    }
    widget
        .downcast_ref::<gtk::Container>()?
        .children()
        .iter()
        .find_map(menu_bar)
}

/// The main window, and where its parts are in it, in GTK's units: the
/// client area's left and top edges, width and height, the top row's
/// height, how far below the client area's top the tab bar starts, and the
/// menu bar's left and top edges, width and height when it is on the
/// screen.
struct Layout {
    main: gtk::Window,
    left: i32,
    above: i32,
    width: i32,
    height: i32,
    top_height: i32,
    tabs_top: i32,
    menu: Option<(i32, i32, i32, i32)>,
}

impl Layout {
    fn read() -> Result<Layout, String> {
        let (top, tabs) = crate::app_bars::bar_areas()
            .ok_or_else(|| "the app's bars are not in its window yet".to_string())?;
        let main = top
            .toplevel()
            .and_then(|widget| widget.downcast::<gtk::Window>().ok())
            .ok_or_else(|| "the app's bars are in no window".to_string())?;
        let not_laid_out = || "the app's bars are not laid out yet".to_string();
        let (left, above) = top
            .translate_coordinates(&main, 0, 0)
            .ok_or_else(not_laid_out)?;
        let (_, tabs_above) = tabs
            .translate_coordinates(&main, 0, 0)
            .ok_or_else(not_laid_out)?;
        let menu = menu_bar(main.upcast_ref()).and_then(|bar| {
            let (x, y) = bar.translate_coordinates(&main, 0, 0)?;
            Some((x, y, bar.allocated_width(), bar.allocated_height()))
        });
        Ok(Layout {
            left,
            above,
            width: top.allocated_width(),
            height: tabs_above + tabs.allocated_height() - above,
            top_height: top.allocated_height(),
            tabs_top: tabs_above - above,
            menu,
            main,
        })
    }
}

/// Writes a picture of the main window, drawn by the app as it draws it for
/// the screen, to a PNG file, and answers with the picture's size and the
/// rectangle each part of the window has in it, in the picture's pixels:
/// the title bar, the menu bar when there is one, the top row, the document
/// area between the bars, and the tab bar.
fn picture(path: Option<&String>) -> Result<Value, String> {
    let path = path.ok_or_else(|| "a path to write the picture to is needed".to_string())?;
    // A window whose layout is still to be done draws nothing: the layout
    // is done first, as GTK does it before the window's next frame.
    Layout::read()?.main.check_resize();
    let layout = Layout::read()?;
    let surface = layout
        .main
        .window()
        .ok_or_else(|| "the main window is not on the screen".to_string())?;
    let scale = layout.main.scale_factor();
    let (width, height) = (surface.width() * scale, surface.height() * scale);
    let failed = |error: &dyn std::fmt::Display| format!("the main window does not draw: {error}");
    let mut drawn = gtk::cairo::ImageSurface::create(gtk::cairo::Format::ARgb32, width, height)
        .map_err(|error| failed(&error))?;
    drawn.set_device_scale(f64::from(scale), f64::from(scale));
    {
        let context = gtk::cairo::Context::new(&drawn).map_err(|error| failed(&error))?;
        layout.main.draw(&context);
    }
    drawn.flush();
    let stride = drawn.stride() as usize;
    let (columns, rows) = (width as usize, height as usize);
    let mut pixels = Vec::with_capacity(columns * rows * 4);
    {
        let data = drawn.data().map_err(|error| failed(&error))?;
        for row in 0..rows {
            for column in 0..columns {
                let at = row * stride + column * 4;
                pixels.extend([data[at + 2], data[at + 1], data[at], data[at + 3]]);
            }
        }
    }
    let physical = |value: i32| value * scale;
    let middle = physical(layout.left + layout.width / 2) as usize;
    let frame_top = (0..rows)
        .find(|row| pixels[(row * columns + middle) * 4 + 3] == 255)
        .unwrap_or(0) as i32;
    let rect = |x: i32, y: i32, width: i32, height: i32| json!({ "x": x, "y": y, "width": width, "height": height });
    let below_title = layout.menu.map_or(layout.above, |(_, y, _, _)| y);
    let parts = json!({
        "title": rect(
            physical(layout.left),
            frame_top,
            physical(layout.width),
            physical(below_title) - frame_top,
        ),
        "menu": layout.menu.map(|(x, y, width, height)| {
            rect(physical(x), physical(y), physical(width), physical(height))
        }),
        "top": rect(
            physical(layout.left),
            physical(layout.above),
            physical(layout.width),
            physical(layout.top_height),
        ),
        "document": rect(
            physical(layout.left),
            physical(layout.above + layout.top_height),
            physical(layout.width),
            physical(layout.tabs_top - layout.top_height),
        ),
        "tabs": rect(
            physical(layout.left),
            physical(layout.above + layout.tabs_top),
            physical(layout.width),
            physical(layout.height - layout.tabs_top),
        ),
    });
    image::RgbaImage::from_raw(width as u32, height as u32, pixels)
        .ok_or_else(|| "the main window's picture has no pixels".to_string())?
        .save(path)
        .map_err(|error| format!("writing {path}: {error}"))?;
    Ok(json!({ "path": path, "width": width, "height": height, "parts": parts }))
}

fn state(app: &AppHandle) -> Result<Value, String> {
    let Layout {
        main,
        left,
        above,
        width,
        height,
        top_height,
        tabs_top,
        menu,
    } = Layout::read()?;
    let scale = f64::from(main.scale_factor());
    let physical = |value: i32| f64::from(value) * scale;
    let quiet = menu.map(|(x, y, menu_width, menu_height)| {
        json!({
            "x": physical(x + menu_width - 8 - left),
            "y": physical(y + menu_height / 2 - above),
        })
    });
    let pointer = pointer(&main).map(|(owner, x, y)| {
        let is_main = owner == main;
        let (x, y) = (x - left, y - above);
        let over = if !is_main {
            "window"
        } else if !(0..width).contains(&x) || !(0..height).contains(&y) {
            "frame"
        } else if y < top_height {
            "top"
        } else if y >= tabs_top {
            "tabs"
        } else {
            "page"
        };
        json!({
            "window": label(app, &owner).unwrap_or_else(|| title(&owner)),
            "main": is_main,
            "over": over,
            "x": physical(x),
            "y": physical(y),
        })
    });
    let surface = main.window();
    let display = main.display();
    let (desktop_width, desktop_height) = (0..display.n_monitors())
        .filter_map(|index| display.monitor(index))
        .map(|monitor| monitor.geometry())
        .fold((0, 0), |(width, height), area| {
            (
                width.max(area.x() + area.width()),
                height.max(area.y() + area.height()),
            )
        });
    let front = front()
        .map(|window| json!({ "window": window.as_ptr() as usize, "dialog": is_dialog(&window) }));
    let dialogs = toplevels()
        .iter()
        .filter(|window| window.is_mapped() && is_dialog(window))
        .count();
    Ok(json!({
        "desktop": { "width": desktop_width, "height": desktop_height },
        "backend": main.display().type_().name(),
        "title": title(&main),
        "scale": scale,
        "mapped": main.is_mapped(),
        "active": front.is_some(),
        "mainActive": main.is_active(),
        "front": front,
        "dialogs": dialogs,
        "client": {
            "x": physical(left),
            "y": physical(above),
            "width": physical(width),
            "height": physical(height),
        },
        "surface": {
            "width": surface.as_ref().map_or(0.0, |surface| physical(surface.width())),
            "height": surface.as_ref().map_or(0.0, |surface| physical(surface.height())),
        },
        "root": root(&main),
        "quiet": quiet,
        "pointer": pointer,
    }))
}

/// Where the webview of the document window with a label is in the main
/// window, from the client area's top left corner, and how large, in
/// physical pixels, the scale those are at, and whether it is the document
/// shown. A document's own window is never on the screen: its webview is
/// what the main window shows of it.
fn document(app: &AppHandle, label: Option<&String>) -> Result<Value, String> {
    let label = label.ok_or_else(|| "the label of a document window is needed".to_string())?;
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| format!("the app has no window {label}"))?;
    let (webview, shown) = crate::app_bars::document_place(&window)
        .ok_or_else(|| format!("the window {label} has no webview in the main window"))?;
    let layout = Layout::read()?;
    let (x, y) = webview
        .translate_coordinates(&layout.main, 0, 0)
        .ok_or_else(|| format!("the webview of {label} is not laid out yet"))?;
    let scale = f64::from(layout.main.scale_factor());
    let physical = |value: i32| f64::from(value) * scale;
    Ok(json!({
        "shown": shown,
        "scale": scale,
        "x": physical(x - layout.left),
        "y": physical(y - layout.above),
        "width": physical(webview.allocated_width()),
        "height": physical(webview.allocated_height()),
    }))
}

/// Whether the app's windows are Wayland's, where GTK has no way to keep a
/// window that is on the screen out of the desktop's list of windows.
fn on_wayland() -> bool {
    gtk::gdk::Display::default()
        .is_some_and(|display| display.type_().name() == "GdkWaylandDisplay")
}

fn windows(app: &AppHandle) -> Value {
    let wayland = on_wayland();
    toplevels()
        .iter()
        .map(|window| {
            let mapped = window.is_mapped();
            json!({
                "title": title(window),
                "label": label(app, window),
                "mapped": mapped,
                "inTaskbar": mapped && (wayland || !window.skips_taskbar_hint()),
                "framed": mapped && window.is_decorated(),
                "root": root(window),
            })
        })
        .collect()
}

/// Whether a window is a dialog of the app.
fn is_dialog(window: &gtk::Window) -> bool {
    window.is::<gtk::Dialog>() || window.type_hint() == gtk::gdk::WindowTypeHint::Dialog
}

fn dialogs() -> Value {
    toplevels()
        .iter()
        .filter(|window| window.is_mapped() && is_dialog(window))
        .map(|window| {
            json!({
                "title": title(window),
                "width": window.allocated_width(),
                "height": window.allocated_height(),
            })
        })
        .collect()
}
