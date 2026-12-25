//! The scripts of the open documents: which of a document's scripts may run.
//!
//! A document names its scripts with `<script src>`, and none of them runs
//! unless the user allowed it for that document. A choice for the document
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

/// What the user chose for a script of a document.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    Never,
    DenyOnce,
    AllowOnce,
    Always,
}

impl Choice {
    /// The choice with a name the page uses.
    pub fn named(name: &str) -> Option<Self> {
        match name {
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

/// The choices made for this time, by document and script, and how many
/// scripts each document's page last said its document has, by tab id.
#[derive(Default)]
pub struct Scripts {
    session: HashMap<(String, String), bool>,
    counts: HashMap<String, usize>,
}

/// The managed scripts state.
pub type ScriptsState = Mutex<Scripts>;

impl Scripts {
    /// What was chosen for a script of a document: the choice for this
    /// time when there is one, and otherwise the choice kept for the
    /// document, given as whether it allows the script.
    pub fn choice(&self, document: &str, src: &str, kept: Option<bool>) -> Option<Choice> {
        let for_now = self
            .session
            .get(&(document.to_string(), src.to_string()))
            .map(|allowed| {
                if *allowed {
                    Choice::AllowOnce
                } else {
                    Choice::DenyOnce
                }
            });
        for_now.or(kept.map(|allowed| {
            if allowed {
                Choice::Always
            } else {
                Choice::Never
            }
        }))
    }

    /// Takes a choice for a script of a document: one for this time is kept
    /// here, and one for the document replaces any for this time. Returns
    /// what the settings database is to keep for the script: whether it is
    /// allowed, or nothing.
    pub fn decide(&mut self, document: &str, src: &str, choice: Choice) -> Option<bool> {
        let key = (document.to_string(), src.to_string());
        if choice.kept() {
            self.session.remove(&key);
            Some(choice.allows())
        } else {
            self.session.insert(key, choice.allows());
            None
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
fn document_of(app: &AppHandle, window: &WebviewWindow) -> Option<(String, String, bool)> {
    let tab_id = crate::documents::tab_of_window(app, window.label())?;
    Some(match crate::documents::file_path_of(app, &tab_id) {
        Some(path) => (tab_id, path, true),
        None => (tab_id.clone(), tab_id, false),
    })
}

/// `scripts_permissions`: the calling window's page gives the `src` of each
/// script its document has. Returns whether the settings allow scripts,
/// whether a choice can be kept for the document, and what was chosen for
/// each script, in order, or null for none.
#[tauri::command]
pub fn scripts_permissions(scripts: Vec<String>, window: WebviewWindow, app: AppHandle) -> Value {
    let allowed = allowed(&app);
    let Some((tab_id, document, can_keep)) = document_of(&app, &window) else {
        return json!({ "allowed": allowed, "canKeep": false, "choices": [] });
    };
    let choices: Vec<Value> = {
        let settings = app.state::<crate::ipc_handler::Settings>();
        let manager = settings.lock().expect("settings lock");
        let state = app.state::<ScriptsState>();
        let mut held = state.lock().expect("scripts lock");
        held.counts.insert(tab_id, scripts.len());
        scripts
            .iter()
            .map(|src| {
                let kept = manager.script_permission(&document, src);
                match held.choice(&document, src, kept) {
                    Some(choice) => json!(choice.name()),
                    None => Value::Null,
                }
            })
            .collect()
    };
    show_in_top_row(&app);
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
    let Some((_, document, can_keep)) = document_of(&app, &window) else {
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
/// scripts, to be clicked while the active document has scripts.
pub fn show_in_top_row(app: &AppHandle) {
    let has_scripts = crate::documents::active_tab(app).is_some_and(|tab_id| {
        let state = app.state::<ScriptsState>();
        let held = state.lock().expect("scripts lock");
        held.counts.get(&tab_id).is_some_and(|count| *count > 0)
    });
    crate::app_bars::set_scripts(app, allowed(app), has_scripts);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_script_nothing_was_chosen_for_has_no_choice() {
        let scripts = Scripts::default();
        assert_eq!(scripts.choice("/a.md", "x.js", None), None);
    }

    #[test]
    fn a_choice_kept_for_the_document_is_always_or_never() {
        let scripts = Scripts::default();
        assert_eq!(
            scripts.choice("/a.md", "x.js", Some(true)),
            Some(Choice::Always)
        );
        assert_eq!(
            scripts.choice("/a.md", "x.js", Some(false)),
            Some(Choice::Never)
        );
    }

    #[test]
    fn a_choice_for_this_time_is_held_and_nothing_is_kept_for_it() {
        let mut scripts = Scripts::default();
        assert_eq!(scripts.decide("/a.md", "x.js", Choice::AllowOnce), None);
        assert_eq!(
            scripts.choice("/a.md", "x.js", None),
            Some(Choice::AllowOnce)
        );
        assert_eq!(scripts.decide("/a.md", "y.js", Choice::DenyOnce), None);
        assert_eq!(
            scripts.choice("/a.md", "y.js", None),
            Some(Choice::DenyOnce)
        );
    }

    #[test]
    fn a_choice_for_this_time_is_for_one_script_of_one_document() {
        let mut scripts = Scripts::default();
        scripts.decide("/a.md", "x.js", Choice::AllowOnce);
        assert_eq!(scripts.choice("/a.md", "other.js", None), None);
        assert_eq!(scripts.choice("/b.md", "x.js", None), None);
    }

    #[test]
    fn a_choice_for_this_time_goes_before_the_one_kept() {
        let mut scripts = Scripts::default();
        scripts.decide("/a.md", "x.js", Choice::DenyOnce);
        assert_eq!(
            scripts.choice("/a.md", "x.js", Some(true)),
            Some(Choice::DenyOnce)
        );
    }

    #[test]
    fn a_choice_for_the_document_is_kept_and_replaces_the_one_for_this_time() {
        let mut scripts = Scripts::default();
        scripts.decide("/a.md", "x.js", Choice::DenyOnce);
        assert_eq!(scripts.decide("/a.md", "x.js", Choice::Always), Some(true));
        assert_eq!(
            scripts.choice("/a.md", "x.js", Some(true)),
            Some(Choice::Always)
        );
        assert_eq!(scripts.decide("/a.md", "x.js", Choice::Never), Some(false));
    }

    #[test]
    fn choices_have_the_names_the_page_uses() {
        for choice in [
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
