//! Backend-to-page messaging: events sent to the page, and script
//! evaluated in it.
//!
//! Tauri's JS `listen` registers asynchronously, so events and eval calls
//! made for a window before its bridge reports ready for its current page
//! are held here, under that window's label, and flushed, in order, once
//! it does. Each window has its own ready flag, which resets on every load
//! of its page. A window whose page does not load the bridge is not
//! registered here, and events and evals for it run at once. Each eval is
//! keyed by an id, counted across all windows; the page posts the resolved
//! value back and the matching pending call is resolved, and the calls of
//! a window that are still pending when its page unloads are rejected.

use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::Value;
use tauri::WebviewWindow;

/// Callback invoked with an eval's result (or an error).
type ReplyCallback = Box<dyn FnOnce(Result<Value, String>) + Send>;

/// Holds, per window label, the readiness flag and the buffered events and
/// evals, and the pending eval callbacks of every window, each with the
/// label of the window it was sent to.
pub struct WebContents {
    pages: HashMap<String, Page>,
    pending: HashMap<u64, (String, ReplyCallback)>,
    next_id: u64,
}

/// The readiness flag and the buffered events and evals of one window
/// whose page loads the bridge.
#[derive(Default)]
struct Page {
    ready: bool,
    queued_emits: Vec<(String, Value)>,
    queued_evals: Vec<(u64, String)>,
}

impl WebContents {
    /// Creates a web contents with no windows.
    pub fn new() -> Self {
        Self {
            pages: HashMap::new(),
            pending: HashMap::new(),
            next_id: 1,
        }
    }

    /// Registers a window whose page loads the bridge, not yet ready. A
    /// label that is registered already keeps its state.
    pub fn register(&mut self, label: &str) {
        self.pages.entry(label.to_string()).or_default();
    }

    /// Marks a window's bridge ready and returns that window's buffered
    /// emits and evals to run now, in the order they were requested.
    pub fn set_ready(&mut self, label: &str) -> (Vec<(String, Value)>, Vec<(u64, String)>) {
        let Some(page) = self.pages.get_mut(label) else {
            return (Vec::new(), Vec::new());
        };
        page.ready = true;
        (
            std::mem::take(&mut page.queued_emits),
            std::mem::take(&mut page.queued_evals),
        )
    }

    /// Whether a window's bridge has said it is ready for its current page.
    pub fn is_ready(&self, label: &str) -> bool {
        self.pages.get(label).is_some_and(|page| page.ready)
    }

    /// Emits an event to a window now when it is ready or has no bridge,
    /// or queues it until the window is ready.
    pub fn send(&mut self, label: &str, event: &str, payload: Value) -> Option<(String, Value)> {
        match self.pages.get_mut(label) {
            Some(page) if !page.ready => {
                page.queued_emits.push((event.to_string(), payload));
                None
            }
            _ => Some((event.to_string(), payload)),
        }
    }

    /// Registers a pending eval for a window, returning its id and, when
    /// the window is ready or has no bridge, the code to evaluate now.
    pub fn eval(
        &mut self,
        label: &str,
        code: &str,
        callback: ReplyCallback,
    ) -> (u64, Option<(u64, String)>) {
        let id = self.next_id;
        self.next_id += 1;
        self.pending.insert(id, (label.to_string(), callback));
        match self.pages.get_mut(label) {
            Some(page) if !page.ready => {
                page.queued_evals.push((id, code.to_string()));
                (id, None)
            }
            _ => (id, Some((id, code.to_string()))),
        }
    }

    /// Resolves a pending eval by id.
    pub fn resolve(&mut self, id: u64, result: Result<Value, String>) {
        if let Some((_, callback)) = self.pending.remove(&id) {
            callback(result);
        }
    }

