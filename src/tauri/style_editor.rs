//! The Edit Style window: the CSS editor in a webview of its own, so that
//! typing in it does not wait for the document's page, which applies the
//! CSS. Every edit goes to the document's page as a `style:changed` menu
//! action, and the window closing as `style:closed`.

use std::sync::Mutex;

use serde_json::{Value, json};
use tauri::webview::{NewWindowResponse, PageLoadEvent, PermissionResponse};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// The window's label.
pub const LABEL: &str = "style-editor";

/// The window's width, and how far it starts from the main window's right
/// and top edges, in logical pixels.
const WIDTH: f64 = 400.0;
const RIGHT: f64 = 40.0;
const TOP: f64 = 100.0;

/// The CSS the window shows: its text, as the document's page last gave it,
/// and the id the page gave with it, which the window's edits carry. Also
/// whether the window's page has asked for it yet, and whether the window
/// has the focus.
#[derive(Default)]
pub struct StyleEditor {
    css: String,
    id: u64,
    loaded: bool,
    focused: bool,
}

/// The managed state of the window.
pub type StyleEditorState = Mutex<StyleEditor>;

/// Opens the window, showing CSS, or shows that CSS in it and gives it the
/// focus when it is open. It runs off the main thread, as a window created
/// in a command on the main thread never finishes on Windows.
#[tauri::command(async)]
pub fn style_editor_open(css: String, id: u64, app: AppHandle) -> Result<(), String> {
    show_css(&app, css, id);
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.set_focus().map_err(|error| error.to_string());
    }
    create(&app).map_err(|error| error.to_string())
}

/// Shows other CSS in the window.
#[tauri::command]
pub fn style_editor_load(css: String, id: u64, app: AppHandle) {
    show_css(&app, css, id);
}

/// Closes the window.
#[tauri::command]
pub fn style_editor_close(app: AppHandle) {
    close(&app);
}

/// The window's page is ready: answers with the CSS to show and its id, and
/// whether Shift+Z redoes, rather than Y.
#[tauri::command]
pub fn style_editor_ready(app: AppHandle, state: State<'_, StyleEditorState>) -> Value {
    let redo_with_shift_z = crate::ipc_handler::redo_with_shift_z(&app);
    let mut editor = state.lock().expect("style editor lock");
    editor.loaded = true;
    json!({ "css": editor.css, "id": editor.id, "redoWithShiftZ": redo_with_shift_z })
}

/// Has the window's page, when it is ready, redo with the key that the redo
/// setting chose.
pub fn apply_redo_setting(app: &AppHandle) {
    let loaded = {
        let state = app.state::<StyleEditorState>();
        let editor = state.lock().expect("style editor lock");
        editor.loaded
    };
    if let (true, Some(window)) = (loaded, app.get_webview_window(LABEL)) {
        let with_shift_z = crate::ipc_handler::redo_with_shift_z(app);
        let _ = window.eval(format!(
            "window.cssEditor.setRedoWithShiftZ({with_shift_z})"
        ));
    }
}

/// An edit in the window: keeps the CSS for the window's page to ask for
/// when it reloads, and passes it, and the id it was shown with, on to the
/// document's page.
#[tauri::command]
pub fn style_editor_changed(css: String, id: u64, app: AppHandle) {
    {
        let state = app.state::<StyleEditorState>();
        let mut editor = state.lock().expect("style editor lock");
        if editor.id == id {
            editor.css = css.clone();
        }
    }
    send_to_document(&app, "style:changed", vec![json!(css), json!(id)]);
}

/// Sends a menu action to the document's page.
fn send_to_document(app: &AppHandle, action: &str, args: Vec<Value>) {
    if let Some(window) = app.get_webview_window("main") {
        let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
        crate::ipc_handler::emit_menu_action(&window, web_contents.inner(), action, args);
    }
}

