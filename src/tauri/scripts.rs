//! The scripts of the open documents: which of a document's scripts may run.
//!
//! A document names its scripts with `<script src>`. Each of them follows
//! the app's scripts setting unless the user chose otherwise for it, for
//! that document. A choice for the document
//! ("always" or "never") is kept in the settings database, under the
//! document's file path; a choice for this time is kept here, until the app
//! closes. A document's page gives the scripts it holds and asks what was
//! chosen for each with `scripts_permissions`, and gives a choice the user
//! made with `scripts_decide`. A page in which a script ran that is not
//! allowed any more asks for a new page with `scripts_scrub`. The
//! `allowScripts` setting turns all of it off: nothing runs, and the top
//! row has no Allow Scripts button.

use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, WebviewWindow};

/// The key of the setting that allows scripts.
pub const SETTING: &str = "allowScripts";

/// What the user chose for a script of a document. `Global`, which is what
/// a script has while nothing else was chosen for it, follows the app's
/// scripts setting.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    Global,
    Never,
    DenyOnce,
    AllowOnce,
    Always,
}

impl Choice {
    /// The choice with a name the page uses.
    pub fn named(name: &str) -> Option<Self> {
        match name {
            "global" => Some(Choice::Global),
            "never" => Some(Choice::Never),
            "deny-once" => Some(Choice::DenyOnce),
            "allow-once" => Some(Choice::AllowOnce),
            "always" => Some(Choice::Always),
            _ => None,
        }
    }

    /// The name the page uses for the choice.
    pub fn name(self) -> &'static str {
        match self {
            Choice::Global => "global",
            Choice::Never => "never",
            Choice::DenyOnce => "deny-once",
            Choice::AllowOnce => "allow-once",
            Choice::Always => "always",
        }
    }

    /// Whether the choice lets the script run.
    fn allows(self) -> bool {
        matches!(self, Choice::AllowOnce | Choice::Always)
    }

    /// Whether the choice is kept for the document, rather than for this
    /// time.
    fn kept(self) -> bool {
        matches!(self, Choice::Never | Choice::Always)
    }
}

/// The choices made for this time, by document and script.
#[derive(Default)]
pub struct Scripts {
    session: HashMap<(String, String), bool>,
}

/// The managed scripts state.
pub type ScriptsState = Mutex<Scripts>;

impl Scripts {
    /// What was chosen for a script of a document: the choice for this
    /// time when there is one, otherwise the choice kept for the document,
    /// given as whether it allows the script, and otherwise to follow the
    /// app's scripts setting.
    pub fn choice(&self, document: &str, src: &str, kept: Option<bool>) -> Choice {
        match self.session.get(&(document.to_string(), src.to_string())) {
            Some(true) => Choice::AllowOnce,
            Some(false) => Choice::DenyOnce,
            None => match kept {
                Some(true) => Choice::Always,
                Some(false) => Choice::Never,
                None => Choice::Global,
            },
        }
    }

    /// Takes a choice for a script of a document: one for this time is kept
    /// here, one for the document replaces any for this time, and following
    /// the app's scripts setting leaves nothing chosen for the script.
    /// Returns what the settings database is to keep for the script:
    /// whether it is allowed, or nothing.
    pub fn decide(&mut self, document: &str, src: &str, choice: Choice) -> Option<bool> {
        let key = (document.to_string(), src.to_string());
        match choice {
            Choice::Global => {
                self.session.remove(&key);
                None
            }
            Choice::Never | Choice::Always => {
                self.session.remove(&key);
                Some(choice.allows())
            }
            Choice::DenyOnce | Choice::AllowOnce => {
                self.session.insert(key, choice.allows());
                None
            }
        }
    }
}

/// Whether the app's settings allow scripts: unless the setting is off.
pub fn allowed(app: &AppHandle) -> bool {
    let settings = app.state::<crate::ipc_handler::Settings>();
    let manager = settings.lock().expect("settings lock");
    manager.get(SETTING) != Some(Value::Bool(false))
}

/// What a window's document is known by, and whether a choice can be kept
/// for it: its file path, or its tab id while it has no file.
fn document_of(app: &AppHandle, window: &WebviewWindow) -> Option<(String, bool)> {
    let tab_id = crate::documents::tab_of_window(app, window.label())?;
    Some(match crate::documents::file_path_of(app, &tab_id) {
        Some(path) => (path, true),
        None => (tab_id, false),
    })
}

/// `scripts_permissions`: the calling window's page gives the `src` of each
/// script its document has. Returns whether the settings allow scripts,
/// whether a choice can be kept for the document, and what was chosen for
/// each script, in order.
#[tauri::command]
pub fn scripts_permissions(scripts: Vec<String>, window: WebviewWindow, app: AppHandle) -> Value {
    let allowed = allowed(&app);
    let Some((document, can_keep)) = document_of(&app, &window) else {
        return json!({ "allowed": allowed, "canKeep": false, "choices": [] });
    };
    let choices: Vec<Value> = {
        let settings = app.state::<crate::ipc_handler::Settings>();
        let manager = settings.lock().expect("settings lock");
        let state = app.state::<ScriptsState>();
        let held = state.lock().expect("scripts lock");
        scripts
            .iter()
            .map(|src| {
                let kept = manager.script_permission(&document, src);
                json!(held.choice(&document, src, kept).name())
            })
            .collect()
    };
    json!({ "allowed": allowed, "canKeep": can_keep, "choices": choices })
}