    /// Rejects a window's pending evals and clears its queues when its
    /// page unloads.
    pub fn on_unload(&mut self, label: &str) {
        if let Some(page) = self.pages.get_mut(label) {
            page.ready = false;
            page.queued_emits.clear();
            page.queued_evals.clear();
        }
        let ids: Vec<u64> = self
            .pending
            .iter()
            .filter(|(_, (window, _))| window == label)
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            if let Some((_, callback)) = self.pending.remove(&id) {
                callback(Err("page unloaded".to_string()));
            }
        }
    }
}

/// JSON-encodes a string for safe embedding in evaluated code.
pub fn js_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

/// Wraps code so the page evaluates it, awaits its value and posts the
/// outcome back through the `web_contents_reply` command under `id`.
pub fn wrap_eval(id: u64, code: &str) -> String {
    format!(
        "(async () => {{ const reply = (result) => window.__TAURI_INTERNALS__.invoke(\"web_contents_reply\", {{ id: {id}, result }}); try {{ const value = await ({code}); reply({{ ok: true, value: value === undefined ? null : value }}); }} catch (error) {{ reply({{ ok: false, error: String(error) }}); }} }})();"
    )
}

/// Evaluates code in the window's page and waits for its resolved value;
/// the call is held until that window's bridge is ready, or runs at once
/// in a window without the bridge, and is rejected if that window's page
/// unloads first. It blocks the calling
/// thread, so it must not run on the main thread, which delivers the
/// page's reply.
pub fn execute_javascript(
    window: &WebviewWindow,
    state: &Mutex<WebContents>,
    code: &str,
) -> Result<Value, String> {
    execute_javascript_within(window, state, code, None)
}

