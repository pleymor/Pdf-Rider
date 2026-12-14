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
    /// A print window is printing the queue.
    active: bool,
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
    /// The queue of a session that starts with `files` (none: no session).
    pub fn new(files: Vec<String>) -> Self {
        let active = !files.is_empty();
        Self { pending: files.into(), active }
    }

    pub fn hand_over(&mut self, files: Vec<String>) -> Handover {
        self.pending.extend(files);
        if self.active {
            Handover::Queued
        } else {
            self.active = true;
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
            self.active = false;
        }
        rest
    }

    /// The print window closed before the end: drop what it had not printed.
    pub fn abort(&mut self) {
        self.pending.clear();
        self.active = false;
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
        let mut q = PrintQueue::new(args(&["a"]));
        assert_eq!(q.take(), args(&["a"]));
        assert_eq!(q.hand_over(args(&["b"])), Handover::Queued);
        assert_eq!(q.hand_over(args(&["c"])), Handover::Queued);
        // Files that arrive before finishing are returned, the queue stays open
        assert_eq!(q.finish(), args(&["b", "c"]));
        assert_eq!(q.hand_over(args(&["d"])), Handover::Queued);
        assert_eq!(q.take(), args(&["d"]));
        // Nothing left: the session ends, later files start a new one
        assert!(q.finish().is_empty());
        assert_eq!(q.hand_over(args(&["e"])), Handover::Start);
        assert_eq!(q.hand_over(args(&["f"])), Handover::Queued);
        assert_eq!(q.take(), args(&["e", "f"]));
    }

    #[test]
    fn no_session_until_files_arrive() {
        let mut q = PrintQueue::new(vec![]);
        assert_eq!(q.hand_over(args(&["a"])), Handover::Start);
        assert!(!PrintQueue::new(args(&["a"])).hand_over(args(&["b"])).eq(&Handover::Start));
        let mut q = PrintQueue::new(args(&["a"]));
        q.abort();
        assert!(q.take().is_empty());
        assert_eq!(q.hand_over(args(&["b"])), Handover::Start);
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
