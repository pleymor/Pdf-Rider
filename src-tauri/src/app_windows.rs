//! Windows of the app and the commands behind tabs: one process (the
//! single-instance plugin hands every later command line to it), any number of
//! viewer windows with tabs, and a print window while Explorer's Print verb
//! runs. Rust keeps the list of open files (see `open_files`) so the same file
//! is never open twice, whatever window it is in.

use crate::open_files::{FileKey, OpenElsewhere};
use crate::print_queue::{parse_args, Handover};
use crate::routing::{window_at, InboxItem, Rect, Role};
use crate::AppState;
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, State, WebviewWindow, WindowEvent};

const VIEWER_SIZE: (f64, f64) = (1280.0, 800.0);
/// The smallest viewer window, as for the first window (tauri.conf.json).
const VIEWER_MIN_SIZE: (f64, f64) = (560.0, 360.0);

/// Registers the first window, with the files given on the command line.
pub fn init_main(state: &AppState) {
    let startup = state.startup_args.lock().unwrap();
    let mut router = state.router.lock().unwrap();
    if startup.should_print {
        router.add_window("main", Role::Print);
    } else {
        router.add_window("main", Role::Viewer);
        for path in &startup.open_files {
            router.push("main", InboxItem::Open { path: path.clone() });
        }
    }
}

/// Single-instance callback: `argv` is the full command line of a later
/// process (executable first), `cwd` its working directory.
pub fn on_second_instance<R: Runtime>(app: &AppHandle<R>, argv: Vec<String>, cwd: String) {
    let args = parse_args(argv.into_iter().skip(1), Path::new(&cwd));
    let state = app.state::<AppState>();
    if args.should_print {
        if args.print_files.is_empty() {
            return;
        }
        let label = state.router.lock().unwrap().new_label("print");
        let handover = state.print_queue.lock().unwrap().hand_over(args.print_files, &label);
        if handover == Handover::Start {
            state.router.lock().unwrap().add_window(&label, Role::Print);
            spawn_window(app, label, Role::Print, None);
        }
        return;
    }
    // Files go to the last window used; starting the app again without a
    // file opens a new window.
    let target = if args.open_files.is_empty() { None } else { state.router.lock().unwrap().target_for_open() };
    let (label, created) = match target {
        Some(l) => (l, false),
        None => {
            let l = state.router.lock().unwrap().new_label("w");
            state.router.lock().unwrap().add_window(&l, Role::Viewer);
            (l, true)
        }
    };
    {
        let mut router = state.router.lock().unwrap();
        for path in args.open_files {
            router.push(&label, InboxItem::Open { path });
        }
    }
    if created {
        spawn_window(app, label, Role::Viewer, None);
    } else {
        notify(app, &label);
        bring_to_front(app, &label);
    }
}

/// Keeps the router and the open files in step with the windows.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    let state = window.state::<AppState>();
    match event {
        WindowEvent::Focused(true) => state.router.lock().unwrap().focused(window.label()),
        // Native menus (Alt+Space) follow the app theme, not Windows' mode.
        WindowEvent::ThemeChanged(theme) => crate::menu_theme::apply(*theme),
        WindowEvent::Destroyed => {
            let role = state.router.lock().unwrap().role(window.label());
            state.router.lock().unwrap().remove_window(window.label());
            let tabs = state.open_files.lock().unwrap().release_window(window.label());
            // The decrypted copies of its protected documents (pdf/protect.rs)
            for tab in tabs {
                crate::pdf::protect::discard_unlocked(&std::env::temp_dir(), Some(&tab), &[]);
            }
            if role == Some(Role::Print) {
                state.print_queue.lock().unwrap().abort(window.label());
            }
        }
        _ => {}
    }
}

fn notify<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let _ = app.emit_to(label, "inbox", ());
}

fn bring_to_front<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Creates a window off the event loop's thread (building a window from a
/// synchronous context can deadlock on Windows). Its role and inbox are
/// already registered: the page reads them when it starts.
fn spawn_window<R: Runtime>(app: &AppHandle<R>, label: String, role: Role, position: Option<PhysicalPosition<f64>>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = build_window(&app, &label, role, position) {
            eprintln!("could not open window {label}: {e}");
            let state = app.state::<AppState>();
            state.router.lock().unwrap().remove_window(&label);
        }
    });
}