/// Evaluates code in the page as `execute_javascript` does, waiting for
/// its value at most `limit`, when given, and failing when the page has
/// not answered by then.
pub fn execute_javascript_within(
    window: &WebviewWindow,
    state: &Mutex<WebContents>,
    code: &str,
    limit: Option<std::time::Duration>,
) -> Result<Value, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let callback: ReplyCallback = Box::new(move |result| {
        let _ = sender.send(result);
    });
    let (_id, now) = state
        .lock()
        .expect("web contents lock")
        .eval(window.label(), code, callback);
    if let Some((id, code)) = now {
        if let Err(error) = window.eval(wrap_eval(id, &code)) {
            state
                .lock()
                .expect("web contents lock")
                .resolve(id, Err(error.to_string()));
        }
    }
    match limit {
        Some(limit) => receiver.recv_timeout(limit).unwrap_or_else(|error| {
            Err(match error {
                std::sync::mpsc::RecvTimeoutError::Timeout => "page did not answer".to_string(),
                std::sync::mpsc::RecvTimeoutError::Disconnected => "page unloaded".to_string(),
            })
        }),
        None => receiver
            .recv()
            .unwrap_or_else(|_| Err("page unloaded".to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::mpsc;

    fn recorder() -> (ReplyCallback, mpsc::Receiver<Result<Value, String>>) {
        let (tx, rx) = mpsc::channel();
        let callback: ReplyCallback = Box::new(move |result| {
            let _ = tx.send(result);
        });
        (callback, rx)
    }

    #[test]
    fn holds_messages_and_calls_until_ready_and_flushes_in_order() {
        let mut wc = WebContents::new();
        wc.register("main");
        assert!(
            wc.send("main", "menu:action", json!({ "action": "first" }))
                .is_none()
        );
        let (cb, _rx) = recorder();
        let (_id, now) = wc.eval("main", "code-a", cb);
        assert!(now.is_none());
        assert!(
            wc.send("main", "menu:action", json!({ "action": "second" }))
                .is_none()
        );

        let (emits, evals) = wc.set_ready("main");
        assert_eq!(emits[0].1["action"], "first");
        assert_eq!(emits[1].1["action"], "second");
        assert_eq!(evals.len(), 1);
        assert_eq!(evals[0].1, "code-a");

        // Once ready, a send is returned immediately rather than queued.
        assert!(
            wc.send("main", "menu:action", json!({ "action": "third" }))
                .is_some()
        );
    }

    #[test]
    fn resolves_replies_by_id() {
        let mut wc = WebContents::new();
        wc.register("main");
        wc.set_ready("main");
        let (cb1, rx1) = recorder();
        let (cb2, rx2) = recorder();
        let (id1, _) = wc.eval("main", "a", cb1);
        let (id2, _) = wc.eval("main", "b", cb2);
        assert_ne!(id1, id2);
        wc.resolve(id2, Ok(json!("two")));
        wc.resolve(id1, Ok(json!("one")));
        assert_eq!(rx1.recv().unwrap(), Ok(json!("one")));
        assert_eq!(rx2.recv().unwrap(), Ok(json!("two")));
    }

    #[test]
    fn rejects_pending_calls_on_unload() {
        let mut wc = WebContents::new();
        wc.register("main");
        wc.set_ready("main");
        let (cb, rx) = recorder();
        wc.eval("main", "a", cb);
        wc.on_unload("main");
        assert!(rx.recv().unwrap().is_err());
    }

    #[test]
    fn holds_one_windows_messages_while_another_window_is_ready() {
        let mut wc = WebContents::new();
        wc.register("first");
        wc.register("second");
        wc.set_ready("first");
        assert!(
            wc.send("second", "menu:action", json!({ "action": "held" }))
                .is_none()
        );
        let (cb, _rx) = recorder();
        let (_id, now) = wc.eval("second", "code-held", cb);
        assert!(now.is_none());
        assert!(
            wc.send("first", "menu:action", json!({ "action": "sent" }))
                .is_some()
        );
    }

    #[test]
    fn readying_one_window_flushes_only_its_own_queue() {
        let mut wc = WebContents::new();
        wc.register("first");
        wc.register("second");
        wc.send("first", "menu:action", json!({ "action": "for-first" }));
        wc.send("second", "menu:action", json!({ "action": "for-second" }));
        let (cb1, _rx1) = recorder();
        let (cb2, _rx2) = recorder();
        wc.eval("first", "code-first", cb1);
        wc.eval("second", "code-second", cb2);

        let (emits, evals) = wc.set_ready("first");
        assert_eq!(emits.len(), 1);
        assert_eq!(emits[0].1["action"], "for-first");
        assert_eq!(evals.len(), 1);
        assert_eq!(evals[0].1, "code-first");

        let (emits, evals) = wc.set_ready("second");
        assert_eq!(emits.len(), 1);
        assert_eq!(emits[0].1["action"], "for-second");
        assert_eq!(evals.len(), 1);
        assert_eq!(evals[0].1, "code-second");
    }

    #[test]
    fn unloading_one_window_rejects_only_its_own_pending_calls() {
        let mut wc = WebContents::new();
        wc.register("first");
        wc.register("second");
        wc.set_ready("first");
        wc.set_ready("second");
        let (cb1, rx1) = recorder();
        let (cb2, rx2) = recorder();
        wc.eval("first", "a", cb1);
        let (id2, _) = wc.eval("second", "b", cb2);

        wc.on_unload("first");
        assert!(rx1.recv().unwrap().is_err());
        assert!(rx2.try_recv().is_err());

        wc.resolve(id2, Ok(json!("two")));
        assert_eq!(rx2.recv().unwrap(), Ok(json!("two")));
        assert!(
            wc.send("second", "menu:action", json!({ "action": "sent" }))
                .is_some()
        );
    }

    #[test]
    fn a_window_without_a_bridge_evaluates_at_once() {
        let mut wc = WebContents::new();
        wc.register("first");
        let (cb, _rx) = recorder();
        let (id, now) = wc.eval("no-bridge", "code", cb);
        assert_eq!(now, Some((id, "code".to_string())));
        let (emits, evals) = wc.set_ready("first");
        assert!(emits.is_empty());
        assert!(evals.is_empty());
    }

    #[test]
    fn json_encodes_strings_for_eval() {
        assert_eq!(js_string("plain"), "\"plain\"");
        assert_eq!(js_string("a\"b"), "\"a\\\"b\"");
        assert_eq!(js_string("line\nbreak"), "\"line\\nbreak\"");
    }
}
