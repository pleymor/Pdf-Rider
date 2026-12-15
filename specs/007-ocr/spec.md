# Feature Specification: Text Recognition (OCR) of Scanned Documents

**Feature Branch**: `007-ocr`
**Created**: 2026-12-14
**Status**: Implemented (draft PR)
**Input**: User description: "Add OCR to PDF Rider; possibly make a perfectly legible document from a scan." This spec covers OCR. Cleaning up a scan ("Nettoyer le scan") is a separate pull request stacked on this one.

## Decisions

The design question was answered with "every recommended option":

| # | Decision |
|---|----------|
| 1 | The engine is Windows' own (`Windows.Media.Ocr`): nothing to download, nothing leaves the PC, 0 MB added to the installer. On a synthetic invoice it beat Tesseract.js 6 (5.9 % vs 19 % character error rate, 0.18 s vs 1.2–1.8 s a page, and +6.5 MB of wasm and language data avoided). |
| 2 | A scanned document (an image and no text on one of its first 3 pages) shows a bar offering *Recognize text*. Nothing runs without a click. Progress shows the page being read, with *Cancel*. Pages that already have text are left alone. |
| 3 | The text is selectable as soon as it is read: the words go under the image as invisible text (render mode 3) in a working copy, and the tab is marked modified. *Save* / *Save As* writes them into the file. |
| 4 | The OCR language is chosen in *Settings › Text recognition (OCR)* among the languages installed in Windows ("Automatic" by default: Windows' own languages). *Add a language…* opens Windows' language settings. |
| 5 | *Export text (.txt)…* saves the document's text (UTF-8 with BOM, CRLF, a form feed between pages). |
| 6 | No rebuilding of a page from the OCR text: a misread digit would silently change an amount. |
| 7 | Search (Ctrl+F) comes later, in a separate pull request. |

## User Scenarios & Testing

### User Story 1 - Make a scan's text selectable (P1)

The user opens a scanned invoice. A bar says the document is scanned and its text cannot be selected, with a *Recognize text* button.

**Acceptance Scenarios**:

1. **Given** a document whose first pages are images without text, **When** it opens, **Then** the bar is shown; no recognition runs.
2. **Given** a document with text, **When** it opens, **Then** no bar is shown.
3. **When** the user clicks *Recognize text*, **Then** the bar shows "page *n* of *N*" with a progress bar and *Cancel*; **Then** the page's text can be selected and copied, the tab is marked modified, and a toast counts the pages read.
4. **When** the user clicks *Cancel*, **Then** recognition stops after the page being read, nothing changes and the bar offers recognition again.
5. **When** the user saves, **Then** the file has the text under its images, and reopened, it has selectable text and no bar.
6. **Given** a document where every page has text, **When** *File › Recognize text* is chosen, **Then** a toast says every page already has text.

### User Story 2 - Choose the language (P2)

**Acceptance Scenarios**:

1. **Given** Settings, **Then** *Text recognition (OCR)* lists the OCR languages installed in Windows, plus *Automatic*.
2. **Given** no OCR language installed, **When** recognition is started, **Then** a toast explains how to add one and its button opens Windows' language settings.

### User Story 3 - Export the text (P2)

**Acceptance Scenarios**:

1. **When** *File › Export text (.txt)…* (or *Scan › Export text*), **Then** a save dialog suggests `<name>.txt` next to the PDF and the text is written.
2. **Given** a document with no text, **Then** a toast says so and offers to recognize it.

## Requirements

- **FR-001** Recognition runs page by page in the frontend (pdf.js renders at 300 dpi, within the engine's 10 000 px limit and a 40 Mpx budget, form fields left out, in 8-bit gray) and in Rust (`ocr_page`, raw bytes over IPC, `spawn_blocking`).
- **FR-002** Words are placed in PDF user space from the rendering's viewport, so rotated pages and cropped boxes are handled; each word stretches to the next one so selection and copy keep the spaces.
- **FR-003** The text layer is added as an incremental update (lopdf `IncrementalDocument`), with inherited resources inlined on the page and the original content wrapped in `q … Q`. The source file is never written: the result goes to a working copy.
- **FR-004** Unsaved annotations, form values and rotation are kept: the working copy starts from them, as *Manage pages* does.
- **FR-005** A tab being recognized stays loaded; closing it stops recognition.
- **FR-006** All new strings exist in the 20 interface languages.

## Out of scope

- Cleaning up a scan (deskew, background whitening, despeckle): next pull request.
- Search (Ctrl+F).
- OCR of scripts outside WinAnsi in the saved file (see the plan's limits).
