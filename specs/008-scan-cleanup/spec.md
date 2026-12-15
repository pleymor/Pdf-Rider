# Feature Specification: Clean Up the Scan

**Feature Branch**: `008-scan-cleanup`
**Created**: 2026-12-14
**Status**: Implemented (draft PR, stacked on `007-ocr`)
**Input**: User description: "Possibly make a perfectly legible document from a scan, removing the scan's background and keeping only the text." Answered with "every recommended option": a clean-up that **keeps the layout** (no page rebuilt from the OCR text).

## Decisions

| # | Decision |
|---|----------|
| 1 | *Clean up the scan* keeps the page as it looks: straightened (deskew), paper made white (background estimated and divided out), contrast raised, specks and the scanner's dark edges removed. Stamps, logos, signatures and drawings stay. |
| 2 | Colours are kept by default; *Gray* and *Black & white* (1 bit, smaller) are offered. |
| 3 | The text is read again on the cleaned page (Windows' OCR, as in `007-ocr`) and written under it as invisible text. |
| 4 | The result is always a **new file**, "*name* (cleaned).pdf" (suffix in the interface's language) next to the original, which is never written. It opens in a new tab. |
| 5 | A before / after preview of the page in view (or the first scanned page) is shown before anything is written. |
| 6 | No page is rebuilt from the OCR text: a misread digit would silently change an amount. |

## User Scenarios & Testing

### User Story 1 - Clean up a scanned document (P1)

The user opens a yellowed, slightly turned scan with a stamp, chooses *File › Clean up the scan…* (or *Scan › Clean up the scan…*).

**Acceptance Scenarios**:

1. **Given** a scanned document, **When** the sheet opens, **Then** *Colour* is selected and the page in view is shown before and after cleaning.
2. **When** *Gray* or *Black & white* is chosen, **Then** the preview follows.
3. **When** *Clean up and save as…* is clicked, **Then** Save As suggests "*name* (cleaned).pdf" next to the original; the sheet shows "page *n* of *N*" with a progress bar, and its button becomes *Cancel*.
4. **When** it ends, **Then** the new file opens in a new tab with white paper, its pages straight, its stamps in colour and its text selectable; a toast counts the pages; the original is unchanged and no tab is marked modified.
5. **When** *Cancel* (or Esc, or ×) is used while it runs, **Then** nothing is written and a toast says so.
6. **Given** the original's own name chosen in Save As, **Then** nothing is written and a toast asks for another name.

### User Story 2 - Edge cases (P2)

1. **Given** a document with no scanned page, **Then** a toast says there is nothing to clean up.
2. **Given** no OCR language in Windows, **Then** the pages are cleaned without text and a toast offers to open Windows' language settings.
3. **Given** a document with typed pages and scanned pages, **Then** only the scanned pages are cleaned; the others are copied as they are.

## Requirements

- **FR-001** A page is a scan when one image covers at least half of it (the CTM is followed through `q`/`Q`, `cm` and form XObjects). Pages already recognized are still scans.
- **FR-002** Pages are rendered by pdf.js at 300 dpi (within the OCR engine's side and a 12 Mpx budget), annotations left out (they stay annotations), and sent in RGB as raw bytes (`clean_page`). The preview is made at 150 dpi (`clean_preview`, JPEG back).
- **FR-003** Cleaning (Rust, `src-tauri/src/cleanup.rs`): skew estimated from row projections (±5°, 0.02° steps, turned only from 0.15°); background by max filter + blur on a reduced grid, floored so a filled logo or stamp stays ink; levels; connected components to drop specks far from text and dark blobs on the page's edge; all sizes scale with the resolution.
- **FR-004** The OCR reads the cleaned page in gray **before levels** (darkening the ink thinned strokes and cost the engine colons and thin letters on a Courier form).
- **FR-005** The cleaned page is stored as a scanner does it ("mixed raster"): the dark ink (text, lines, barcodes) as a 1-bit stencil mask painted black (`/PdfRiderScan`, CCITT G4, at the resolution it was cleaned at); what is not black ink (stamps, logos, coloured signatures, gray shading) in a JPEG with the ink taken out (`/PdfRiderBg`, no finer than the scan's own resolution, 150–300 dpi, and 150 dpi at most; in gray when the page has no colour); white paper is not stored, and a page of text only has no JPEG. The preview shows exactly that rendering. They replace the page's content (`q cm /PdfRiderBg Do Q q 0 g cm /PdfRiderScan Do Q` + the invisible text); `/Rotate`, `/Annots` and the page boxes are kept; `/Group` is dropped. The copy is written in full and objects no page uses are dropped, so the old scans do not weigh it down.
- **FR-006** Unsaved annotations and form values are included (the copy starts from them, as *Recognize text* does).
- **FR-007** All new strings exist in the 20 interface languages.

## Measured

Synthetic scans (cargo test, Windows' engine, French): character error rate before → after cleaning — invoice turned 1.2°: 1.99 % → 1.49 %; Courier form turned −0.8°: 10.63 % → 9.45 %; invoice turned 3.5°: 2.23 % → 1.49 %. Real app (e2e/clean-app.e2e.mjs, colour A4 at 200 dpi turned 2°): 41/42 words read, 4 001 KB → 359 KB, about 7 s a page (release build). A real 18-page contract scanned at about 150 dpi (JPEG background + JBIG2 text, 1.53 MB): 19.9 MB with one 300 dpi RGB JPEG a page, 5.3 MB stored at the scan's resolution, 1.81 MB in layers (masks 1 009 KB in G4 against 740 KB in the scanner's JBIG2; backgrounds 732 KB against 795 KB).

## Out of scope / known limits

- Specks right next to text or a stamp are kept (they could be a full stop or an accent).
- Pages scanned sideways or upside down are not turned (only small skews, up to 5°).
- An encrypted PDF is written without its encryption (the copy is a new, plain file).
- Search (Ctrl+F): a separate pull request.
