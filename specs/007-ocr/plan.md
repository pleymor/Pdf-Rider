# Implementation Plan: Text Recognition (OCR) of Scanned Documents

**Branch**: `007-ocr` | **Spec**: [spec.md](spec.md)

## Technical Context

TypeScript 5.x + pdf.js (frontend), Rust stable + Tauri v2 (backend), lopdf 0.39, the `windows` crate 0.61 (the version Tauri already uses) for `Windows.Media.Ocr`.

## Backend (Rust)

| File | Role |
|------|------|
| `src-tauri/src/ocr.rs` | The engine: `languages()`, `recognize(gray, w, h, lang)` through `OcrEngine` / `SoftwareBitmap` (Gray8). Language: the one asked for if installed, else Windows' profile languages, else the first installed; `OCR_NO_LANGUAGE` when none. Elsewhere than Windows: `OCR_UNAVAILABLE`. |
| `src-tauri/src/pdf/ocr_text.rs` | `add_text_layers`: one Helvetica font (WinAnsi, all widths 500), resources inlined per page, contents `[q, original…, Q q BT 3 Tr … ET Q]`; each word drawn with a text matrix that stretches it over its box. |
| `src-tauri/src/commands/ocr.rs` | Commands `ocr_languages`, `ocr_page` (raw body, `x-width` / `x-height` / `x-language` headers), `add_ocr_text` (writes a temp file then renames it over the output), `save_text_dialog`, `write_text_file`, `open_language_settings`. |
| `src-tauri/tauri.conf.json` | CSP: `connect-src` now allows `ipc: http://ipc.localhost`. Without it every IPC call fell back to `postMessage` (JSON), and raw bytes could not be sent. |

## Frontend

| File | Role |
|------|------|
| `src/ocr.ts` | Which pages need OCR, rendering for the engine, `wordsToPdf`, `recognizeDocument` (progress, cancel), `documentText`. The engine is a function parameter so tests can stand in for it. |
| `src/ocr-bar.ts` | The bar: `ocrBarState(tab)` and its rendering. |
| `src/scan-sheet.ts` | The *Scan* tool's side sheet. |
| `src/main.ts` | `detectScan` after a document opens, `recognizeText` (working copy, reopen, mark modified), `exportText`, error toasts. |
| `src/settings.ts` | `ocrLanguage` setting, language list, *Add a language…*. |
| `src/i18n-ocr.ts` | OCR strings, 20 languages. |

## Tests

- Rust: `ocr_text` (encoding, word matrix, text read back with `extract_text`, inherited resources, untouched pages); `commands::ocr` (text file bytes, suggested name, the source stays byte-identical); `ocr_accuracy_tests.rs` (Windows only): synthetic A4 pages drawn at 300 dpi with Windows fonts, scanned (turned, paper tone, blur, grain, dust), read by Windows' engine, with a character error rate bounded per page (letter ≤ 1 %, invoice ≤ 4 %, form ≤ 12 %; measured 0.0 %, 2.0 %, 9.1 %) and the words read back from the PDF. Skipped without an OCR language unless `PDF_RIDER_REQUIRE_OCR=1`.
- Vitest: `ocr` (scale, gray, word placement incl. turned pages, page selection, progress, cancel, errors, export text), `ocr-bar`, `i18n-ocr`, settings, menus and rail order.
- `e2e/ocr.e2e.mjs` (headless Chromium, fake Rust side): bar, tabs, progress, cancel, words placed in points, selectable text after reopen, Ctrl+S from the working copy, the Scan sheet, Export text, Settings › OCR, no-language toast, the bar at 560 × 360.
- `e2e/ocr-app.e2e.mjs` (real app on Windows, Windows' engine): a scan drawn in the WebView is read (41 of 42 words, 3 s), saved, reopened with text and no bar.

## Known limits

- The saved text layer uses WinAnsi: characters outside it (Cyrillic, CJK, Arabic…) are selectable right after recognition but are written as `?` in the file.
- A page scanned sideways must be turned first (*Pages › Rotate*); Windows' engine reads upright text only.
- The undo history is cleared after recognition, as after *Manage pages*.
- A CI runner without an OCR language skips the accuracy tests (they are run on a Windows PC with one).
