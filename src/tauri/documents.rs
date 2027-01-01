//! The open documents: one per tab, in tab order, and which one is active.
//!
//! The backend opens, switches, closes and moves documents itself, as
//! operations that run one at a time, in the order they are asked for, on a
//! thread of their own. The rules an operation follows are functions on the
//! `Documents` value. Each document has a window of its own, with a page of
//! its own: an operation creates and destroys the windows, and tells a
//! document's page what to load and when it is hidden and shown, with the
//! menu actions `document:open`, `document:hiding` and `document:shown`,
//! waiting a limited time for the page to answer, with the `document_answer`
//! command. A document that is added gets its tab in the tab bar at once,
//! before its window is created, and a document that is switched to is the
//! active tab there at once, before its window is shown. After every
//! operation the tab bar, the
//! file list in the View menu and the `openFiles` setting are made from the
//! documents.
//!
//! A document window is created hidden and attached to the main window,
//! between the top row and the tab bar. One document window at a time is
//! the visible one: showing another hides it. Which one is the visible one
//! is recorded here, also under TESTING, where none is put on screen. One
//! spare window with its page loaded is kept for the next New or Open.
//!
//! A restored session gives every file its document and its tab at once. A
//! document of it has no window until its file loads: the files named when
//! the app was started load first, then the file that was used last, then
//! the others, one per operation, and a document that is switched to
//! before its file has loaded loads it then.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

/// An open document: its tab id, the label of its window, its file,
/// whether it has unsaved changes, the view it is shown in, where it is at,
/// as its page last reported, its page's title, the minimum size its
/// page last asked the main window for, and when it was last made the
/// active document, in milliseconds since 1970, or zero when it never was.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub tab_id: String,
    pub window: String,
    pub file_path: Option<String>,
    pub unsaved: bool,
    pub view_mode: Option<String>,
    pub position: Value,
    pub title: Option<String>,
    pub minimum: Option<Value>,
    pub last_used: u64,
}

/// What opening a file does: switch to the document that has it, load it
/// into a document, or open a new document for it.
#[derive(Clone, Debug, PartialEq)]
pub enum Opening {
    SwitchTo(String),
    LoadInto(String),
    NewDocument,
}

/// What closing a document did: the document shown in its place, if the
/// closed one was shown, and the fresh untitled document opened when it was
/// the last one.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Closed {
    pub shown: Option<String>,
    pub fresh: Option<String>,
}

/// The open documents, in tab order, the active one, and the number of the
/// last tab id given out.
#[derive(Debug, Default)]
pub struct Documents {
    documents: Vec<Document>,
    active: Option<String>,
    last_id: u64,
}

/// The managed open documents.
pub type DocumentsState = std::sync::Mutex<Documents>;

impl Documents {
    /// Adds an untitled document after the others, in a view, and makes it
    /// active. Returns its tab id. Its window's label is `document-` and the
    /// number of its tab id.
    pub fn new_document(&mut self, view_mode: Option<String>) -> String {
        let window = self.next_window();
        self.new_document_in(view_mode, window)
    }

    /// The label of the window of the next document that is added without a
    /// window to use: `document-` and the number of its tab id.
    pub fn next_window(&self) -> String {
        format!("{}{}", crate::DOCUMENT_WINDOW_PREFIX, self.last_id + 1)
    }

    /// Adds an untitled document after the others, in a view, that uses a
    /// window with a label, and makes it active. Returns its tab id.
    pub fn new_document_in(&mut self, view_mode: Option<String>, window: String) -> String {
        let tab_id = self.add_behind(view_mode, window);
        self.make_active(&tab_id);
        tab_id
    }

    /// Makes a document the active one, and the one used last: the time it
    /// is given is later than that of every other document.
    fn make_active(&mut self, tab_id: &str) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_millis() as u64);
        let latest = self
            .documents
            .iter()
            .map(|document| document.last_used)
            .max()
            .unwrap_or(0);
        if let Some(document) = self.get_mut(tab_id) {
            document.last_used = now.max(latest + 1);
        }
        self.active = Some(tab_id.to_string());
    }

    /// Adds a document for a file of a saved session after the others, in a
    /// view, with where it was at and when it was last used as the file's
    /// entry has them, and leaves the active document as it is. The document
    /// has the label of a window that is yet to be created. Returns its tab
    /// id, or None when a document has the file already.
    pub fn add_unloaded(
        &mut self,
        view_mode: Option<String>,
        file_path: &str,
        entry: &Value,
    ) -> Option<String> {
        if self
            .documents
            .iter()
            .any(|document| document.file_path.as_deref() == Some(file_path))
        {
            return None;
        }
        let window = self.next_window();
        let tab_id = self.add_behind(view_mode, window);
        let document = self.get_mut(&tab_id)?;
        document.file_path = Some(file_path.to_string());
        document.last_used = entry["lastUsed"].as_u64().unwrap_or(0);
        if entry.is_object() {
            document.position = entry.clone();
        }
        Some(tab_id)
    }

    /// Gives a document the window of another document, which is taken out
    /// of the documents.
    pub fn take_window(&mut self, tab_id: &str, from: &str) {
        let Some(index) = self
            .documents
            .iter()
            .position(|document| document.tab_id == from)
        else {
            return;
        };
        let window = self.documents.remove(index).window;
        if let Some(document) = self.get_mut(tab_id) {
            document.window = window;
        }
        if self.active.as_deref() == Some(from) {
            self.active = None;
        }
    }

    /// The place among the entries of a saved session of the one to show:
    /// the one used last, or, in a session saved without those times, the
    /// one that was active, or else the first.
    pub fn last_used_entry(entries: &[Value]) -> usize {
        entries
            .iter()
            .enumerate()
            .rev()
            .max_by_key(|(_, entry)| {
                (
                    entry["lastUsed"].as_u64().unwrap_or(0),
                    entry["active"] == true,
                )
            })
            .map_or(0, |(index, _)| index)
    }

    /// The files of a restored session in the order they load: the files
    /// named when the app was started, then the session's file that was used
    /// last, then its other files in tab order, each file once.
    pub fn load_order(entries: &[Value], named: &[String]) -> Vec<String> {
        let path = |entry: &Value| entry["filePath"].as_str().map(str::to_string);
        let mut order = named.to_vec();
        let used_last = entries.get(Self::last_used_entry(entries)).and_then(path);
        for file in used_last.into_iter().chain(entries.iter().filter_map(path)) {
            if !order.contains(&file) {
                order.push(file);
            }
        }
        order
    }

    /// Adds an untitled document after the others, in a view, that uses a
    /// window with a label, and leaves the active document as it is. Returns
    /// its tab id.
    pub fn add_behind(&mut self, view_mode: Option<String>, window: String) -> String {
        self.last_id += 1;
        let tab_id = format!("tab-{}", self.last_id);
        self.documents.push(Document {
            tab_id: tab_id.clone(),
            window,
            file_path: None,
            unsaved: false,
            view_mode,
            position: Value::Null,
            title: None,
            minimum: None,
            last_used: 0,
        });
        tab_id
    }

    /// The tab id of the document whose window has a label.
    pub fn tab_of_window(&self, window: &str) -> Option<&str> {
        self.documents
            .iter()
            .find(|document| document.window == window)
            .map(|document| document.tab_id.as_str())
    }

    /// What opening a file does: a document that has the file is switched
    /// to; otherwise an active document with no file, no unsaved changes and,
    /// as its page says, no content, gets the file; otherwise a new document
    /// is opened for it.
    pub fn opening(&self, file_path: &str, active_empty: bool) -> Opening {
        if let Some(document) = self
            .documents
            .iter()
            .find(|document| document.file_path.as_deref() == Some(file_path))
        {
            return Opening::SwitchTo(document.tab_id.clone());
        }
        match self.active() {
            Some(active) if active.file_path.is_none() && !active.unsaved && active_empty => {
                Opening::LoadInto(active.tab_id.clone())
            }
            _ => Opening::NewDocument,
        }
    }

    /// Makes a document active. Returns whether there is one with the id.
    pub fn activate(&mut self, tab_id: &str) -> bool {
        if self.get(tab_id).is_none() {
            return false;
        }
        self.make_active(tab_id);
        true
    }

    /// Closes a document. A closed active document's place goes to the
    /// document that takes its place in the tabs, or the one before it when
    /// it was the last; a closed last document is replaced by a fresh
    /// untitled one in its view.
    pub fn close(&mut self, tab_id: &str) -> Closed {
        let Some(index) = self
            .documents
            .iter()
            .position(|document| document.tab_id == tab_id)
        else {
            return Closed::default();
        };
        let closed = self.documents.remove(index);
        if self.documents.is_empty() {
            let fresh = self.new_document(closed.view_mode);
            return Closed {
                shown: Some(fresh.clone()),
                fresh: Some(fresh),
            };
        }
        if self.active.as_deref() != Some(tab_id) {
            return Closed::default();
        }
        let shown = self.documents[index.min(self.documents.len() - 1)]
            .tab_id
            .clone();
        self.make_active(&shown);
        Closed {
            shown: Some(shown),
            fresh: None,
        }
    }

    /// Puts a document at a place among the documents.
    pub fn move_to(&mut self, tab_id: &str, index: usize) {
        let Some(from) = self
            .documents
            .iter()
            .position(|document| document.tab_id == tab_id)
        else {
            return;
        };
        let document = self.documents.remove(from);
        let index = index.min(self.documents.len());
        self.documents.insert(index, document);
    }

    /// The label of a document's tab: its file's name, or Untitled.
    pub fn tab_label(document: &Document) -> String {
        file_name(document.file_path.as_deref())
    }

    /// The labels of the documents in the View menu, in tab order, with
    /// their tab ids: a file's name, followed, for files that share a name,
    /// by as many of the folders it is in as tell them apart.
    pub fn menu_labels(&self) -> Vec<(String, String)> {
        let names: Vec<String> = self.documents.iter().map(Self::tab_label).collect();
        self.documents
            .iter()
            .zip(&names)
            .map(|(document, name)| {
                let sharing: Vec<&Document> = self
                    .documents
                    .iter()
                    .zip(&names)
                    .filter(|(_, other)| *other == name)
                    .map(|(other, _)| other)
                    .collect();
                let label = if sharing.len() == 1 {
                    name.clone()
                } else {
                    folders_label(document, &sharing, name)
                };
                (document.tab_id.clone(), label)
            })
            .collect()
    }

    /// The entries of the `openFiles` setting: one for each document with a
    /// file, in tab order, with whether it is active, when it was last used
    /// and where it is at.
    pub fn session_entries(&self) -> Vec<Value> {
        self.documents
            .iter()
            .filter_map(|document| {
                let file_path = document.file_path.as_deref()?;
                let mut file = match &document.position {
                    Value::Object(position) => Value::Object(position.clone()),
                    _ => json!({}),
                };
                file["filePath"] = json!(file_path);
                file["active"] = json!(self.active.as_deref() == Some(document.tab_id.as_str()));
                file["lastUsed"] = json!(document.last_used);
                Some(persisted_open_file(&file))
            })
            .collect()
    }

    /// The documents, in tab order.
    pub fn all(&self) -> &[Document] {
        &self.documents
    }

    /// The active document's tab id.
    pub fn active_id(&self) -> Option<&str> {
        self.active.as_deref()
    }

    /// The active document.
    pub fn active(&self) -> Option<&Document> {
        self.get(self.active.as_deref()?)
    }

    /// A document by its tab id.
    pub fn get(&self, tab_id: &str) -> Option<&Document> {
        self.documents
            .iter()
            .find(|document| document.tab_id == tab_id)
    }

    /// A document by its tab id, to change.
    pub fn get_mut(&mut self, tab_id: &str) -> Option<&mut Document> {
        self.documents
            .iter_mut()
            .find(|document| document.tab_id == tab_id)
    }

    /// Closes every document, without giving out tab ids again.
    pub fn clear(&mut self) {
        self.documents.clear();
        self.active = None;
    }
}

