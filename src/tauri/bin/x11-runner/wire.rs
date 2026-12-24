//! What the runner and the test app's own answers to it share: where the
//! app listens for the runner, and how commands and answers are written,
//! one JSON line each.

use serde_json::{Value, json};
use std::io::{BufRead, Write};
use std::path::PathBuf;

/// The socket the test app with a process id listens on for the runner's
/// questions: in the user's runtime directory, or in the temporary
/// directory when there is none.
pub fn app_socket_path(pid: u32) -> PathBuf {
    std::env::var_os("XDG_RUNTIME_DIR")
        .map_or_else(std::env::temp_dir, PathBuf::from)
        .join(format!("markdown-editor-test-{pid}.sock"))
}

/// Runs the commands that arrive on `input` until it ends, each a line
/// holding the JSON array of one command's words, and answers each with a
/// line on `output`: `{"ok": answer}`, or `{"error": message}`.
pub fn serve(
    input: impl BufRead,
    mut output: impl Write,
    mut run: impl FnMut(&[String]) -> Result<Value, String>,
) -> std::io::Result<()> {
    for line in input.lines() {
        let line = line?;
        let answer = match serde_json::from_str::<Vec<String>>(&line) {
            Ok(args) => match run(&args) {
                Ok(answer) => json!({ "ok": answer }),
                Err(message) => json!({ "error": message }),
            },
            Err(error) => json!({ "error": format!("{line:?} is not a command: {error}") }),
        };
        writeln!(output, "{answer}")?;
        output.flush()?;
    }
    Ok(())
}
