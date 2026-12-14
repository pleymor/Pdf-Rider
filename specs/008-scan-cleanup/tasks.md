# Tasks: Clean Up the Scan

- [x] T001 Cleaner: deskew, background, levels, despeckle, scanner edge, colour / gray / 1-bit (`src-tauri/src/cleanup.rs`, unit tests)
- [x] T002 Cleaned page written into the PDF: image XObject, invisible text, prune (`src-tauri/src/pdf/scan_pages.rs`, tests)
- [x] T003 Commands `clean_preview`, `clean_page`, `write_cleaned_pdf`, `drop_clean_session` (`src-tauri/src/commands/cleanup.rs`, tests: new file, source untouched, same file refused)
- [x] T004 OCR accuracy before / after cleaning on synthetic scans (`src-tauri/src/ocr_accuracy_tests.rs`, Windows)
- [x] T005 Frontend: scanned-page detection, RGB rendering, image matrix, run with progress and cancel (`src/cleanup.ts`, `src/__tests__/cleanup.test.ts`)
- [x] T006 Clean sheet with colours and before / after preview (`index.html`, `src/clean-sheet.ts`, `src/styles/app.css`); File menu and Scan sheet entries
- [x] T007 Strings in 20 languages (`src/i18n-clean.ts`, test)
- [x] T008 e2e: `e2e/clean.e2e.mjs` (headless, CI) and `e2e/clean-app.e2e.mjs` (real app on Windows)
- [x] T009 README