fn build_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    role: Role,
    position: Option<PhysicalPosition<f64>>,
) -> tauri::Result<WebviewWindow<R>> {
    let (w, h) = if role == Role::Print { (480.0, 200.0) } else { VIEWER_SIZE };
    let mut builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("PDF Rider")
        .inner_size(w, h)
        .resizable(true)
        .decorations(false)
        .visible(true);
    if role == Role::Viewer {
        builder = builder.min_inner_size(VIEWER_MIN_SIZE.0, VIEWER_MIN_SIZE.1);
    }
    let window = builder.build()?;
    if let Some(p) = position {
        let _ = window.set_position(p);
    }
    let _ = window.set_focus();
    Ok(window)
}

// ── Commands ─────────────────────────────────────────────────────────────────

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Boot {
    pub label: String,
    pub role: Role,
}

/// What this window is for; called once when its page starts.
#[tauri::command]
pub fn boot_window(window: WebviewWindow, state: State<AppState>) -> Boot {
    let role = state.router.lock().unwrap().role(window.label()).unwrap_or(Role::Viewer);
    Boot { label: window.label().to_string(), role }
}

/// What this window must do (files to open, tabs to adopt or show).
#[tauri::command]
pub fn take_inbox(window: WebviewWindow, state: State<AppState>) -> Vec<InboxItem> {
    state.router.lock().unwrap().take(window.label())
}

/// Records that `tab` of this window holds the file at `path`. When another
/// tab already holds it, returns where; a tab of another window is brought to
/// the front.
#[tauri::command]
pub fn claim_file(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    path: String,
    tab: String,
) -> Option<OpenElsewhere> {
    let key = FileKey::of(&path);
    let result = state.open_files.lock().unwrap().claim(key, window.label(), &tab);
    match result {
        Ok(()) => None,
        Err(open) => {
            if open.window != window.label() {
                state.router.lock().unwrap().push(&open.window, InboxItem::Focus { tab: open.tab.clone() });
                notify(&app, &open.window);
                bring_to_front(&app, &open.window);
            }
            Some(open)
        }
    }
}

/// The tab closed: its file may be opened again.
#[tauri::command]
pub fn release_file(state: State<AppState>, tab: String) {
    state.open_files.lock().unwrap().release(&tab);
}

/// Where the file at `path` is open, other than in `tab` (Save As must not
/// write over a file open in another tab).
#[tauri::command]
pub fn file_open_elsewhere(state: State<AppState>, path: String, tab: String) -> Option<OpenElsewhere> {
    state.open_files.lock().unwrap().find(&FileKey::of(&path), &tab)
}

/// A screen point, in physical pixels.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct ScreenPoint {
    pub x: f64,
    pub y: f64,
}

/// Moves a tab, with its state (`snapshot`, kept as is for the window that
/// adopts it), to the window under the screen point where it was dropped, or
/// to a new window there. `new_window` skips the search (menu "Move to new
/// window"). Returns the label of the window that adopts it.
#[tauri::command]
pub async fn move_tab(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    tab: String,
    snapshot: serde_json::Value,
    point: ScreenPoint,
    new_window: bool,
) -> Result<String, String> {
    let ScreenPoint { x, y } = point;
    let source = window.label().to_string();
    let target = if new_window {
        None
    } else {
        let labels: Vec<String> = state.router.lock().unwrap().viewers().to_vec();
        let frames: Vec<(String, Rect)> = labels
            .into_iter()
            .filter_map(|l| {
                let w = app.get_webview_window(&l)?;
                if w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(true) {
                    return None;
                }
                let p = w.outer_position().ok()?;
                let s = w.outer_size().ok()?;
                Some((l, Rect { x: p.x as f64, y: p.y as f64, w: s.width as f64, h: s.height as f64 }))
            })
            .collect();
        window_at(&frames, x, y, &source)
    };
    // Checked, queued and the file handed over under the router's lock (taken
    // before the open files', as when a window is destroyed): a target closed
    // meanwhile is replaced by a new window, and one closing right after
    // frees the claim with its other files.
    let (label, new) = {
        let mut router = state.router.lock().unwrap();
        let (label, new) = router.deliver(target.as_deref(), InboxItem::Adopt { tab: snapshot });
        state.open_files.lock().unwrap().move_tab(&tab, &label);
        (label, new)
    };
    if !new {
        notify(&app, &label);
        bring_to_front(&app, &label);
    } else {
        // The new window's top-left corner a little above-left of the pointer,
        // so the tab lands under it.
        let pos = PhysicalPosition::new(x - 120.0, y - 16.0);
        if let Err(e) = build_window(&app, &label, Role::Viewer, Some(pos)) {
            // The tab stays where it was: undo the move.
            state.router.lock().unwrap().remove_window(&label);
            state.open_files.lock().unwrap().move_tab(&tab, &source);
            return Err(e.to_string());
        }
    }
    Ok(label)
}
