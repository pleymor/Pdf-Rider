# Tasks: Tabs, Side-by-Side View and Tabs Between Windows

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Backend — one process, never twice

- [x] T001 Tests for file identity, path folding and the open-files registry (`open_files.rs`)
- [x] T002 `OpenFiles` registry and `FileKey`
- [x] T003 Tests for routing and window lookup (`routing.rs`)
- [x] T004 `Router`, inbox, `window_at`
- [x] T005 Single instance in every mode; second launch routed to the last used window
- [x] T006 Print verb: print window in the running process; queue dropped with its window
- [x] T007 Commands `boot_window`, `take_inbox`, `claim_file`, `release_file`, `file_open_elsewhere`, `move_tab`
- [x] T008 Capabilities for every window; dialogs parented to their window

## Phase 2: Frontend building blocks

- [x] T010 Tests, then `TabModel` (order, MRU, split, loaded tabs)
- [x] T011 Tests, then `DocTab` snapshot
- [x] T012 Tests, then `TabStrip` and `dropAction`
- [x] T013 Viewer per scroll container, view state restore, canvas release
- [x] T014 Overlay `destroy()` (key listener leak)
- [x] T015 Tab shortcuts and menu entries; strings in 20 languages

## Phase 3: US1 + US2 — tabs, never twice

- [x] T020 `main.ts` on the active tab; open / close / reorder tabs
- [x] T021 Claim on open, release on close, focus the holder when open elsewhere
- [x] T022 Unsaved dot, close prompt, window close dialog listing modified files
- [x] T023 Drop several PDFs → tabs
- [x] T024 Save As refused onto a file open elsewhere

## Phase 4: US3 — side by side

- [x] T030 Two panes, splitter, close button, focused pane
- [x] T031 Toolbar acts on the focused pane

## Phase 5: US4 — tabs between windows

- [x] T040 Drag out → `move_tab` with the snapshot; adopt in the target window
- [x] T041 *Move to a new window* in the tab menu

## Phase 6: Checks and docs

- [x] T050 `e2e/tabs.e2e.mjs` (headless) and `e2e/tabs-app.e2e.mjs` (real app on Windows)
- [x] T051 README features