/// Something done to the open documents, on the operations thread.
pub enum Operation {
    /// A new, untitled document.
    New,
    /// A file that has been read: its path, its content, and the cursor
    /// path to open it at.
    Open {
        file_path: String,
        content: String,
        cursor_path: Value,
    },
    /// Switch to a document.
    Switch(String),
    /// Close a document, or the active one.
    Close(Option<String>),
    /// Put a document at a place among the documents.
    Move(String, usize),
    /// Open the files of a saved session, and the files named when the app
    /// was started.
    Restore(Vec<Value>, Vec<String>),
    /// Load the restored file that waits at the front of the load queue.
    LoadWaiting,
    /// Start over with one untitled document, with a window of its own.
    StartOver,
    /// Reload the active document's page, and load the document's file into
    /// it as it is on disk.
    Reload,
    /// Give a document a new page, without the scripts that ran in its page,
    /// and load the document into it as it is.
    Scrub(String),
}

/// Where operations are sent to the operations thread.
struct Operations(Mutex<Sender<Operation>>);

/// How long an operation waits for the page to answer a menu action.
const ANSWER_LIMIT: Duration = Duration::from_secs(5);

/// How long an operation waits for the page to say how a document is.
const STATE_LIMIT: Duration = Duration::from_secs(2);

/// How long the close operation waits for the page's text to save.
const CONTENT_LIMIT: Duration = Duration::from_secs(5);

/// The number of the next request the page is asked to answer.
static NEXT_REQUEST: AtomicU64 = AtomicU64::new(1);

/// The requests waiting for the page's answer, by number.
static WAITING: LazyLock<Mutex<HashMap<u64, Sender<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Starts the operations thread, which runs the operations sent to it one
/// at a time, in order, and fills the tab bar, the View menu and the
/// session from the documents after each.
pub fn start(app: &AppHandle) {
    let (sender, receiver) = channel();
    app.manage(Operations(Mutex::new(sender)));
    let app = app.clone();
    std::thread::spawn(move || {
        for operation in receiver {
            perform(&app, operation);
            refresh(&app);
        }
    });
}

/// Asks for an operation, which runs after those asked for before it.
pub fn run(app: &AppHandle, operation: Operation) {
    if let Some(operations) = app.try_state::<Operations>() {
        let _ = operations
            .0
            .lock()
            .expect("operations lock")
            .send(operation);
    }
}

/// Works on the documents.
fn with<R>(app: &AppHandle, f: impl FnOnce(&mut Documents) -> R) -> R {
    let state = app.state::<DocumentsState>();
    let mut documents = state.lock().expect("documents lock");
    f(&mut documents)
}

/// The view the active document is in.
pub fn active_view(app: &AppHandle) -> Option<String> {
    with(app, |documents| {
        documents
            .active()
            .and_then(|document| document.view_mode.clone())
    })
}

/// Runs an operation.
fn perform(app: &AppHandle, operation: Operation) {
    match operation {
        Operation::New => {
            let view = active_view(app);
            let tab_id = add_document(app, view.clone(), None, false);
            fill_tab_bar(app);
            create(app, &tab_id);
            load(app, &tab_id, None, "", &Value::Null, &Value::Null, view);
            show(app, &tab_id);
            prepare_spare(app);
        }
        Operation::Open {
            file_path,
            content,
            cursor_path,
        } => open(app, &file_path, &content, &cursor_path, &Value::Null),
        Operation::Switch(tab_id) => switch(app, &tab_id),
        Operation::Close(tab_id) => close(app, tab_id),
        Operation::Move(tab_id, index) => with(app, |documents| documents.move_to(&tab_id, index)),
        Operation::Restore(entries, named) => crate::restore_entries(app, &entries, &named),
        Operation::LoadWaiting => load_waiting(app),
        Operation::StartOver => {
            UNLOADED.lock().expect("unloaded lock").clear();
            LOAD_QUEUE.lock().expect("load queue lock").clear();
            let tab_id = with(app, |documents| {
                documents.clear();
                documents.new_document(None)
            });
            #[cfg(target_os = "linux")]
            show_main_window(app);
            create(app, &tab_id);
            load(app, &tab_id, None, "", &Value::Null, &Value::Null, None);
            show(app, &tab_id);
        }
        Operation::Reload => reload(app),
        Operation::Scrub(tab_id) => scrub(app, &tab_id),
    }
}

/// Puts the main window on the screen on Linux, with the documents' tabs in
/// its tab bar, before the first document's window is created: the window,
/// its bars and the tab are there at once, and the page area has its size
/// when the document's webview is placed in it.
#[cfg(target_os = "linux")]
fn show_main_window(app: &AppHandle) {
    refresh(app);
    on_main(app, |app| {
        if let Some(main) = crate::application_window(app) {
            crate::show_on_first_load(&main);
        }
    });
}

/// How long the reload operation waits for the reloaded page to load.
const RELOAD_LIMIT: Duration = Duration::from_secs(10);

