# Tasks: Text Recognition (OCR) of Scanned Documents

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 0: Design

- [x] T001 Prototype and measure Windows OCR vs Tesseract.js on a synthetic scan; design question answered

## Phase 1: Backend

- [x] T010 Tests, then the invisible text layer (`pdf/ocr_text.rs`)
- [x] T011 Windows OCR engine (`ocr.rs`); accuracy tests on synthetic scans
- [x] T012 Commands: languages, page recognition over raw IPC, add text, text export, language settings
- [x] T013 CSP: allow the IPC protocol

## Phase 2: Frontend

- [x] T020 Tests, then `ocr.ts` (detection, rendering, placement, recognition, export)
- [x] T021 The bar, the Scan sheet, File menu entries, Settings › OCR
- [x] T022 `main.ts`: detection on open, recognition into a working copy, cancel, export, errors
- [x] T023 Strings in 20 languages

## Phase 3: Checks and docs

- [x] T030 `e2e/ocr.e2e.mjs` (headless) and `e2e/ocr-app.e2e.mjs` (real app on Windows)
- [x] T031 README features