/// Keeps CSS for the window's page to ask for, and hands it to the page
/// when it has asked already.
fn show_css(app: &AppHandle, css: String, id: u64) {
    let script = {
        let state = app.state::<StyleEditorState>();
        let mut editor = state.lock().expect("style editor lock");
        let script = editor.loaded.then(|| {
            let css = crate::web_contents::js_string(&css);
            format!("window.cssEditor.load({css}, {id})")
        });
        editor.css = css;
        editor.id = id;
        script
    };
    if let (Some(script), Some(window)) = (script, app.get_webview_window(LABEL)) {
        let _ = window.eval(script);
    }
}

/// Creates the window over the main window's top right corner, half as high
/// as it, shown once its page has loaded.
fn create(app: &AppHandle) -> tauri::Result<()> {
    let Some(main) = app.get_webview_window("main") else {
        return Ok(());
    };
    let scale = main.scale_factor()?;
    let position = main.outer_position()?;
    let size = main.outer_size()?;
    let right = (f64::from(position.x) + f64::from(size.width)) / scale;
    let top = f64::from(position.y) / scale;
    let hidden = crate::stays_hidden();
    let mut builder =
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("web/style-editor.html".into()))
            .title("Edit Style")
            .inner_size(WIDTH, f64::from(size.height) / scale / 2.0)
            .position(right - WIDTH - RIGHT, top + TOP)
            .visible(false)
            .focused(false)
            .on_navigation(crate::webview_settings::is_app_url)
            .on_new_window(|_url, _features| NewWindowResponse::Deny)
            .on_permission_request(|_webview, _kind| PermissionResponse::Deny)
            .on_page_load(move |window, payload| {
                if payload.event() == PageLoadEvent::Finished && !hidden {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            });
    // AppKit shows a window that is made another's child.
    if !(cfg!(target_os = "macos") && hidden) {
        builder = builder.parent(&main)?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.menu(tauri::menu::Menu::new(app)?);
    }
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(&crate::browser_arguments());
    }
    {
        let state = app.state::<StyleEditorState>();
        let mut editor = state.lock().expect("style editor lock");
        editor.loaded = false;
        editor.focused = true;
    }
    let window = builder.build()?;
    #[cfg(not(target_os = "macos"))]
    window.hide_menu()?;
    #[cfg(target_os = "linux")]
    if crate::testing_locale() {
        crate::webview_settings::use_testing_locale(&window)?;
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    crate::webview_settings::handle_page_requests(&window)?;
    #[cfg(windows)]
    crate::webview_settings::apply_webview_settings(&window)?;
    #[cfg(windows)]
    crate::webview_settings::route_menu_shortcuts(&window)?;
    #[cfg(all(feature = "test-hooks", target_os = "macos"))]
    crate::mac_input::show_unseen(app, LABEL);
    let _ = &window;
    Ok(())
}

/// Closes the window when it is open.
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.close();
    }
}

/// Keeps the state in step with the window, and tells the document's page
/// when the window has closed.
pub fn track_event(app: &AppHandle, event: &WindowEvent) {
    match event {
        WindowEvent::Focused(focused) => {
            #[cfg(feature = "test-hooks")]
            crate::test_hooks::record_style_editor_focus(*focused);
            let state = app.state::<StyleEditorState>();
            state.lock().expect("style editor lock").focused = *focused;
        }
        #[cfg(all(feature = "test-hooks", target_os = "macos"))]
        WindowEvent::CloseRequested { .. } => crate::mac_input::focus_main(app),
        WindowEvent::Destroyed => {
            {
                let state = app.state::<StyleEditorState>();
                let mut editor = state.lock().expect("style editor lock");
                editor.loaded = false;
                editor.focused = false;
            }
            send_to_document(app, "style:closed", Vec::new());
        }
        _ => {}
    }
}

/// Runs an edit command, a method of the CSS editor without arguments, in
/// the window when it has the focus. Returns whether it did.
pub fn run_if_focused(app: &AppHandle, command: &str) -> bool {
    let focused = {
        let state = app.state::<StyleEditorState>();
        let editor = state.lock().expect("style editor lock");
        editor.focused
    };
    if !focused {
        return false;
    }
    let Some(window) = app.get_webview_window(LABEL) else {
        return false;
    };
    let _ = window.eval(format!("window.cssEditor.{command}()"));
    true
}