/// Reloads the active document after Help > Reload, and no other document:
/// its page reports where the document is at, is reloaded bypassing the
/// cache, and then loads the document's file as it is on disk, in the
/// document's view, with the cursor and the table of contents where they
/// were. A document with no file starts empty. A document whose file cannot
/// be read is left as it is. The Edit Style window is closed.
fn reload(app: &AppHandle) {
    let Some(page) = active_window(app) else {
        return;
    };
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    let _ = crate::web_contents::execute_javascript_within(
        &page,
        web_contents.inner(),
        "window.__flushOpenFiles?.()",
        Some(STATE_LIMIT),
    );
    let Some(document) = with(app, |documents| documents.active().cloned()) else {
        return;
    };
    let content = match &document.file_path {
        Some(path) => match std::fs::read(path) {
            Ok(bytes) => crate::file_manager::read_utf8_lossy(&bytes),
            Err(_) => return,
        },
        None => String::new(),
    };
    load_in_new_page(app, &document, page, &content, false, None);
}

/// What a document's page holds: the document's markdown, whether it has
/// unsaved changes, and its undo history.
const DOCUMENT_TO_KEEP: &str = "window.__documentToKeep()";

/// Takes the scripts that have run out of a document's page, which only a
/// new page does: its page reports where the document is at and gives the
/// document as it is, unsaved changes and undo history included, is
/// reloaded, and then loads that document, in its view, with the cursor and
/// the table of contents where they were, and takes the undo history back.
/// The scripts that are allowed run again in the new page. A document whose
/// page does not give it is left as it is.
fn scrub(app: &AppHandle, tab_id: &str) {
    let Some(page) = window_of(app, tab_id) else {
        return;
    };
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    let evaluate = |code: &str| {
        crate::web_contents::execute_javascript_within(
            &page,
            web_contents.inner(),
            code,
            Some(CONTENT_LIMIT),
        )
    };
    let _ = evaluate("window.__flushOpenFiles?.()");
    let Ok(held) = evaluate(DOCUMENT_TO_KEEP) else {
        return;
    };
    let Some(content) = held["content"].as_str() else {
        return;
    };
    let Some(document) = with(app, |documents| documents.get(tab_id).cloned()) else {
        return;
    };
    let history = held["history"]
        .is_object()
        .then(|| held["history"].to_string());
    load_in_new_page(
        app,
        &document,
        page.clone(),
        content,
        held["unsaved"] == true,
        history.as_deref(),
    );
}

/// Reloads a document's page, bypassing the cache, and loads content into
/// the new page as the document, in the document's view, with the cursor
/// and the table of contents where they were, with unsaved changes or
/// none, and with an undo history, as JSON, or an empty one. The Edit Style
/// window is closed.
fn load_in_new_page(
    app: &AppHandle,
    document: &Document,
    page: tauri::WebviewWindow,
    content: &str,
    unsaved: bool,
    history: Option<&str>,
) {
    let (sender, loaded) = channel();
    *RELOADING.lock().expect("reloading lock") = Some((document.window.clone(), sender));
    crate::style_editor::close(app);
    let reloaded = page.clone();
    on_main(app, move |_| {
        crate::webview_settings::reload_ignoring_cache(&reloaded);
    });
    if loaded.recv_timeout(RELOAD_LIMIT).is_ok() && wait_until_ready(app, &document.window) {
        set_file(app, &document.tab_id, document.file_path.clone(), false);
        crate::menu_builder::send_numbering(app);
        load(
            app,
            &document.tab_id,
            document.file_path.as_deref(),
            content,
            &document.position["cursorPath"],
            &document.position["tocHeadingPath"],
            document.view_mode.clone(),
        );
        let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
        let evaluate = |code: &str| {
            let _ = crate::web_contents::execute_javascript_within(
                &page,
                web_contents.inner(),
                code,
                Some(CONTENT_LIMIT),
            );
        };
        if let Some(history) = history {
            evaluate(&format!("window.__keepUndoHistory({history})"));
        }
        if unsaved {
            evaluate("window.editorAPI.setUnsavedChanges(true)");
            set_file(app, &document.tab_id, document.file_path.clone(), true);
        }
    }
    *RELOADING.lock().expect("reloading lock") = None;
    ask(
        app,
        &document.tab_id,
        "document:shown",
        json!({ "search": Value::Null }),
    );
}

/// The label of the document window whose page is being reloaded, whose
/// reports belong to the page it showed before, and are left out until the
/// reload operation has loaded the document into the new page; and where
/// the reload operation is told that the new page has loaded.
static RELOADING: Mutex<Option<(String, Sender<()>)>> = Mutex::new(None);

/// A document window's page has loaded: the reload operation is told when
/// it is waiting for that page.
pub fn reloaded(window: &str) {
    let reloading = RELOADING.lock().expect("reloading lock");
    if let Some((label, loaded)) = reloading.as_ref()
        && label == window
    {
        let _ = loaded.send(());
    }
}

/// Runs something on the main thread and waits for what it returns, or
/// None when the main thread did not run it.
fn on_main<R: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(&AppHandle) -> R + Send + 'static,
) -> Option<R> {
    let handle = app.clone();
    let (sender, receiver) = channel();
    app.run_on_main_thread(move || {
        let _ = sender.send(f(&handle));
    })
    .ok()?;
    receiver.recv().ok()
}

/// The label of a document's window.
fn window_label(app: &AppHandle, tab_id: &str) -> Option<String> {
    with(app, |documents| {
        documents
            .get(tab_id)
            .map(|document| document.window.clone())
    })
}

/// A document's window.
pub fn window_of(app: &AppHandle, tab_id: &str) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(&window_label(app, tab_id)?)
}

/// The tab id of the document whose window has a label.
pub fn tab_of_window(app: &AppHandle, window: &str) -> Option<String> {
    with(app, |documents| {
        documents.tab_of_window(window).map(str::to_string)
    })
}

/// The active document's window.
pub fn active_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(&with(app, |documents| {
        documents.active().map(|document| document.window.clone())
    })?)
}

/// The windows of every document, in tab order.
pub fn all_windows(app: &AppHandle) -> Vec<tauri::WebviewWindow> {
    let labels: Vec<String> = with(app, |documents| {
        documents
            .all()
            .iter()
            .map(|document| document.window.clone())
            .collect()
    });
    labels
        .iter()
        .filter_map(|label| app.get_webview_window(label))
        .collect()
}

/// Opens a file that has been read, with the cursor at a cursor path and
/// the table of contents at a heading path: switches to the document that
/// has it, or loads it into the active document when that has no file, no
/// unsaved changes and no content, or else into a new document.
pub fn open(
    app: &AppHandle,
    file_path: &str,
    content: &str,
    cursor_path: &Value,
    toc_heading_path: &Value,
) {
    let empty = empty_untitled(app).is_some();
    match with(app, |documents| documents.opening(file_path, empty)) {
        Opening::SwitchTo(tab_id) => switch(app, &tab_id),
        Opening::LoadInto(tab_id) => {
            with(app, |documents| {
                if let Some(document) = documents.get_mut(&tab_id) {
                    document.file_path = Some(file_path.to_string());
                    document.unsaved = false;
                }
            });
            fill_tab_bar(app);
            let view = active_view(app);
            load(
                app,
                &tab_id,
                Some(file_path),
                content,
                cursor_path,
                toc_heading_path,
                view,
            );
        }
        Opening::NewDocument => {
            let view = active_view(app);
            let tab_id = add_document(app, view.clone(), Some(file_path), false);
            fill_tab_bar(app);
            create(app, &tab_id);
            load(
                app,
                &tab_id,
                Some(file_path),
                content,
                cursor_path,
                toc_heading_path,
                view,
            );
            show(app, &tab_id);
            prepare_spare(app);
        }
    }
}

/// The tab id of the active document when it has no file, no unsaved
/// changes and, as its page says, no content.
fn empty_untitled(app: &AppHandle) -> Option<String> {
    let tab_id = with(app, |documents| {
        documents
            .active()
            .filter(|document| document.file_path.is_none() && !document.unsaved)
            .map(|document| document.tab_id.clone())
    })?;
    page_state(app, &tab_id)
        .is_some_and(|state| state["empty"] == true)
        .then_some(tab_id)
}

/// The content of the file of each document that has no window yet, by tab
/// id: the restored files that wait to load.
static UNLOADED: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The tab ids of the documents that load behind the visible one, in the
/// order they load, one per `LoadWaiting` operation.
static LOAD_QUEUE: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

