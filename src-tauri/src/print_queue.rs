//! Command line parsing and the queue behind batch printing from Explorer.
//!
//! Explorer's "Print" verb (`--print "%1"`; MultiSelectModel=Document in the
//! MSIX manifest, Player in the registry of the portable/installer build)
//! starts one process per selected file. The single-instance plugin forwards
//! the command line of every later process to the first one (see
//! `app_windows`): files to print join the running print session, or start a
//! new one in a print window, which prints them one after another, then closes.

use std::collections::VecDeque;
use std::path::Path;

#[derive(Debug, Default, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupArgs {
    /// Files to open in tabs (normal mode).
    pub open_files: Vec<String>,
    pub should_print: bool,
    /// Files to print (`--print a.pdf b.pdf …`).
    pub print_files: Vec<String>,
}

/// Parses the arguments after the executable name.
pub fn parse_args<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> StartupArgs {
    let mut out = StartupArgs::default();
    for arg in args {
        if arg == "--print" {
            out.should_print = true;
        } else if !arg.starts_with("--") && !arg.trim().is_empty() {
            out.print_files.push(absolute(&arg, cwd));
        }
    }
    if !out.should_print {
        out.open_files = std::mem::take(&mut out.print_files);
    }
    out
}

fn absolute(arg: &str, cwd: &Path) -> String {
    let p = Path::new(arg);
    if p.is_absolute() || cwd.as_os_str().is_empty() {
        arg.to_string()
    } else {
        cwd.join(p).to_string_lossy().into_owned()
    }
}

#[derive(Debug, Default)]
pub struct PrintQueue {
    pending: VecDeque<String>,
    /// The print window printing the queue, while a session runs. A window
    /// whose session ended may still be closing when the next one starts.
    owner: Option<String>,
}

/// What to do with files handed over by another `--print` process.
#[derive(Debug, PartialEq, Eq)]
pub enum Handover {
    /// The running print session prints them too.
    Queued,
    /// No session is running: open a print window, it prints them.
    Start,
}

impl PrintQueue {
    /// The queue of a session that starts with `files` in window `window`
    /// (no files: no session).
    pub fn new(files: Vec<String>, window: &str) -> Self {
        let owner = (!files.is_empty()).then(|| window.to_string());
        Self { pending: files.into(), owner }
    }

    /// `files` join the running session, or start one in a new window,
    /// `new_window`, which the caller then opens.
    pub fn hand_over(&mut self, files: Vec<String>, new_window: &str) -> Handover {
        self.pending.extend(files);
        if self.owner.is_some() {
            Handover::Queued
        } else {
            self.owner = Some(new_window.to_string());
            Handover::Start
        }
    }

    pub fn take(&mut self) -> Vec<String> {
        self.pending.drain(..).collect()
    }

    /// Returns the files that arrived meanwhile; when there are none, ends
    /// the session: files handed over later start a new one.
    pub fn finish(&mut self) -> Vec<String> {
        let rest = self.take();
        if rest.is_empty() {
            self.owner = None;
        }
        rest
    }

    /// Print window `window` is gone: if the session was still its own
    /// (closed before the end), drop what it had not printed.
    pub fn abort(&mut self, window: &str) {
        if self.owner.as_deref() == Some(window) {
            self.pending.clear();
            self.owner = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn open_mode_keeps_the_file() {
        let a = parse_args(args(&["C:\\a.pdf", "C:\\b.pdf"]), Path::new(""));
        assert_eq!(a.open_files, args(&["C:\\a.pdf", "C:\\b.pdf"]));
        assert!(!a.should_print);
        assert!(a.print_files.is_empty());
    }

    #[test]
    fn print_mode_accepts_one_or_many_files() {
        let one = parse_args(args(&["--print", "C:\\a.pdf"]), Path::new(""));
        assert!(one.should_print);
        assert_eq!(one.print_files, args(&["C:\\a.pdf"]));

        let many = parse_args(args(&["--print", "C:\\a.pdf", "C:\\b c.pdf", "--print", "C:\\d.pdf"]), Path::new(""));
        assert_eq!(many.print_files, args(&["C:\\a.pdf", "C:\\b c.pdf", "C:\\d.pdf"]));
    }

    #[test]
    fn relative_paths_resolve_against_the_launch_directory() {
        let cwd = std::env::temp_dir();
        let a = parse_args(args(&["--print", "doc.pdf"]), &cwd);
        assert_eq!(a.print_files, vec![cwd.join("doc.pdf").to_string_lossy().into_owned()]);
    }

    #[test]
    fn queue_collects_handovers_until_finished() {
        let mut q = PrintQueue::new(args(&["a"]), "main");
        assert_eq!(q.take(), args(&["a"]));
        assert_eq!(q.hand_over(args(&["b"]), "print1"), Handover::Queued);
        assert_eq!(q.hand_over(args(&["c"]), "print1"), Handover::Queued);
        // Files that arrive before finishing are returned, the queue stays open
        assert_eq!(q.finish(), args(&["b", "c"]));
        assert_eq!(q.hand_over(args(&["d"]), "print1"), Handover::Queued);
        assert_eq!(q.take(), args(&["d"]));
        // Nothing left: the session ends, later files start a new one
        assert!(q.finish().is_empty());
        assert_eq!(q.hand_over(args(&["e"]), "print1"), Handover::Start);
        assert_eq!(q.hand_over(args(&["f"]), "print1"), Handover::Queued);
        assert_eq!(q.take(), args(&["e", "f"]));
    }

    /// The window of a finished session is still closing when the next
    /// session starts: its end must not drop the files of the new one.
    #[test]
    fn a_closing_print_window_leaves_the_next_session_alone() {
        let mut q = PrintQueue::new(args(&["a"]), "main");
        assert_eq!(q.take(), args(&["a"]));
        assert!(q.finish().is_empty());
        assert_eq!(q.hand_over(args(&["b"]), "print1"), Handover::Start);
        q.abort("main");
        assert_eq!(q.take(), args(&["b"]));
        assert_eq!(q.hand_over(args(&["c"]), "print2"), Handover::Queued);
        q.abort("print1");
        assert!(q.take().is_empty());
        assert_eq!(q.hand_over(args(&["d"]), "print3"), Handover::Start);
    }

    #[test]
    fn no_session_until_files_arrive() {
        let mut q = PrintQueue::new(vec![], "main");
        assert_eq!(q.hand_over(args(&["a"]), "print1"), Handover::Start);
        assert!(!PrintQueue::new(args(&["a"]), "main").hand_over(args(&["b"]), "print1").eq(&Handover::Start));
        let mut q = PrintQueue::new(args(&["a"]), "main");
        q.abort("main");
        assert!(q.take().is_empty());
        assert_eq!(q.hand_over(args(&["b"]), "print1"), Handover::Start);
    }
}

// ── Commands ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn take_print_jobs(state: tauri::State<crate::AppState>) -> Vec<String> {
    state.print_queue.lock().unwrap().take()
}

#[tauri::command]
pub fn finish_print_session(state: tauri::State<crate::AppState>) -> Vec<String> {
    state.print_queue.lock().unwrap().finish()
}
