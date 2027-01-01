//! The hidden window that draws mermaid diagrams for the document's page,
//! in a webview of its own, so that drawing them never holds up the
//! document's page: the page asks for a diagram's source with
//! `mermaid_draw`, the window's page is asked to draw it, and the answer it
//! posts back with `mermaid_drawn` is the document page's answer.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::mpsc::Sender;

use serde_json::{Value, json};
use tauri::webview::{NewWindowResponse, PermissionResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// The window's label.
pub const LABEL: &str = "mermaid-renderer";

/// Whether the window's page can be asked to draw yet, whether the window is
/// being opened, the calls that ask the page, held until it can draw, and
/// where each drawing's answer goes, by id.
#[derive(Default)]
pub struct MermaidRenderer {
    ready: bool,
    opening: bool,
    queued: Vec<String>,
    waiting: HashMap<u64, Sender<Value>>,
    next_id: u64,
}

pub type MermaidRendererState = Mutex<MermaidRenderer>;

/// The call that asks the window's page to draw a diagram's source under
/// an id.
fn draw_call(id: u64, source: &str) -> String {
    format!(
        "window.drawDiagram({id}, {})",
        crate::web_contents::js_string(source)
    )
}

/// `mermaid_draw`: has the window draw a diagram's source, and answers with
/// what it drew: `{ svg }`, with null for source mermaid cannot parse, or
/// `{ error }`. The first call opens the window, and the calls made while
/// it is being opened wait for that one window. The answer is waited for
/// off the main thread, and a drawing whose window closed is never
/// answered: the window closes only with the app, when the page that asked
/// is closed too.
#[tauri::command]
pub async fn mermaid_draw(source: String, app: AppHandle) -> Value {
    let (sender, receiver) = std::sync::mpsc::channel();
    let (window, now, open) = {
        let state = app.state::<MermaidRendererState>();
        let mut renderer = state.lock().expect("mermaid renderer lock");
        let window = app.get_webview_window(LABEL);
        if window.is_none() {
            renderer.ready = false;
        }
        let open = window.is_none() && !renderer.opening;
        if open {
            renderer.opening = true;
        }
        renderer.next_id += 1;
        let id = renderer.next_id;
        renderer.waiting.insert(id, sender);
        let call = draw_call(id, &source);
        let now = if renderer.ready {
            Some(call)
        } else {
            renderer.queued.push(call);
            None
        };
        (window, now, open)
    };
    if let (Some(window), Some(call)) = (window, now) {
        let _ = window.eval(call);
    }
    if open {
        if let Err(error) = create(&app) {
            app.state::<MermaidRendererState>()
                .lock()
                .expect("mermaid renderer lock")
                .opening = false;
            return json!({ "error": error.to_string() });
        }
    }
    match tauri::async_runtime::spawn_blocking(move || receiver.recv()).await {
        Ok(Ok(drawn)) => drawn,
        Ok(Err(_)) => std::future::pending().await,
        Err(error) => json!({ "error": error.to_string() }),
    }
}

/// `mermaid_renderer_ready`: the window's page can draw, so the calls held
/// for it are made now, in order.
#[tauri::command]
pub fn mermaid_renderer_ready(app: AppHandle) {
    let calls = {
        let state = app.state::<MermaidRendererState>();
        let mut renderer = state.lock().expect("mermaid renderer lock");
        renderer.ready = true;
        renderer.opening = false;
        std::mem::take(&mut renderer.queued)
    };
    if let Some(window) = app.get_webview_window(LABEL) {
        for call in calls {
            let _ = window.eval(call);
        }
    }
}

/// `mermaid_drawn`: the window's page's answer for the drawing with an id.
#[tauri::command]
pub fn mermaid_drawn(id: u64, result: Value, app: AppHandle) {
    let sender = app
        .state::<MermaidRendererState>()
        .lock()
        .expect("mermaid renderer lock")
        .waiting
        .remove(&id);
    if let Some(sender) = sender {
        let _ = sender.send(result);
    }
}

/// Creates the window, hidden, never focused and left out of the taskbar.
fn create(app: &AppHandle) -> tauri::Result<()> {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut builder = WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App("web/mermaid-renderer.html".into()),
    )
    .title("Mermaid")
    .visible(false)
    .focused(false)
    .skip_taskbar(true)
    .on_navigation(crate::webview_settings::is_app_url)
    .on_new_window(|_url, _features| NewWindowResponse::Deny)
    .on_permission_request(|_webview, _kind| PermissionResponse::Deny);
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(&crate::browser_arguments());
    }
    let window = builder.build()?;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    crate::webview_settings::handle_page_requests(&window)?;
    #[cfg(windows)]
    crate::webview_settings::apply_webview_settings(&window)?;
    let _ = &window;
    Ok(())
}

/// Closes the window when it is open.
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

/// Stops waiting for every drawing still waited for when the window is
/// gone, and holds the next calls until a new window's page can draw.
pub fn track_event(app: &AppHandle, event: &WindowEvent) {
    if let WindowEvent::Destroyed = event {
        let state = app.state::<MermaidRendererState>();
        let mut renderer = state.lock().expect("mermaid renderer lock");
        renderer.ready = false;
        renderer.opening = false;
        renderer.queued.clear();
        renderer.waiting.clear();
    }
}