/// Restores the files of a saved session, given as its entries, with the
/// files named when the app was started, and the content of each file by
/// path. Every file gets its document and its tab at once, the session's
/// files in their saved order and the named files that are not among them
/// after those. The files then load in `Documents::load_order`: the named
/// files are each shown as they load, or with none named the file used last
/// is, and the first file to load takes the window of an untitled document
/// with no content. The other files load behind the visible document, one
/// per operation, so a switch that is asked for meanwhile runs before the
/// files that still wait.
pub fn restore(
    app: &AppHandle,
    entries: &[Value],
    named: &[String],
    contents: &HashMap<String, String>,
) {
    let order = Documents::load_order(entries, named);
    let Some(first) = order.first() else {
        return;
    };
    let untitled = empty_untitled(app);
    let view = active_view(app);
    let unnamed = Value::Null;
    with(app, |documents| {
        let mut unloaded = UNLOADED.lock().expect("unloaded lock");
        let files = entries
            .iter()
            .filter_map(|entry| Some((entry["filePath"].as_str()?, entry)))
            .chain(named.iter().map(|path| (path.as_str(), &unnamed)));
        for (path, entry) in files {
            let Some(content) = contents.get(path) else {
                continue;
            };
            if let Some(tab_id) = documents.add_unloaded(view.clone(), path, entry) {
                unloaded.insert(tab_id, content.clone());
            }
        }
        let first = documents
            .all()
            .iter()
            .find(|document| document.file_path.as_deref() == Some(first.as_str()))
            .map(|document| document.tab_id.clone());
        if let (Some(untitled), Some(first)) = (untitled, first)
            && unloaded.contains_key(&first)
        {
            documents.take_window(&first, &untitled);
        }
    });
    let shown = named.len().max(1);
    for path in order.iter().take(shown) {
        if let Some(tab_id) = tab_with_file(app, path) {
            switch(app, &tab_id);
        }
    }
    let behind: Vec<String> = order
        .iter()
        .skip(shown)
        .filter_map(|path| tab_with_file(app, path))
        .collect();
    LOAD_QUEUE.lock().expect("load queue lock").extend(behind);
    run(app, Operation::LoadWaiting);
}

/// Loads the restored file at the front of the load queue behind the
/// visible document, and asks for the file after it.
fn load_waiting(app: &AppHandle) {
    let waiting = LOAD_QUEUE.lock().expect("load queue lock").pop_front();
    let Some(tab_id) = waiting else {
        return;
    };
    load_unloaded(app, &tab_id);
    if !LOAD_QUEUE.lock().expect("load queue lock").is_empty() {
        run(app, Operation::LoadWaiting);
    }
}

/// Loads the file of a document that has no window yet: the document gets
/// the spare window, or one that is created for it, whose page loads the
/// file where the document was at. A document that has loaded is left as it
/// is.
fn load_unloaded(app: &AppHandle, tab_id: &str) {
    let content = UNLOADED.lock().expect("unloaded lock").remove(tab_id);
    let Some(content) = content else {
        return;
    };
    let Some(document) = with(app, |documents| documents.get(tab_id).cloned()) else {
        return;
    };
    if app.get_webview_window(&document.window).is_none()
        && let Some(spare) = take_spare(app)
    {
        with(app, |documents| {
            if let Some(document) = documents.get_mut(tab_id) {
                document.window = spare;
            }
        });
    }
    create(app, tab_id);
    load(
        app,
        tab_id,
        document.file_path.as_deref(),
        &content,
        &document.position["cursorPath"],
        &document.position["tocHeadingPath"],
        document.view_mode.clone(),
    );
    #[cfg(feature = "test-hooks")]
    if let Some(label) = window_label(app, tab_id) {
        crate::test_hooks::announce_loaded(&label);
    }
    prepare_spare(app);
}

/// Adds a document, in a view and for a file or none, after the others, in
/// the spare window when one is ready: active, or behind the active
/// document. Returns its tab id.
fn add_document(
    app: &AppHandle,
    view: Option<String>,
    file_path: Option<&str>,
    behind: bool,
) -> String {
    let spare = take_spare(app);
    with(app, |documents| {
        let window = spare.unwrap_or_else(|| documents.next_window());
        let tab_id = if behind {
            documents.add_behind(view, window)
        } else {
            documents.new_document_in(view, window)
        };
        if let Some(document) = documents.get_mut(&tab_id) {
            document.file_path = file_path.map(str::to_string);
        }
        tab_id
    })
}

/// The start of the label of a spare window: a document window whose page
/// has loaded, kept hidden for the next document that New or Open adds, so
/// that document need not wait for a window and a page load.
const SPARE_PREFIX: &str = "document-spare-";

/// The number of the next spare window.
static NEXT_SPARE: AtomicU64 = AtomicU64::new(1);

/// The label of the spare window, once its page is ready.
static SPARE: Mutex<Option<String>> = Mutex::new(None);

/// Whether a spare window is being made.
static MAKING_SPARE: AtomicBool = AtomicBool::new(false);

/// Whether the window with a label is a spare window.
pub fn is_spare(label: &str) -> bool {
    label.starts_with(SPARE_PREFIX)
}

/// Whether there is a spare window whose page is ready.
#[cfg(feature = "test-hooks")]
pub fn spare_ready() -> bool {
    SPARE.lock().expect("spare lock").is_some()
}

/// The label of the spare window, which stops being the spare one, when
/// there is one that is ready.
fn take_spare(app: &AppHandle) -> Option<String> {
    let label = SPARE.lock().expect("spare lock").take()?;
    app.get_webview_window(&label).map(|_| label)
}

/// Resolves once the page has had three idle periods in a row with at least
/// 45 ms free in each, or after two seconds, as a page that draws no frames
/// gets no idle periods: making a window holds back the other windows'
/// frames, and a page that is busy drawing then does all its held-back
/// layout at once.
const AWAIT_IDLE: &str = "new Promise((resolve) => { setTimeout(() => resolve(false), 2000); let quiet = 0; const check = (deadline) => { quiet = deadline.timeRemaining() >= 45 ? quiet + 1 : 0; if (quiet >= 3) resolve(true); else requestIdleCallback(check); }; requestIdleCallback(check); })";

/// How long a spare waits for the visible document's page to be idle
/// before it is made anyway.
const IDLE_LIMIT: Duration = Duration::from_secs(10);

/// Makes a spare window on a thread of its own, once the visible document's
/// page is idle, unless there is one or one is being made. A spare whose
/// window has gone, as it does with the main window, counts as none. A
/// spare made after the main window has closed is destroyed.
pub fn prepare_spare(app: &AppHandle) {
    {
        let mut spare = SPARE.lock().expect("spare lock");
        if spare
            .as_ref()
            .is_some_and(|label| app.get_webview_window(label).is_some())
        {
            return;
        }
        *spare = None;
    }
    if MAKING_SPARE.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(page) = active_window(&app) {
            let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
            let _ = crate::web_contents::execute_javascript_within(
                &page,
                web_contents.inner(),
                AWAIT_IDLE,
                Some(IDLE_LIMIT),
            );
        }
        let label = format!(
            "{SPARE_PREFIX}{}",
            NEXT_SPARE.fetch_add(1, Ordering::SeqCst)
        );
        if let Ok(window) = create_document_window(&app, &label) {
            if crate::application_window(&app).is_none() {
                let _ = window.destroy();
            } else if wait_until_ready(&app, &label) {
                *SPARE.lock().expect("spare lock") = Some(label);
            }
        }
        MAKING_SPARE.store(false, Ordering::SeqCst);
    });
}

/// The windows of every document and the spare windows: every page that
/// shows a document or is to show one.
pub fn page_windows(app: &AppHandle) -> Vec<tauri::WebviewWindow> {
    let mut windows = all_windows(app);
    windows.extend(
        app.webview_windows()
            .into_iter()
            .filter(|(label, _)| is_spare(label))
            .map(|(_, window)| window),
    );
    windows
}

/// Switches to a document: its tab is the active one in the tab bar at
/// once, before its window is shown.
pub fn switch(app: &AppHandle, tab_id: &str) {
    if with(app, |documents| documents.activate(tab_id)) {
        fill_tab_bar(app);
        show(app, tab_id);
    }
}

/// Closes a document, or the active one. A document with unsaved changes
/// is shown first, if it is not, and the user is asked whether to save
/// them, discard them or keep the document open. The document's page is
/// told with `document:closing` and takes its presentation layer apart
/// before its window is destroyed.
fn close(app: &AppHandle, tab_id: Option<String>) {
    let Some(tab_id) =
        tab_id.or_else(|| with(app, |documents| documents.active_id().map(str::to_string)))
    else {
        return;
    };
    let Some((known, view)) = with(app, |documents| {
        documents
            .get(&tab_id)
            .map(|document| (document.unsaved, document.view_mode.clone()))
    }) else {
        return;
    };
    let unsaved = page_state(app, &tab_id)
        .and_then(|state| state["unsaved"].as_bool())
        .unwrap_or(known);
    if unsaved && !confirm_close(app, &tab_id) {
        return;
    }
    ask(app, &tab_id, "document:closing", json!({}));
    let window = window_label(app, &tab_id);
    let closed = with(app, |documents| documents.close(&tab_id));
    UNLOADED.lock().expect("unloaded lock").remove(&tab_id);
    if let Some(fresh) = &closed.fresh {
        create(app, fresh);
        load(app, fresh, None, "", &Value::Null, &Value::Null, view);
    }
    if let Some(shown) = &closed.shown {
        show(app, shown);
    }
    if let Some(window) = window {
        on_main(app, move |app| {
            forget_window(&window);
            if let Some(window) = app.get_webview_window(&window) {
                let _ = window.destroy();
            }
        });
    }
}

