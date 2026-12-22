//! The Edit Style window: the CSS editor in a webview of its own, so that
//! typing in it does not wait for the document's page, which applies the
//! CSS. The backend opens and closes the window for the Edit Style button,
//! keeps it on the active document, and numbers each piece of CSS a
//! document's page gives it, so that every edit goes, as a `style:changed`
//! menu action, to the document its CSS came from. A page is asked to give
//! its document's CSS with `style:show`, and told the window has left its
//! document, or closed, with `style:closed`.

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
/// and the number the backend gave it, which the window's edits carry; where
/// that CSS and the CSS shown before it came from; and the tab id of the
/// document whose page was last asked to show its CSS. Also whether the
/// window's page has asked for it yet, and whether the window has the focus.
#[derive(Default)]
pub struct StyleEditor {
    css: String,
    sources: Sources,
    tab: Option<String>,
    loaded: bool,
    focused: bool,
}

impl StyleEditor {
    /// The number of the CSS the window shows.
    fn number(&self) -> u64 {
        self.sources
            .current
            .as_ref()
            .map_or(0, |source| source.number)
    }
}

/// The managed state of the window.
pub type StyleEditorState = Mutex<StyleEditor>;

/// Where a piece of CSS the window was given came from: the tab id of the
/// document, and the id the document's page gave the CSS.
#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub number: u64,
    pub tab_id: String,
    pub page_id: u64,
}

/// The pieces of CSS the window was given, numbered by the backend: where
/// the current one and the one before it came from.
#[derive(Default)]
pub struct Sources {
    next: u64,
    current: Option<Source>,
    before: Option<Source>,
}

impl Sources {
    /// Numbers a piece of CSS from a document's page, remembers where it
    /// came from, and returns its number.
    pub fn take(&mut self, tab_id: &str, page_id: u64) -> u64 {
        self.next += 1;
        let source = Source {
            number: self.next,
            tab_id: tab_id.to_string(),
            page_id,
        };
        self.before = self.current.replace(source);
        self.next
    }

    /// Where the piece of CSS with a number came from, when it is the
    /// current one or the one before it.
    pub fn source_of(&self, number: u64) -> Option<&Source> {
        [&self.current, &self.before]
            .into_iter()
            .flatten()
            .find(|source| source.number == number)
    }
}

