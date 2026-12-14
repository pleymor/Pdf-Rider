# Feature Specification: Tabs, Side-by-Side View and Tabs Between Windows

**Feature Branch**: `006-tabs-split-tearoff`
**Created**: 2026-12-14
**Status**: Implemented (draft PR)
**Input**: User description: "Opening the same file twice opens it twice: a file must never be open twice at the same time. Switch to a single window with tabs. Option to split side by side. Move a tab out to its own window by drag and drop, and back."

## Decisions

The design question was answered with "every recommended option":

| # | Decision |
|---|----------|
| 1 | Tabs in the title bar, as in Edge. Closing the last tab keeps the window, on the start screen. |
| 2 | The same file is recognized by its Windows file identity (volume serial + file index), so another spelling, a mapped path, a hard link or a rename is still the same file. When the identity cannot be read, a normalized, case-insensitive path is compared. *Save As* onto a file open in another tab is refused. |
| 3 | Side by side: at most 2 panes, each with its own zoom, scroll and page. |
| 4 | A tab dragged out of the bar moves, with all its state (unsaved annotations, undo history, form values, zoom, page), to the window under the pointer or to a new window. |
| 5 | Closing a window with modified documents asks once, listing them: *Save all* / *Discard all* / *Cancel*. |
| 6 | Dropping several PDFs opens them as tabs (merging stays in *File › Merge PDFs…*). Explorer's *Print* verb is unchanged. |
| 7 | The visible tabs and the 3 most recently used keep their document loaded; the others reload when shown. |

## User Scenarios & Testing

### User Story 1 - A file is never open twice (P1)

The user double-clicks a PDF in Explorer that is already open in PDF Rider. The window holding it comes to the front with its tab selected; no second copy opens.

**Acceptance Scenarios**:

1. **Given** `a.pdf` is open, **When** it is opened again (Explorer, *File › Open*, drag and drop, another letter case, a path with `..`, a hard link, after a rename), **Then** its tab is shown and no tab is added.
2. **Given** `a.pdf` is open in window 2, **When** it is opened from window 1, **Then** window 2 comes to the front with that tab.
3. **Given** `a.pdf` is open, **When** another tab is saved as `a.pdf`, **Then** the save is refused with a message.

### User Story 2 - One window with tabs (P1)

Every file opened goes to a tab of the running window: a second launch of the exe (Explorer double-click) hands its files to the running process and exits.

**Acceptance Scenarios**:

1. **Given** PDF Rider is open, **When** another PDF is double-clicked, **Then** it opens as a new tab of the last used window.
2. **Given** several tabs, **Then** Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp and Ctrl+1…9 switch tabs, Ctrl+W / Ctrl+F4 or middle-click closes one, and tabs reorder by dragging.
3. **Given** a modified tab, **Then** it shows a dot; closing it asks *Save* / *Don't save* / *Cancel*.
4. **Given** the last tab is closed, **Then** the window shows the start screen.

### User Story 3 - Side by side (P2)

**Acceptance Scenarios**:

1. **Given** two tabs, **When** Ctrl+\\ (or *View › Side by side*, or the tab menu's *Open on the right*, or a tab dropped on the right of the document), **Then** two documents are shown side by side.
2. **Then** zoom, fit, rotation and page navigation act on the focused pane only; each pane scrolls on its own; clicking a pane focuses it.
3. **Then** the splitter resizes the panes (double-click resets), and the × button or Ctrl+\\ ends the split.

### User Story 4 - Tabs between windows (P2)

**Acceptance Scenarios**:

1. **Given** a tab, **When** it is dragged out of the bar and dropped outside any PDF Rider window (or *Move to a new window* in the tab menu), **Then** a new window opens with that tab, its unsaved changes intact.
2. **When** it is dropped on another PDF Rider window, **Then** it joins that window's tabs.
3. **Then** the file is still open only once, in the window that now holds it.

## Requirements

- **FR-001** One process: single-instance routing for every launch; Explorer's *Print* verb keeps its own print window and queue.
- **FR-002** An open-files registry in Rust, keyed by file identity with a normalized-path fallback, claims each file for one (window, tab); claims follow a moved tab and are freed when a tab or window closes.
- **FR-003** A tab snapshot (version 1) carries file, output path, password, dirty flag, annotations, undo/redo history, form values, fit mode and view (scale, rotation, page).
- **FR-004** Hidden tabs hold no canvas memory; at most the visible tabs and the 3 most recently used keep a loaded document.
- **FR-005** The annotation overlay removes its window key listener when its tab closes.
- **FR-006** All new strings exist in the 20 interface languages.

## Out of scope

- Other rendering optimizations (separate performance work).
- More than 2 panes, tab groups, pinned tabs, restoring tabs at the next start.