/// Shows a document with unsaved changes, if it is not shown, asks
/// whether to save, discard or cancel, and saves the document's text to its
/// file when asked to. Returns whether the document is to close.
fn confirm_close(app: &AppHandle, tab_id: &str) -> bool {
    if with(app, |documents| documents.active_id() != Some(tab_id)) {
        switch(app, tab_id);
        refresh(app);
    }
    let Some(window) = crate::application_window(app) else {
        return false;
    };
    let response =
        crate::ipc_handler::show_message_box(&window, &crate::message_box::unsaved_changes_box());
    match crate::message_box::close_action(response) {
        "save" => {
            let Some(page) = crate::active_document_window(app) else {
                return false;
            };
            let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
            crate::web_contents::execute_javascript_within(
                &page,
                web_contents.inner(),
                "window.editorAPI?.getContent() ?? \"\"",
                Some(CONTENT_LIMIT),
            )
            .ok()
            .and_then(|value| value.as_str().map(str::to_string))
            .is_some_and(|content| {
                crate::ipc_handler::save_document(content, tab_id, &window, app)["success"] == true
            })
        }
        "discard" => true,
        _ => false,
    }
}

/// Creates a document's window, hidden, loading the app's page with the
/// bridge, unless it has one, the spare window it was given, and waits for
/// its page to be ready. Then sends the documents' pages the heading
/// numbering.
fn create(app: &AppHandle, tab_id: &str) {
    let Some(label) = window_label(app, tab_id) else {
        return;
    };
    if app.get_webview_window(&label).is_none() {
        if create_document_window(app, &label).is_err() {
            return;
        }
        wait_until_ready(app, &label);
    }
    crate::menu_builder::send_numbering(app);
}

