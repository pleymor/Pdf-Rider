# Implementation Plan: Tabs, Side-by-Side View and Tabs Between Windows

**Branch**: `006-tabs-split-tearoff` | **Spec**: [spec.md](spec.md)

## Technical Context

TypeScript 5.x + pdf.js (frontend), Rust stable + Tauri v2 (backend), `tauri-plugin-single-instance` (now on in every mode), WebView2 on Windows.

## Backend (Rust)

| File | Role |
|------|------|
| `src-tauri/src/open_files.rs` | `FileKey` (file id from `GetFileInformationByHandle` on Windows, dev/inode elsewhere, plus a folded path), `OpenFiles` registry: `claim`, `find`, `release`, `release_window`, `move_tab`. |
| `src-tauri/src/routing.rs` | `Router`: window roles (viewer / print), most recently focused viewer, a per-window inbox of `open` / `adopt` / `focus` items, `window_at` (which window is under a screen point). |
| `src-tauri/src/app_windows.rs` | Window lifecycle and commands: `boot_window`, `take_inbox`, `claim_file`, `release_file`, `file_open_elsewhere`, `move_tab`; second-instance handling; claims freed when a window is destroyed. |
| `src-tauri/src/print_queue.rs` | The print verb no longer needs a second process: a print session opens a print window in the running process; the queue is dropped if that window goes away. |
| `src-tauri/src/commands/dialog.rs` | File dialogs are parented to the calling window. |

A window gets its work through its inbox: Rust pushes an item and emits `inbox`; the window calls `take_inbox`. This keeps one path for a first launch, a second launch, a moved tab and a focus request, and nothing is lost if the window is not listening yet.

## Frontend

| File | Role |
|------|------|
| `src/tab-model.ts` | Pure model: order, active tab, split panes, focused pane, MRU, which tabs stay loaded. |
| `src/doc-tab.ts` | One document's state, its scroll container and viewer; snapshot to / from JSON. |
| `src/tab-strip.ts` | The tab bar: render, keyboard, context menu, pointer drag; `dropAction` decides move / split / detach. |
| `src/main.ts` | Works on the active tab (`cur`) instead of one global document; opening, closing, moving and adopting tabs; split view; close guard. |
| `src/pdf-viewer.ts` | A viewer per scroll container; view state restore; pages release their canvases (`releasePages`, `clear`). |
| `src/canvas-overlay.ts` | `destroy()` removes its window key listener; ignores keys when its tab is hidden. |
| `src/i18n-tabs.ts` | Tab strings, 20 languages. |

## Tests

- Rust: `open_files` (path folding, hard link, rename, cross-window claims, moved tab, Save As target), `routing`, `print_queue`.
- Vitest: `tab-model`, `doc-tab`, `tab-strip` (incl. `dropAction`), `i18n-tabs`, shortcuts and menus.
- `e2e/tabs.e2e.mjs` (headless Chromium, fake Rust side): tabs, dedup, drop, split, memory, unsaved prompt, reorder, tear-off and adopt, last tab.
- `e2e/tabs-app.e2e.mjs` (real app on Windows, WebView2 over CDP): second launch, dedup through another spelling / hard link / rename, split, move to a new window and back.

## Known limits

- The drop target window is found from window frames in Rust; overlapping windows from other apps are not considered (a tab dropped over another app lands in the PDF Rider window below it, if any, else in a new window).
- Tabs are not restored at the next start.