/// Opens the window, showing the CSS of the document with a tab id, under
/// the id its page gave it, or shows that CSS in it and gives it the focus
/// when it is open. It runs off the main thread, as a window created in a
/// command on the main thread never finishes on Windows.
#[tauri::command(async)]
pub fn style_editor_open(
    css: String,
    id: u64,
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<(), String> {
    let Some(tab_id) = crate::documents::tab_of_window(&app, window.label()) else {
        return Ok(());
    };
    show_css(&app, css, &tab_id, id);
    if let Some(window) = app.get_webview_window(LABEL) {
        return window.set_focus().map_err(|error| error.to_string());
    }
    create(&app).map_err(|error| error.to_string())
}

/// Shows other CSS of the calling window's document in the window, under
/// the id its page gave it.
#[tauri::command]
pub fn style_editor_load(css: String, id: u64, window: tauri::WebviewWindow, app: AppHandle) {
    if let Some(tab_id) = crate::documents::tab_of_window(&app, window.label()) {
        show_css(&app, css, &tab_id, id);
    }
}

/// Closes the window.
#[tauri::command]
pub fn style_editor_close(app: AppHandle) {
    close(&app);
}

/// The Edit Style button: closes the window when it is open, and otherwise
/// has the active document's page open it on that document's CSS.
pub fn toggle(app: &AppHandle) {
    if app.get_webview_window(LABEL).is_some() {
        close(app);
    } else if let Some(tab_id) = crate::documents::active_tab(app) {
        ask_to_show(app, &tab_id);
    }
}

/// Keeps the open window on the active document: closes it when that
/// document is not in writing view, and otherwise, when the window is on
/// another document, tells that document's page the window has left it
/// and has the active document's page show its CSS in it.
pub fn follow_active(app: &AppHandle) {
    if app.get_webview_window(LABEL).is_none() {
        return;
    }
    let Some(tab_id) = crate::documents::active_tab(app) else {
        return;
    };
    if crate::documents::active_view(app).is_some_and(|view| view != "writing") {
        close(app);
        return;
    }
    let previous = {
        let state = app.state::<StyleEditorState>();
        let editor = state.lock().expect("style editor lock");
        editor.tab.clone()
    };
    if previous.as_deref() == Some(tab_id.as_str()) {
        return;
    }
    if let Some(previous) = previous {
        send_to_document(app, &previous, "style:closed", vec![]);
    }
    ask_to_show(app, &tab_id);
}

/// Has the page of the document with a tab id show its CSS in the window.
fn ask_to_show(app: &AppHandle, tab_id: &str) {
    app.state::<StyleEditorState>()
        .lock()
        .expect("style editor lock")
        .tab = Some(tab_id.to_string());
    send_to_document(app, tab_id, "style:show", vec![]);
}

/// The window's page is ready: answers with the CSS to show and its id, and
/// whether Shift+Z redoes, rather than Y.
#[tauri::command]
pub fn style_editor_ready(app: AppHandle, state: State<'_, StyleEditorState>) -> Value {
    let redo_with_shift_z = crate::ipc_handler::redo_with_shift_z(&app);
    let mut editor = state.lock().expect("style editor lock");
    editor.loaded = true;
    json!({ "css": editor.css, "id": editor.number(), "redoWithShiftZ": redo_with_shift_z })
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

/// An edit in the window, of the CSS with a number: keeps the CSS for the
/// window's page to ask for when it reloads, and passes it on to the
/// document that CSS came from, with that document's tab id and the id its
/// page gave the CSS.
#[tauri::command]
pub fn style_editor_changed(css: String, id: u64, app: AppHandle) {
    let source = {
        let state = app.state::<StyleEditorState>();
        let mut editor = state.lock().expect("style editor lock");
        if editor.number() == id {
            editor.css = css.clone();
        }
        editor.sources.source_of(id).cloned()
    };
    if let Some(source) = source {
        send_to_document(
            &app,
            &source.tab_id,
            "style:changed",
            vec![json!({ "css": css, "id": source.page_id })],
        );
    }
}

/// Sends a menu action to the page of the document with a tab id.
fn send_to_document(app: &AppHandle, tab_id: &str, action: &str, args: Vec<Value>) {
    if let Some(window) = crate::documents::window_of(app, tab_id) {
        let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
        crate::ipc_handler::emit_menu_action(&window, web_contents.inner(), action, args);
    }
}

/// Numbers CSS from the document with a tab id, which its page gave an id,
/// keeps it for the window's page to ask for, and hands it to the page when
/// it has asked already.
fn show_css(app: &AppHandle, css: String, tab_id: &str, page_id: u64) {
    let script = {
        let state = app.state::<StyleEditorState>();
        let mut editor = state.lock().expect("style editor lock");
        let number = editor.sources.take(tab_id, page_id);
        let script = editor.loaded.then(|| {
            let css = crate::web_contents::js_string(&css);
            format!("window.cssEditor.load({css}, {number})")
        });
        editor.css = css;
        script
    };
    if let (Some(script), Some(window)) = (script, app.get_webview_window(LABEL)) {
        let _ = window.eval(script);
    }
}

/// Creates the window over the main window's top right corner, half as high
/// as it, shown once its page has loaded.
fn create(app: &AppHandle) -> tauri::Result<()> {
    let Some(main) = crate::application_window(app) else {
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
    crate::webview_settings::route_menu_shortcuts(&window, &window)?;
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
            let tab = {
                let state = app.state::<StyleEditorState>();
                let mut editor = state.lock().expect("style editor lock");
                editor.loaded = false;
                editor.focused = false;
                editor.tab.take()
            };
            if let Some(tab) = tab {
                send_to_document(app, &tab, "style:closed", vec![]);
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    /// The tab id and page id the piece of CSS with a number came from.
    fn from(sources: &Sources, number: u64) -> Option<(String, u64)> {
        sources
            .source_of(number)
            .map(|source| (source.tab_id.clone(), source.page_id))
    }

    #[test]
    fn an_edit_goes_to_the_document_whose_css_the_window_shows() {
        let mut sources = Sources::default();
        let number = sources.take("tab-1", 7);
        assert_eq!(from(&sources, number), Some(("tab-1".to_string(), 7)));
    }

    #[test]
    fn an_edit_for_the_css_shown_before_goes_to_the_document_it_came_from() {
        let mut sources = Sources::default();
        let oldest = sources.take("tab-1", 1);
        let before = sources.take("tab-1", 2);
        let current = sources.take("tab-2", 1);
        assert_eq!(from(&sources, before), Some(("tab-1".to_string(), 2)));
        assert_eq!(from(&sources, current), Some(("tab-2".to_string(), 1)));
        assert_eq!(from(&sources, oldest), None);
    }

    #[test]
    fn two_documents_with_the_same_page_id_are_told_apart() {
        let mut sources = Sources::default();
        let first = sources.take("tab-1", 4);
        let second = sources.take("tab-2", 4);
        assert_ne!(first, second);
        assert_eq!(from(&sources, first), Some(("tab-1".to_string(), 4)));
        assert_eq!(from(&sources, second), Some(("tab-2".to_string(), 4)));
    }
}