/// Waits, at most `ANSWER_LIMIT`, for the bridge of the window with a label
/// to say it is ready, as what is sent to a window before its page starts
/// loading is dropped when it does. Returns whether it is ready.
fn wait_until_ready(app: &AppHandle, label: &str) -> bool {
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    let deadline = std::time::Instant::now() + ANSWER_LIMIT;
    loop {
        if web_contents
            .lock()
            .expect("web contents lock")
            .is_ready(label)
        {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Shows a document's window in place of the visible one: the page of the
/// visible one is told it is being hidden and answers with its search
/// bar's state, the document's window is shown, and its page is told it is
/// shown, with that search bar state. Then the main window takes the
/// document's title and the minimum size its page asked for. A document
/// that has no window yet loads its file first.
fn show(app: &AppHandle, tab_id: &str) {
    load_unloaded(app, tab_id);
    let Some(label) = window_label(app, tab_id) else {
        return;
    };
    let before = visible_window();
    if before.as_deref() != Some(label.as_str()) {
        let search = before
            .and_then(|before| tab_of_window(app, &before))
            .and_then(|before| ask(app, &before, "document:hiding", json!({})))
            .unwrap_or(Value::Null);
        let showing = label.clone();
        on_main(app, move |app| show_window(app, &showing));
        #[cfg(feature = "test-hooks")]
        crate::test_hooks::announce_active(&label);
        ask(app, tab_id, "document:shown", json!({ "search": search }));
    }
    follow_active(app);
}

/// Has a document's page load content, from a file or none, with the
/// cursor at a cursor path and the table of contents at a heading path,
/// in a view.
fn load(
    app: &AppHandle,
    tab_id: &str,
    file_path: Option<&str>,
    content: &str,
    cursor_path: &Value,
    toc_heading_path: &Value,
    view: Option<String>,
) {
    ask(
        app,
        tab_id,
        "document:open",
        json!({
            "filePath": file_path,
            "content": content,
            "cursorPath": cursor_path,
            "tocHeadingPath": toc_heading_path,
            "viewMode": view,
        }),
    );
}

/// The answers the pages gave, by request number.
static ANSWERS: LazyLock<Mutex<HashMap<u64, Value>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Sends a document's page a menu action with a request number, and waits
/// for the page to answer it, at most `ANSWER_LIMIT`. Returns the page's
/// answer.
fn ask(app: &AppHandle, tab_id: &str, action: &str, mut args: Value) -> Option<Value> {
    let window = window_of(app, tab_id)?;
    let request = NEXT_REQUEST.fetch_add(1, Ordering::SeqCst);
    args["request"] = json!(request);
    let (sender, receiver) = channel();
    WAITING
        .lock()
        .expect("waiting lock")
        .insert(request, sender);
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    crate::ipc_handler::emit_menu_action(&window, web_contents.inner(), action, vec![args]);
    let answered = receiver.recv_timeout(ANSWER_LIMIT).is_ok();
    WAITING.lock().expect("waiting lock").remove(&request);
    let answer = ANSWERS.lock().expect("answers lock").remove(&request);
    answered.then(|| answer.unwrap_or(Value::Null))
}

/// `document_answer`: the page has done what the menu action with the
/// request number asked, and answers with a value, or none.
#[tauri::command]
pub fn document_answer(request: u64, answer: Option<Value>) {
    if let Some(answer) = answer {
        ANSWERS
            .lock()
            .expect("answers lock")
            .insert(request, answer);
    }
    if let Some(sender) = WAITING.lock().expect("waiting lock").remove(&request) {
        let _ = sender.send(());
    }
}

/// Resolves with how the page's document is, once the page has set up its
/// document and can say: a page that has just loaded sets it up after its
/// load has finished.
const DOCUMENT_STATE: &str = "new Promise((resolve) => { const check = () => window.__documentState ? resolve(window.__documentState()) : setTimeout(check, 10); check(); })";

/// How a document is, as its page says: whether it has no content and
/// whether it has unsaved changes. None when the page does not answer in
/// time.
fn page_state(app: &AppHandle, tab_id: &str) -> Option<Value> {
    let page = window_of(app, tab_id)?;
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    crate::web_contents::execute_javascript_within(
        &page,
        web_contents.inner(),
        DOCUMENT_STATE,
        Some(STATE_LIMIT),
    )
    .ok()
    .filter(Value::is_object)
}

/// Gives the main window the active document's title and the minimum size
/// the active document's page last asked for.
pub fn follow_active(app: &AppHandle) {
    let (title, minimum) = with(app, |documents| {
        documents
            .active()
            .map(|document| (document.title.clone(), document.minimum.clone()))
            .unwrap_or_default()
    });
    if let Some(title) = title {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(main) = crate::application_window(&handle) {
                let _ = main.set_title(&title);
            }
        });
    }
    if let Some(minimum) = minimum {
        crate::ipc_handler::apply_window_minimum(app, &minimum);
    }
}

/// `document_title_changed`: a document's page reports its title, which
/// the main window takes when the document is the active one.
#[tauri::command]
pub fn document_title_changed(title: String, window: tauri::WebviewWindow, app: AppHandle) {
    let active = with(&app, |documents| {
        let tab_id = documents.tab_of_window(window.label())?.to_string();
        documents.get_mut(&tab_id)?.title = Some(title.clone());
        Some(documents.active_id() == Some(tab_id.as_str()))
    });
    if active == Some(true) {
        follow_active(&app);
    }
}

/// Records the minimum size a document's page asks the main window for,
/// and returns whether the document is the active one.
pub fn set_minimum(app: &AppHandle, window: &str, minimum: Value) -> bool {
    with(app, |documents| {
        let Some(tab_id) = documents.tab_of_window(window).map(str::to_string) else {
            return false;
        };
        if let Some(document) = documents.get_mut(&tab_id) {
            document.minimum = Some(minimum);
        }
        documents.active_id() == Some(tab_id.as_str())
    })
}

/// `document_changed`: a document's page reports its file path, whether it
/// has unsaved changes, its view and where it is at. A report without a file
/// path leaves the document's file as it is: the backend gives a document
/// its file, and a page reports the state it had before it took in the file
/// it was sent. The app's tab bar, top row and menu are filled again only
/// when the report changed the document's file, its unsaved changes or its
/// view; any other report only saves the session.
#[tauri::command]
pub fn document_changed(document: Value, window: tauri::WebviewWindow, app: AppHandle) {
    if RELOADING
        .lock()
        .expect("reloading lock")
        .as_ref()
        .is_some_and(|(label, _)| label == window.label())
    {
        return;
    }
    let Some(tab_id) = tab_of_window(&app, window.label()) else {
        return;
    };
    let tab_id = tab_id.as_str();
    let shown_changed = with(&app, |documents| {
        let Some(known) = documents.get_mut(tab_id) else {
            return false;
        };
        let shown = (
            known.file_path.clone(),
            known.unsaved,
            known.view_mode.clone(),
        );
        if let Some(path) = document["filePath"]
            .as_str()
            .filter(|path| !path.is_empty())
        {
            known.file_path = Some(path.to_string());
        }
        known.unsaved = document["unsaved"] == true;
        if let Some(view) = document["viewMode"].as_str() {
            known.view_mode = Some(view.to_string());
        }
        if document["position"].is_object() {
            known.position = document["position"].clone();
        }
        shown
            != (
                known.file_path.clone(),
                known.unsaved,
                known.view_mode.clone(),
            )
    });
    if shown_changed {
        refresh(&app);
    } else {
        save_session(&app);
    }
}

/// Writes the `openFiles` setting from the documents, unless no document
/// has a file, which leaves a saved session to restore.
fn save_session(app: &AppHandle) {
    let entries = with(app, |documents| documents.session_entries());
    if !entries.is_empty() {
        app.state::<crate::ipc_handler::Settings>()
            .lock()
            .expect("settings lock")
            .set("openFiles", &Value::Array(entries));
    }
}

/// Fills the tab bar's tabs from the documents.
fn fill_tab_bar(app: &AppHandle) {
    let tabs = with(app, |documents| {
        let active = documents.active_id().map(str::to_string);
        documents
            .all()
            .iter()
            .map(|document| {
                crate::app_bars::Tab::new(
                    document.tab_id.clone(),
                    Documents::tab_label(document),
                    document.file_path.clone(),
                    document.unsaved,
                    active.as_deref() == Some(document.tab_id.as_str()),
                )
            })
            .collect()
    });
    crate::app_bars::set_tabs(app, tabs);
}

/// Fills the tab bar's tabs and the View menu's file list from the
/// documents, has the top row show the active document's view and whether
/// it has scripts, rebuilds the
/// menu, writes the `openFiles` setting, unless no document has a file,
/// which leaves a saved session to restore, watches the documents' files
/// for changes made outside the app, and keeps an open Edit Style window on
/// the active document.
pub fn refresh(app: &AppHandle) {
    let (open_files, view, files) = with(app, |documents| {
        let active = documents.active_id().map(str::to_string);
        let is_active = |tab_id: &str| active.as_deref() == Some(tab_id);
        let open_files = documents
            .menu_labels()
            .into_iter()
            .map(|(id, label)| crate::menu_builder::OpenFile {
                active: is_active(&id),
                id,
                label,
            })
            .collect();
        let view = documents
            .active()
            .and_then(|document| document.view_mode.clone());
        let files: Vec<String> = documents
            .all()
            .iter()
            .filter_map(|document| document.file_path.clone())
            .collect();
        (open_files, view, files)
    });
    crate::file_manager::watch_files(app, &files);
    fill_tab_bar(app);
    crate::app_bars::set_view_mode(app, view.as_deref());
    crate::scripts::show_in_top_row(app);
    app.state::<crate::menu_builder::MenuState>()
        .lock()
        .expect("menu lock")
        .open_files = open_files;
    crate::menu_builder::refresh_menu(app);
    save_session(app);
    crate::style_editor::follow_active(app);
}

/// The active document's file path.
pub fn active_file_path(app: &AppHandle) -> Option<String> {
    with(app, |documents| {
        documents
            .active()
            .and_then(|document| document.file_path.clone())
    })
}

/// A document's file path.
pub fn file_path_of(app: &AppHandle, tab_id: &str) -> Option<String> {
    with(app, |documents| {
        documents
            .get(tab_id)
            .and_then(|document| document.file_path.clone())
    })
}

/// Whether the active document has unsaved changes.
pub fn active_unsaved(app: &AppHandle) -> bool {
    with(app, |documents| {
        documents.active().is_some_and(|document| document.unsaved)
    })
}

/// The active document's tab id.
pub fn active_tab(app: &AppHandle) -> Option<String> {
    with(app, |documents| documents.active_id().map(str::to_string))
}

/// Sets a document's file path and whether it has unsaved changes.
pub fn set_file(app: &AppHandle, tab_id: &str, file_path: Option<String>, unsaved: bool) {
    with(app, |documents| {
        if let Some(document) = documents.get_mut(tab_id) {
            document.file_path = file_path;
            document.unsaved = unsaved;
        }
    });
}

/// The tab id of the document that has a file.
pub fn tab_with_file(app: &AppHandle, file_path: &str) -> Option<String> {
    with(app, |documents| {
        documents
            .all()
            .iter()
            .find(|document| document.file_path.as_deref() == Some(file_path))
            .map(|document| document.tab_id.clone())
    })
}

/// Tells the page of the document that has a file that the file was changed
/// outside the app, with the `file:changed` menu action.
pub fn file_changed(app: &AppHandle, file_path: &str) {
    let Some(window) = tab_with_file(app, file_path).and_then(|tab_id| window_of(app, &tab_id))
    else {
        return;
    };
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    crate::ipc_handler::emit_menu_action(&window, web_contents.inner(), "file:changed", vec![]);
}

/// The documents in tab order, each with its tab id, the label of its
/// window, whether that window is the visible one, its file path, whether
/// it has unsaved changes, its view, and whether it is active, for the test
/// hooks.
#[cfg_attr(not(feature = "test-hooks"), allow(dead_code))]
pub fn describe(app: &AppHandle) -> Value {
    let visible = visible_window();
    with(app, |documents| {
        let active = documents.active_id();
        documents
            .all()
            .iter()
            .map(|document| {
                json!({
                    "tabId": document.tab_id,
                    "window": document.window,
                    "visible": visible.as_deref() == Some(document.window.as_str()),
                    "filePath": document.file_path,
                    "unsaved": document.unsaved,
                    "viewMode": document.view_mode,
                    "active": active == Some(document.tab_id.as_str()),
                })
            })
            .collect()
    })
}

/// Creates the window of a document with a label, loading the app's page
/// with the bridge, registered for the bridge's messages, with its page
/// loads handled by `document_page_load` in `main.rs`, and as
/// `finish_window` builds it. Call it from a background thread, as a window
/// created on the main thread from a command never finishes on Windows.
pub fn create_document_window(app: &AppHandle, label: &str) -> tauri::Result<tauri::WebviewWindow> {
    let settings = app
        .state::<crate::ipc_handler::Settings>()
        .lock()
        .expect("settings lock")
        .get_all();
    let bridge = crate::bridge_script(&crate::media_origin()?, &settings);
    app.state::<crate::ipc_handler::WebContentsState>()
        .lock()
        .expect("web contents lock")
        .register(label);
    let builder = tauri::WebviewWindowBuilder::new(
        app,
        label,
        tauri::WebviewUrl::App("web/index.html".into()),
    )
    .initialization_script(&bridge)
    .on_page_load(|window, payload| crate::document_page_load(&window, payload.event()));
    let window = finish_window(app, builder)?;
    #[cfg(all(feature = "test-hooks", target_os = "macos"))]
    {
        crate::mac_input::add_init_scripts_to(app, label);
        let handle = app.clone();
        let label = label.to_string();
        let made = window.clone();
        let _ = app.run_on_main_thread(move || {
            crate::mac_input::trace_window(&made, "made");
            crate::mac_input::show_unseen(&handle, &label);
        });
    }
    Ok(window)
}

/// Builds a document window from its builder: hidden, with no frame,
/// shadow, menu or taskbar entry, with what every window that shows a page
/// of the app has, and attached to the main window, which has the menu. On
/// macOS a window that is given a visible parent window is put on screen,
/// so there it gets none here: `app_bars::attach` makes it a child window of
/// the main window once it is shown.
fn finish_window(
    app: &AppHandle,
    builder: tauri::WebviewWindowBuilder<'_, tauri::Wry, AppHandle>,
) -> tauri::Result<tauri::WebviewWindow> {
    let main = crate::application_window(app).ok_or(tauri::Error::WindowNotFound)?;
    #[cfg_attr(target_os = "macos", allow(unused_mut))]
    let mut builder = builder
        .background_color(crate::PAGE_BACKGROUND)
        .visible(false)
        .focused(false)
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true);
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.parent(&main)?.menu(tauri::menu::Menu::new(app)?);
    }
    let window = crate::build_page_window(app, builder, Some(&main))?;
    #[cfg(all(feature = "test-hooks", target_os = "macos"))]
    {
        let built = window.clone();
        app.run_on_main_thread(move || crate::mac_input::trace_window(&built, "built"))?;
    }
    #[cfg(not(target_os = "macos"))]
    window.hide_menu()?;
    let attached = window.clone();
    let (sender, receiver) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        crate::app_bars::attach(&attached);
        let _ = sender.send(());
    })?;
    receiver
        .recv()
        .map_err(|_| tauri::Error::FailedToReceiveMessage)?;
    Ok(window)
}