/// `scripts_decide`: the user's choice for a script of the calling window's
/// document. A choice for the document is not taken for a document without
/// a file. Returns whether it was taken.
#[tauri::command]
pub fn scripts_decide(src: String, choice: String, window: WebviewWindow, app: AppHandle) -> bool {
    let Some(choice) = Choice::named(&choice) else {
        return false;
    };
    let Some((document, can_keep)) = document_of(&app, &window) else {
        return false;
    };
    if choice.kept() && !can_keep {
        return false;
    }
    let kept = app
        .state::<ScriptsState>()
        .lock()
        .expect("scripts lock")
        .decide(&document, &src, choice);
    let settings = app.state::<crate::ipc_handler::Settings>();
    let manager = settings.lock().expect("settings lock");
    manager.set_script_permission(&document, &src, kept);
    true
}

/// `scripts_scrub`: a script that ran in the calling window's page is not
/// allowed any more. A script that has run cannot be taken out of a page,
/// so the document gets a new page, with the document in it as it is.
#[tauri::command]
pub fn scripts_scrub(window: WebviewWindow, app: AppHandle) {
    if let Some(tab_id) = crate::documents::tab_of_window(&app, window.label()) {
        crate::documents::run(&app, crate::documents::Operation::Scrub(tab_id));
    }
}

/// Has the top row hold the Allow Scripts button while the settings allow
/// scripts.
pub fn show_in_top_row(app: &AppHandle) {
    crate::app_bars::set_scripts(app, allowed(app));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_script_nothing_was_chosen_for_follows_the_scripts_setting() {
        let scripts = Scripts::default();
        assert_eq!(scripts.choice("/a.md", "x.js", None), Choice::Global);
    }

    #[test]
    fn a_choice_kept_for_the_document_is_always_or_never() {
        let scripts = Scripts::default();
        assert_eq!(scripts.choice("/a.md", "x.js", Some(true)), Choice::Always);
        assert_eq!(scripts.choice("/a.md", "x.js", Some(false)), Choice::Never);
    }

    #[test]
    fn a_choice_for_this_time_is_held_and_nothing_is_kept_for_it() {
        let mut scripts = Scripts::default();
        assert_eq!(scripts.decide("/a.md", "x.js", Choice::AllowOnce), None);
        assert_eq!(scripts.choice("/a.md", "x.js", None), Choice::AllowOnce);
        assert_eq!(scripts.decide("/a.md", "y.js", Choice::DenyOnce), None);
        assert_eq!(scripts.choice("/a.md", "y.js", None), Choice::DenyOnce);
    }

    #[test]
    fn a_choice_for_this_time_is_for_one_script_of_one_document() {
        let mut scripts = Scripts::default();
        scripts.decide("/a.md", "x.js", Choice::AllowOnce);
        assert_eq!(scripts.choice("/a.md", "other.js", None), Choice::Global);
        assert_eq!(scripts.choice("/b.md", "x.js", None), Choice::Global);
    }

    #[test]
    fn a_choice_for_this_time_goes_before_the_one_kept() {
        let mut scripts = Scripts::default();
        scripts.decide("/a.md", "x.js", Choice::DenyOnce);
        assert_eq!(
            scripts.choice("/a.md", "x.js", Some(true)),
            Choice::DenyOnce
        );
    }

    #[test]
    fn a_choice_for_the_document_is_kept_and_replaces_the_one_for_this_time() {
        let mut scripts = Scripts::default();
        scripts.decide("/a.md", "x.js", Choice::DenyOnce);
        assert_eq!(scripts.decide("/a.md", "x.js", Choice::Always), Some(true));
        assert_eq!(scripts.choice("/a.md", "x.js", Some(true)), Choice::Always);
        assert_eq!(scripts.decide("/a.md", "x.js", Choice::Never), Some(false));
    }

    #[test]
    fn following_the_scripts_setting_leaves_nothing_chosen_for_the_script() {
        let mut scripts = Scripts::default();
        scripts.decide("/a.md", "x.js", Choice::AllowOnce);
        assert_eq!(scripts.decide("/a.md", "x.js", Choice::Global), None);
        assert_eq!(scripts.choice("/a.md", "x.js", None), Choice::Global);
    }

    #[test]
    fn choices_have_the_names_the_page_uses() {
        for choice in [
            Choice::Global,
            Choice::Never,
            Choice::DenyOnce,
            Choice::AllowOnce,
            Choice::Always,
        ] {
            assert_eq!(Choice::named(choice.name()), Some(choice));
        }
        assert_eq!(Choice::named("sometimes"), None);
    }
}
