//! File operations: the recent
//! files list (dedup, move-to-front, capped at ten), Save As extension
//! handling that pins Node's `path.extname`, lossy UTF-8 reads that keep a
//! byte order mark, the HTML export file name, and the watch on the open
//! files. The watch goes through `notify`, with the platform's own file
//! change notification, and tells the page of each open file whose
//! content on disk is no longer what the app last read or wrote; the
//! app's saves write through `write`, so they are not taken for changes
//! made outside the app. The dialogs, and the other reads and writes,
//! live in the commands.

use notify::event::{AccessKind, AccessMode, EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Maximum number of recent files to remember.
pub const MAX_RECENT_FILES: usize = 10;

/// The backend file state: the open document path, whether it has
/// unsaved changes, and the recent files list.
pub struct FileManager {
    pub current_file_path: Option<String>,
    pub has_unsaved_changes: bool,
    pub recent_files: Vec<String>,
}

impl FileManager {
    /// Creates a file manager seeded with a recent files list.
    pub fn new(recent_files: Vec<String>) -> Self {
        Self {
            current_file_path: None,
            has_unsaved_changes: false,
            recent_files,
        }
    }
}

/// Adds a path to the recent files list: removes any existing entry,
/// prepends it, and trims the list to MAX_RECENT_FILES.
pub fn add_recent(recent: &mut Vec<String>, path: &str) {
    recent.retain(|existing| existing != path);
    recent.insert(0, path.to_string());
    recent.truncate(MAX_RECENT_FILES);
}

/// Removes a path from the recent files list.
pub fn remove_recent(recent: &mut Vec<String>, path: &str) {
    recent.retain(|existing| existing != path);
}

/// Node's `path.extname` for the last path segment: the extension from the
/// last dot, but empty when the only dot is the first character (a
/// dot-file) or there is no dot.
pub fn node_extname(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    match base.rfind('.') {
        Some(0) | None => String::new(),
        Some(index) => base[index..].to_string(),
    }
}

/// The Save As target: appends `.md` when the path has no extension.
pub fn save_as_path(path: &str) -> String {
    if node_extname(path).is_empty() {
        format!("{path}.md")
    } else {
        path.to_string()
    }
}

/// Reads bytes as UTF-8 the way Node's `utf-8` did: invalid sequences
/// become U+FFFD and a byte order mark is kept.
pub fn read_utf8_lossy(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// The exported HTML file path: `<name>.html` next to the document.
pub fn export_html_path(current: &Path) -> PathBuf {
    let dir = current.parent().unwrap_or_else(|| Path::new(""));
    let stem = current.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    dir.join(format!("{stem}.html"))
}

/// The watcher, and for each watched file a hash of the content the app
/// last read or wrote.
pub struct FileWatcher {
    watcher: Option<RecommendedWatcher>,
    known: HashMap<PathBuf, u64>,
}

/// The managed file watcher.
pub type FileWatcherState = std::sync::Mutex<FileWatcher>;

/// Starts the watcher, and the thread that checks the watched files on
/// each of its events.
pub fn start_watcher(app: &AppHandle) {
    let (sender, events) = std::sync::mpsc::channel();
    let watcher = notify::recommended_watcher(sender).ok();
    app.manage(FileWatcherState::new(FileWatcher {
        watcher,
        known: HashMap::new(),
    }));
    let app = app.clone();
    std::thread::spawn(move || {
        for event in events.into_iter().flatten() {
            if can_change_content(&event.kind) {
                check_watched_files(&app, &event.kind);
            }
        }
    });
}

/// Watches the files at these paths, and no others. A file not watched
/// before is taken as it is on disk now.
pub fn watch_files(app: &AppHandle, paths: &[String]) {
    let wanted: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    let state = app.state::<FileWatcherState>();
    let mut state = state.lock().expect("file watcher lock");
    let FileWatcher { watcher, known } = &mut *state;
    let Some(watcher) = watcher.as_mut() else {
        return;
    };
    known.retain(|path, _| {
        let keep = wanted.contains(path);
        if !keep {
            let _ = watcher.unwatch(path);
        }
        keep
    });
    for path in wanted {
        if known.contains_key(&path) {
            continue;
        }
        let Some(hash) = content_hash(&path) else {
            continue;
        };
        if watcher.watch(&path, RecursiveMode::NonRecursive).is_ok() {
            known.insert(path, hash);
        }
    }
}

/// Writes a file as the app saves it. A check of the watched files waits
/// for the write to finish, and a watched file takes the written content
/// as what the app last wrote.
pub fn write(app: &AppHandle, path: &str, content: &str) -> std::io::Result<()> {
    let state = app.state::<FileWatcherState>();
    let mut state = state.lock().expect("file watcher lock");
    std::fs::write(path, content)?;
    let path = std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    if let Some(known) = state.known.get_mut(&path) {
        *known = hash(content.as_bytes());
    }
    Ok(())
}

/// Whether an event can come with a change to a file's content: any event
/// but an access other than closing a file written to, and a change to
/// metadata alone.
fn can_change_content(kind: &EventKind) -> bool {
    match kind {
        EventKind::Access(AccessKind::Close(AccessMode::Write)) => true,
        EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_)) => false,
        _ => true,
    }
}