/// The label of the document window that is the visible one, which under
/// TESTING is recorded without the window being put on screen.
static VISIBLE_WINDOW: Mutex<Option<String>> = Mutex::new(None);

/// Makes the document window with a label the visible one: puts it over
/// the area between the top row and the tab bar, above the main webview,
/// gives it the keyboard focus, and then hides the document window that
/// was visible before. When windows stay hidden it is only recorded as the
/// visible one. Call it on the main thread.
pub fn show_window(app: &AppHandle, label: &str) -> tauri::Result<()> {
    let window = app
        .get_webview_window(label)
        .ok_or(tauri::Error::WindowNotFound)?;
    let before = VISIBLE_WINDOW
        .lock()
        .expect("visible window lock")
        .replace(label.to_string());
    if crate::stays_hidden() {
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    crate::app_bars::show_document(&window);
    #[cfg(not(target_os = "linux"))]
    {
        window.show()?;
        crate::app_bars::attach(&window);
    }
    crate::app_bars::focus_document(&window);
    #[cfg(all(feature = "test-hooks", target_os = "macos"))]
    crate::mac_input::trace_window(&window, "shown");
    if let Some(before) = before.filter(|before| before != label) {
        if let Some(before) = app.get_webview_window(&before) {
            before.hide()?;
            #[cfg(all(feature = "test-hooks", target_os = "macos"))]
            crate::mac_input::trace_window(&before, "hidden");
        }
    }
    Ok(())
}

/// Stops recording the document window with a label as the visible one,
/// when it is.
pub fn forget_window(label: &str) {
    let mut visible = VISIBLE_WINDOW.lock().expect("visible window lock");
    if visible.as_deref() == Some(label) {
        *visible = None;
    }
}

/// The label of the document window that is the visible one.
pub fn visible_window() -> Option<String> {
    VISIBLE_WINDOW.lock().expect("visible window lock").clone()
}

/// One persisted open-files entry: the path, whether it was active, when
/// it was last used, the cursor offset, content hash and scroll position
/// (zero when missing), and the cursor and table-of-contents paths when
/// present.
pub(crate) fn persisted_open_file(file: &Value) -> Value {
    let mut entry = json!({
        "filePath": file["filePath"],
        "cursorOffset": number_or_zero(&file["cursorOffset"]),
        "contentHash": number_or_zero(&file["contentHash"]),
        "scrollTop": number_or_zero(&file["scrollTop"]),
    });
    for key in ["active", "lastUsed", "cursorPath", "tocHeadingPath"] {
        if !file[key].is_null() {
            entry[key] = file[key].clone();
        }
    }
    entry
}

/// The value, or zero when it is missing, as `?? 0` gave.
fn number_or_zero(value: &Value) -> Value {
    if value.is_null() {
        json!(0)
    } else {
        value.clone()
    }
}

/// The name of a file from its path, or Untitled without one.
fn file_name(file_path: Option<&str>) -> String {
    file_path
        .and_then(|path| path.split(['/', '\\']).next_back())
        .unwrap_or("Untitled")
        .to_string()
}

/// The segments of a document's path, or its name alone without a file.
fn segments(document: &Document, name: &str) -> Vec<String> {
    match &document.file_path {
        Some(path) => path.split(['/', '\\']).map(str::to_string).collect(),
        None => vec![name.to_string()],
    }
}

/// The folders, `depth` of them, a path's last segment is in.
fn folders(segments: &[String], depth: usize) -> String {
    let end = segments.len() - 1;
    segments[end.saturating_sub(depth)..end].join("/")
}

/// The View menu label of a document whose file shares its name with the
/// others given: the name, followed by the fewest folders it is in that no
/// other's folders match.
fn folders_label(document: &Document, sharing: &[&Document], name: &str) -> String {
    let own = segments(document, name);
    let others: Vec<Vec<String>> = sharing
        .iter()
        .filter(|other| other.tab_id != document.tab_id)
        .map(|other| segments(other, name))
        .collect();
    let max_depth = own.len() - 1;
    if max_depth == 0 {
        return name.to_string();
    }
    let mut depth = 1;
    while depth < max_depth {
        let suffix = folders(&own, depth);
        if others
            .iter()
            .all(|other| other.len() <= depth || folders(other, depth) != suffix)
        {
            break;
        }
        depth += 1;
    }
    format!("{name} \u{2014} {}", folders(&own, depth))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Documents for each of the files, `None` for an untitled one, the
    /// last one active.
    fn documents_for(files: &[Option<&str>]) -> Documents {
        let mut documents = Documents::default();
        for file in files {
            let id = documents.new_document(Some("writing".to_string()));
            documents.get_mut(&id).unwrap().file_path = file.map(str::to_string);
        }
        documents
    }

    /// The tab ids of the documents, in tab order.
    fn ids(documents: &Documents) -> Vec<&str> {
        documents
            .all()
            .iter()
            .map(|document| document.tab_id.as_str())
            .collect()
    }

    #[test]
    fn ids_count_from_tab_1() {
        let mut documents = Documents::default();
        assert_eq!(documents.new_document(None), "tab-1");
        assert_eq!(documents.new_document(None), "tab-2");
        assert_eq!(documents.active_id(), Some("tab-2"));
    }

    #[test]
    fn a_document_added_behind_leaves_the_active_document_active() {
        let mut documents = documents_for(&[Some("/docs/a.md"), Some("/docs/b.md")]);
        let window = documents.next_window();
        assert_eq!(documents.add_behind(None, window), "tab-3");
        assert_eq!(documents.active_id(), Some("tab-2"));
        assert_eq!(documents.all().len(), 3);
        assert_eq!(documents.get("tab-3").unwrap().window, "document-3");
    }

    #[test]
    fn a_file_that_is_open_is_switched_to() {
        let documents = documents_for(&[Some("/docs/a.md"), Some("/docs/b.md")]);
        assert_eq!(
            documents.opening("/docs/a.md", true),
            Opening::SwitchTo("tab-1".to_string())
        );
    }

    #[test]
    fn a_file_loads_into_a_pristine_active_document() {
        let documents = documents_for(&[Some("/docs/a.md"), None]);
        assert_eq!(
            documents.opening("/docs/b.md", true),
            Opening::LoadInto("tab-2".to_string())
        );
    }

    #[test]
    fn a_file_opens_a_new_document_beside_one_that_is_not_pristine() {
        let with_file = documents_for(&[Some("/docs/a.md")]);
        assert_eq!(with_file.opening("/docs/b.md", true), Opening::NewDocument);

        let mut unsaved = documents_for(&[None]);
        unsaved.get_mut("tab-1").unwrap().unsaved = true;
        assert_eq!(unsaved.opening("/docs/b.md", true), Opening::NewDocument);

        let with_content = documents_for(&[None]);
        assert_eq!(
            with_content.opening("/docs/b.md", false),
            Opening::NewDocument
        );

        let none = Documents::default();
        assert_eq!(none.opening("/docs/b.md", true), Opening::NewDocument);
    }

    #[test]
    fn closing_the_active_document_activates_the_one_that_takes_its_place() {
        let mut documents = documents_for(&[Some("/a.md"), Some("/b.md"), Some("/c.md")]);
        documents.activate("tab-2");
        let closed = documents.close("tab-2");
        assert_eq!(closed.shown.as_deref(), Some("tab-3"));
        assert_eq!(closed.fresh, None);
        assert_eq!(documents.active_id(), Some("tab-3"));

        let closed = documents.close("tab-3");
        assert_eq!(closed.shown.as_deref(), Some("tab-1"));
        assert_eq!(documents.active_id(), Some("tab-1"));
        assert_eq!(ids(&documents), vec!["tab-1"]);
    }

    #[test]
    fn closing_a_background_document_keeps_the_active_one() {
        let mut documents = documents_for(&[Some("/a.md"), Some("/b.md"), Some("/c.md")]);
        let closed = documents.close("tab-1");
        assert_eq!(closed, Closed::default());
        assert_eq!(documents.active_id(), Some("tab-3"));
        assert_eq!(ids(&documents), vec!["tab-2", "tab-3"]);
    }

    #[test]
    fn closing_the_last_document_leaves_a_fresh_untitled_one_in_its_view() {
        let mut documents = documents_for(&[Some("/a.md")]);
        documents.get_mut("tab-1").unwrap().view_mode = Some("source".to_string());
        let closed = documents.close("tab-1");
        assert_eq!(
            closed,
            Closed {
                shown: Some("tab-2".to_string()),
                fresh: Some("tab-2".to_string()),
            }
        );
        assert_eq!(ids(&documents), vec!["tab-2"]);
        assert_eq!(documents.active_id(), Some("tab-2"));
        let fresh = documents.get("tab-2").unwrap();
        assert_eq!(fresh.file_path, None);
        assert_eq!(fresh.view_mode.as_deref(), Some("source"));
    }

    #[test]
    fn moving_a_document_puts_it_at_its_new_place() {
        let mut documents = documents_for(&[Some("/a.md"), Some("/b.md"), Some("/c.md")]);
        documents.move_to("tab-1", 2);
        assert_eq!(ids(&documents), vec!["tab-2", "tab-3", "tab-1"]);
        documents.move_to("tab-1", 0);
        assert_eq!(ids(&documents), vec!["tab-1", "tab-2", "tab-3"]);
        assert_eq!(documents.active_id(), Some("tab-3"));
    }

    #[test]
    fn tabs_are_labelled_by_file_name_and_untitled_without_a_file() {
        let documents = documents_for(&[Some("C:\\docs\\a.md"), Some("/home/b.md"), None]);
        let labels: Vec<String> = documents.all().iter().map(Documents::tab_label).collect();
        assert_eq!(labels, vec!["a.md", "b.md", "Untitled"]);
    }

    #[test]
    fn view_menu_labels_tell_files_with_one_name_apart() {
        let documents = documents_for(&[
            Some("/p/first/notes.md"),
            Some("/p/second/notes.md"),
            Some("/p/other.md"),
            None,
            Some("/a/x/docs/README.md"),
            Some("/b/x/docs/README.md"),
        ]);
        let labels: Vec<String> = documents
            .menu_labels()
            .into_iter()
            .map(|(_, label)| label)
            .collect();
        assert_eq!(
            labels,
            vec![
                "notes.md \u{2014} first",
                "notes.md \u{2014} second",
                "other.md",
                "Untitled",
                "README.md \u{2014} a/x/docs",
                "README.md \u{2014} b/x/docs",
            ]
        );
        let ids: Vec<String> = documents
            .menu_labels()
            .into_iter()
            .map(|(id, _)| id)
            .collect();
        assert_eq!(
            ids,
            vec!["tab-1", "tab-2", "tab-3", "tab-4", "tab-5", "tab-6"]
        );
    }

    #[test]
    fn session_entries_hold_each_document_with_a_file_in_tab_order() {
        let mut documents = documents_for(&[Some("/a.md"), None, Some("/b.md")]);
        documents.get_mut("tab-1").unwrap().position = json!({ "cursorPath": [0, 3] });
        documents.get_mut("tab-1").unwrap().last_used = 5;
        documents.get_mut("tab-3").unwrap().last_used = 9;
        assert_eq!(
            documents.session_entries(),
            vec![
                json!({
                    "filePath": "/a.md",
                    "active": false,
                    "lastUsed": 5,
                    "cursorOffset": 0,
                    "contentHash": 0,
                    "scrollTop": 0,
                    "cursorPath": [0, 3],
                }),
                json!({
                    "filePath": "/b.md",
                    "active": true,
                    "lastUsed": 9,
                    "cursorOffset": 0,
                    "contentHash": 0,
                    "scrollTop": 0,
                }),
            ]
        );
    }

    #[test]
    fn the_document_made_active_is_the_one_used_last() {
        let used = |documents: &Documents, tab_id: &str| documents.get(tab_id).unwrap().last_used;
        let mut documents = documents_for(&[Some("/a.md"), Some("/b.md"), Some("/c.md")]);
        assert!(used(&documents, "tab-2") > used(&documents, "tab-1"));
        assert!(used(&documents, "tab-3") > used(&documents, "tab-2"));

        documents.activate("tab-1");
        assert!(used(&documents, "tab-1") > used(&documents, "tab-3"));

        documents.close("tab-1");
        assert_eq!(documents.active_id(), Some("tab-2"));
        assert!(used(&documents, "tab-2") > used(&documents, "tab-3"));

        let window = documents.next_window();
        let behind = documents.add_behind(None, window);
        assert_eq!(used(&documents, &behind), 0);
    }

    #[test]
    fn the_entry_to_show_is_the_one_used_last() {
        let timed = [
            json!({ "filePath": "/a.md", "lastUsed": 3, "active": true }),
            json!({ "filePath": "/b.md", "lastUsed": 7 }),
            json!({ "filePath": "/c.md", "lastUsed": 5 }),
        ];
        assert_eq!(Documents::last_used_entry(&timed), 1);

        let untimed = [
            json!({ "filePath": "/a.md", "active": false }),
            json!({ "filePath": "/b.md", "active": false }),
            json!({ "filePath": "/c.md", "active": true }),
        ];
        assert_eq!(Documents::last_used_entry(&untimed), 2);

        let plain = [
            json!({ "filePath": "/a.md" }),
            json!({ "filePath": "/b.md" }),
        ];
        assert_eq!(Documents::last_used_entry(&plain), 0);
    }

    #[test]
    fn named_files_load_first_then_the_file_used_last_then_the_rest_in_tab_order() {
        let entries = [
            json!({ "filePath": "/a.md", "lastUsed": 3 }),
            json!({ "filePath": "/b.md", "lastUsed": 7 }),
            json!({ "filePath": "/c.md", "lastUsed": 5 }),
        ];
        let named =
            |paths: &[&str]| -> Vec<String> { paths.iter().map(|path| path.to_string()).collect() };
        assert_eq!(
            Documents::load_order(&entries, &[]),
            vec!["/b.md", "/a.md", "/c.md"]
        );
        assert_eq!(
            Documents::load_order(&entries, &named(&["/c.md"])),
            vec!["/c.md", "/b.md", "/a.md"]
        );
        assert_eq!(
            Documents::load_order(&entries, &named(&["/x.md"])),
            vec!["/x.md", "/b.md", "/a.md", "/c.md"]
        );
        assert_eq!(
            Documents::load_order(&[], &named(&["/x.md"])),
            vec!["/x.md"]
        );
        assert!(Documents::load_order(&[], &[]).is_empty());
    }

    #[test]
    fn a_restored_file_gets_a_document_behind_the_others_that_has_no_window_yet() {
        let mut documents = documents_for(&[None]);
        let entry = json!({ "filePath": "/a.md", "lastUsed": 4, "cursorPath": [1, 2] });
        assert_eq!(
            documents.add_unloaded(None, "/a.md", &entry),
            Some("tab-2".to_string())
        );
        assert_eq!(documents.add_unloaded(None, "/a.md", &entry), None);
        assert_eq!(
            documents.add_unloaded(None, "/b.md", &Value::Null),
            Some("tab-3".to_string())
        );
        assert_eq!(documents.active_id(), Some("tab-1"));
        assert_eq!(ids(&documents), vec!["tab-1", "tab-2", "tab-3"]);
        let document = documents.get("tab-2").unwrap();
        assert_eq!(document.file_path.as_deref(), Some("/a.md"));
        assert_eq!(document.window, "document-2");
        assert_eq!(document.last_used, 4);
        assert_eq!(document.position["cursorPath"], json!([1, 2]));
        assert_eq!(documents.session_entries()[0]["cursorPath"], json!([1, 2]));
        assert_eq!(documents.session_entries()[0]["lastUsed"], json!(4));
    }

    #[test]
    fn a_document_that_takes_the_window_of_another_keeps_its_own_place() {
        let mut documents = documents_for(&[None]);
        documents.add_unloaded(None, "/a.md", &Value::Null);
        documents.add_unloaded(None, "/b.md", &Value::Null);
        documents.take_window("tab-3", "tab-1");
        assert_eq!(ids(&documents), vec!["tab-2", "tab-3"]);
        assert_eq!(documents.get("tab-3").unwrap().window, "document-1");
        assert_eq!(documents.active_id(), None);
    }
}