/// Whether an event can leave another file at a watched path: a file
/// created, removed or renamed.
fn can_replace_file(kind: &EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    )
}

/// Checks the watched files after an event: watches the file at each
/// watched path again when the event can have replaced it, and tells the
/// page of each watched file whose content is not what the app last read
/// or wrote, which it then takes as read.
fn check_watched_files(app: &AppHandle, kind: &EventKind) {
    let changed: Vec<String> = {
        let state = app.state::<FileWatcherState>();
        let mut state = state.lock().expect("file watcher lock");
        let FileWatcher { watcher, known } = &mut *state;
        let mut changed = Vec::new();
        for (path, hash) in known.iter_mut() {
            if can_replace_file(kind)
                && let Some(watcher) = watcher.as_mut()
            {
                watch_again(watcher, path);
            }
            if let Some(now) = content_hash(path)
                && now != *hash
            {
                *hash = now;
                changed.push(path.to_string_lossy().into_owned());
            }
        }
        changed
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let web_contents = app.state::<crate::ipc_handler::WebContentsState>();
    for file_path in changed {
        crate::ipc_handler::emit_menu_action(
            &window,
            web_contents.inner(),
            "file:changed",
            vec![json!({ "filePath": file_path })],
        );
    }
}

/// Watches the file at a path again when there is one, so that a file
/// that took the place of the watched one is watched instead.
fn watch_again(watcher: &mut RecommendedWatcher, path: &Path) {
    if path.exists() {
        let _ = watcher.unwatch(path);
        let _ = watcher.watch(path, RecursiveMode::NonRecursive);
    }
}

/// A hash of a file's content, or None when it cannot be read.
fn content_hash(path: &Path) -> Option<u64> {
    std::fs::read(path).ok().map(|bytes| hash(&bytes))
}

/// A hash of some bytes.
fn hash(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_moves_to_front_and_caps_recent_files() {
        let mut recent = Vec::new();
        add_recent(&mut recent, "a");
        add_recent(&mut recent, "b");
        assert_eq!(recent, vec!["b", "a"]);

        // Re-adding moves to the front without duplicating.
        add_recent(&mut recent, "a");
        assert_eq!(recent, vec!["a", "b"]);

        // The list is capped at ten, dropping the oldest.
        for i in 0..12 {
            add_recent(&mut recent, &format!("f{i}"));
        }
        assert_eq!(recent.len(), MAX_RECENT_FILES);
        assert_eq!(recent[0], "f11");
    }

    #[test]
    fn removes_a_recent_file() {
        let mut recent = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        remove_recent(&mut recent, "b");
        assert_eq!(recent, vec!["a", "c"]);
    }

    #[test]
    fn pins_node_extname() {
        assert_eq!(node_extname("name.md"), ".md");
        assert_eq!(node_extname("name"), "");
        assert_eq!(node_extname("name."), ".");
        assert_eq!(node_extname(".name"), "");
        assert_eq!(node_extname("dir/doc.markdown"), ".markdown");
    }

    #[test]
    fn appends_md_only_when_there_is_no_extension() {
        assert_eq!(save_as_path("doc"), "doc.md");
        assert_eq!(save_as_path(".name"), ".name.md");
        assert_eq!(save_as_path("doc.md"), "doc.md");
        assert_eq!(save_as_path("name."), "name.");
    }

    #[test]
    fn reads_utf8_with_replacement_and_keeps_the_bom() {
        let replaced = read_utf8_lossy(&[b'a', 0xff, b'b']);
        assert!(replaced.contains('\u{FFFD}'));
        assert!(replaced.starts_with('a'));

        let with_bom = read_utf8_lossy(&[0xEF, 0xBB, 0xBF, b'h', b'i']);
        assert!(with_bom.starts_with('\u{FEFF}'));
        assert!(with_bom.ends_with("hi"));
    }

    #[test]
    fn builds_export_paths() {
        let current = PathBuf::from("docs").join("report.md");
        assert_eq!(
            export_html_path(&current),
            PathBuf::from("docs").join("report.html")
        );
    }
}
