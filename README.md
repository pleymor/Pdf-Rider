<div align="center">

# PDF Rider

**A fast, lightweight, open-source PDF reader for Windows.**
Read, annotate, sign, fill forms, compress, and turn scans into text on your PC. Get it from the Microsoft Store, as a 3 MB installer, or as a 6.7 MB portable executable that needs no installer. No subscription. No telemetry.

<a href="https://apps.microsoft.com/detail/9NJD0V2MC740"><img src="https://get.microsoft.com/images/en-us%20dark.svg" width="200" alt="Get it from Microsoft Store"></a>

[![Latest Release](https://img.shields.io/github/v/release/pleymor/pdf-rider?style=flat-square&label=release)](https://github.com/pleymor/pdf-rider/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
[![Built with Rust](https://img.shields.io/badge/built%20with-Rust-orange?style=flat-square)](https://www.rust-lang.org/)

<a href="store/listing/en-us/media/trailer/trailer.mp4"><img src="store/listing/en-us/media/trailer/thumbnail.png" width="640" alt="PDF Rider trailer: play the 46-second video"></a><br>
<sub>▶ <a href="store/listing/en-us/media/trailer/trailer.mp4">Watch the trailer</a> (46 s, tabs, OCR, scan clean-up, signature, print preview)</sub>

<sub>Writing about PDF Rider? The <a href="docs/press/README.md">press kit</a> has logos, screenshots, the trailer and pitches in English and French.</sub>

![PDF Rider main view: documents in tabs, dark theme](docs/screenshots/main-page.png)

| Side by side | Scans become text (OCR) |
|:---:|:---:|
| ![Two documents side by side](docs/screenshots/side-by-side.png) | ![A scanned invoice after text recognition, its text selected](docs/screenshots/ocr.png) |
| **Clean up the scan** | **Print preview, annotations included** |
| ![The Clean up sheet with its before / after preview](docs/screenshots/clean-up.png) | ![The Print sheet: a signed quote with a note, as it will print](docs/screenshots/print-preview.png) |

</div>

---

## Why PDF Rider?

PDF Rider is a small, free and open-source app that does on your PC what you would otherwise reach for a paid PDF plan or an upload to an online tool to do: recognize the text of a scan, merge, compress. Nothing is sent anywhere: the app makes no network requests of its own (its content security policy, in `src-tauri/tauri.conf.json`, allows none) and OCR uses the engine built into Windows.

How it compares with Adobe Acrobat — Reader against Reader, and the tools Adobe keeps for its paid plans against Pro:

| | PDF Rider | Acrobat Reader | Acrobat Pro |
|---|---|---|---|
| **Price** | Free, open source (MIT) | Free | Paid subscription |
| **Platforms** | **Windows 10 and 11 (x64) only** | Windows, macOS, iOS, Android, web | Windows, macOS, iOS, Android, web |
| **Read, print, annotate** | Yes | Yes | Yes |
| **Fill forms** | Yes | Yes | Yes |
| **Sign** | A drawn or image signature placed on the page, and a digital signature with your own certificate (from Windows, smart cards included, or a .pfx file; PAdES, no timestamp) — not a qualified electronic signature under eIDAS unless your certificate and card are qualified ones | Yes | Yes, and request and track e-signatures |
| **Turn scans into text (OCR)** | Yes, on your PC with Windows' OCR; characters outside Western European scripts are selectable after recognition but not yet saved in the file | Not among its free tools (paid plans) | Yes |
| **Merge PDFs** | Yes | Not among its free tools (paid plans) | Yes |
| **Compress PDFs** | Yes | Not among its free tools (paid plans) | Yes |
| **Edit the existing text and images of a PDF** | Text: **one line at a time**, in place, in the line's own font when it has the characters (no reflow of paragraphs). Images: **no** | No | Yes |

Acrobat's features as listed by Adobe on its [Reader page](https://www.adobe.com/acrobat/pdf-reader.html) ("free and includes basic tools to view, annotate, fill out forms, and sign documents"; editing, compressing and turning scans into editable PDFs are listed for the paid plans) and its [pricing page](https://www.adobe.com/acrobat/pricing.html). Acrobat does much that PDF Rider does not (creating PDFs from Office files and converting PDFs to them, comparison, cloud and mobile apps); pick by what you need.

---

## Features

### Read
- **Crisp rendering** powered by PDF.js — text, vectors, and images at any zoom level
- **Page navigation** with keyboard shortcuts, page number input, and prev/next buttons
- **Zoom controls** — fit to width, fit to height, snap levels, or type any percentage
- **Rotation** — rotate pages 90° clockwise
- **Slideshow** — *View › Slideshow from Beginning* (F5), *from Current Page* (Shift+F5) or *Present* in the tool rail: full screen, one page at a time fitted to the screen, on a black or white background. Move with the arrows, Page Up/Down, space or a click/tap, Home/End for the first/last page, Esc to leave. Or let it advance by itself every N seconds (pause and resume with P or the control bar, which counts down to the next page), optionally starting again after the last page. Your choices are remembered, and annotations and filled form fields show as in the viewer (radio buttons as last saved)
- **Drag & drop** to open files; drop several PDFs at once to open them all as tabs

### Tabs and side-by-side view
- **One window, with tabs** in the title bar: every PDF you open (Explorer, *File › Open*, drag and drop) becomes a tab of the running window. Switch with Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp or Ctrl+1…9, close with Ctrl+W, Ctrl+F4 or a middle-click, reorder by dragging; a dot marks a tab with unsaved changes. Closing the last tab leaves the window on the start screen
- **A file is never open twice**: opening a file that is already open — even through another path, a hard link or after it was renamed — brings its tab (and its window) to the front. *Save As* onto a file open in another tab is refused
- **Side by side**: Ctrl+\\, *View › Side by side*, *Open on the right* in a tab's menu, or drop a tab on the right of the document shows two documents next to each other, each with its own zoom, scroll and page; the toolbar acts on the pane you clicked last. Drag the bar between them to resize
- **Tabs between windows**: drag a tab out of the bar to open it in its own window, or onto another PDF Rider window to move it there — unsaved annotations, undo history, form values, zoom and page come along. *Move to a new window* in the tab's menu does the same from the keyboard
- Closing a window with modified documents asks once, listing them: *Save all*, *Discard all* or *Cancel*
- Only the documents on screen and the 3 most recently used tabs stay in memory; the others reload when you come back to them

### Annotate
- **Text annotations** with full typography controls: bold, italic, underline, size, color (presets or any colour), alignment
- **Shape annotations** — rectangles and circles with stroke color
- **Highlight, underline, strike through** — pick the Highlight tool (Underline and Strike through are its styles) and select text on the page, across several lines and pages, or select the text first, then pick the tool. Each style keeps its own colour; a mark can be clicked to recolour it, deleted, undone and redone. Marks are saved as standard PDF text markup annotations (Highlight, Underline, StrikeOut), so other PDF readers show them too, stay editable in PDF Rider, and are burned in by *Flatten annotations*. Works on text recognised by OCR; highlights made by other readers are shown and kept
- **Draw freehand** — pick the Draw tool and draw on the page with the mouse, a pen or a finger: circle a figure, add an arrow, write a note in the margin. Pick a colour, a pen width and a tip: round, or the signature's calligraphy nib, thick and thin with the direction of the hand; a pen's pressure makes the line thinner or thicker. Strokes are smoothed as the signature pad smooths them, without rounding their corners, and look the same while drawn and once drawn. The strokes drawn in a row make one drawing, which can be clicked on its lines to move, resize, recolour or delete it; the eraser takes away the strokes it crosses; every stroke can be undone and redone. Drawings are saved as standard PDF Ink annotations, so other PDF readers show them too, stay editable in PDF Rider, and are burned in by *Flatten annotations*. Works on rotated pages and at any zoom. Drawing a stroke and selecting a drawing need a mouse, pen or touch screen; the Draw tool, its eraser, colour, width and undo can be reached from the keyboard
- **Sticky-note comments** — pick the Note tool and click on the page to pin a comment there, like a sticky note: a small icon that opens to show the comment on a sheet of sticky-note paper, headed by who wrote it and when, and stays out of the way the rest of the time. A note takes one of five colours (the next note takes the last one picked). A click on the icon, or Enter, shows or hides the comment; a note can be moved (drag its icon, or the arrow keys, Shift for bigger steps), edited and deleted, and every change can be undone and redone. Notes are saved as standard PDF Text annotations (sticky notes), so other PDF readers show them too, and stay editable in PDF Rider. Notes made by other readers are shown, can be edited or deleted, and are kept on save, changed in place (their author stays). A note's date is saved with it; PDF Rider never writes your name into the file. As in other readers, notes are not printed; *Flatten annotations* keeps them as notes (drawn into the page, a comment would cover it and lose its text). Pressed from the keyboard, the Note tool pins a note in view on the current page with its text box ready, and every icon is a button named after its comment for screen readers. Works on rotated pages, at any zoom and in password-protected files
- **Freehand signature** — draw with a calligraphy nib on a large, resizable pad (or insert a signature image), keep it for next time (or not); drawn signatures are placed as vectors, sharp at any size
- **Flatten annotations** — save a copy where annotations and filled form fields are burned into the pages and can no longer be edited
- **Layer management** — bring to front / send to back
- Annotations are saved as PDF metadata and **fully re-editable** on reopen

![Annotate mode: a rectangle, a circle and a text note on a report](docs/screenshots/annotations.png)

![Sign sheet: a signature drawn with the calligraphy nib, next to the quote it goes on](docs/screenshots/signature.png)

### Sign with a certificate
- **File › Sign with a certificate…** signs the document with a digital certificate: one of yours in Windows (*Personal* certificates, smart cards and ID cards included) or a **.pfx / .p12** file and its password
- A **visible signature box** — the signer's name and the date, optionally with your drawn signature — placed with a click (or Enter), or an **invisible** signature
- The signed document is saved as a **new file** ("*name* - signed.pdf" by default); the original's bytes are kept as they are and the signature is added after them (an incremental update), in the standard format for PDF signatures, PAdES B-B (`ETSI.CAdES.detached`, SHA-256)
- **The private key never leaves Windows**: Windows signs, PDF Rider only hands it the document's digest. A .pfx is read in memory, never added to your certificates or written anywhere, and its password is forgotten once the file is signed
- **No timestamp server and no network**: the signing time is your PC's clock
- **Opening a signed PDF shows its signatures** in a bar above the document: who signed, when, whether the document changed since, and whether Windows trusts the certificate (checked offline). **Saving changes to a signed document warns first** that its signatures will no longer be valid
- Works with password-protected PDFs: the signed copy keeps the password

### Edit text
- **Edit text** (its own **Edit** section in the left bar): each line of the page's text is outlined; click it, or reach it with Tab and press Enter, and type over it in place. Enter keeps the change, Escape gives it up; Undo and Redo work until you save
- The page itself changes: the old text is taken out of the page's content, not covered, and the rest of the page is left as it was
- A save with text edits writes a complete new file, so the copy does not keep the original as an earlier version from which the old line could be read back. It is not redaction: the same words elsewhere in the document (other lines, bookmarks, document properties, images, attachments) are left as they are
- The new text keeps the line's **font, size and colour** when the document's font has the characters. Fonts embedded as a subset only hold the characters the document used: for anything else the line is written in the same font installed on the computer, or else in the installed font closest to it in widths (Verdana for DejaVu Sans, for instance), embedded with only the characters it needs, and the app says so; it is drawn in that font while you type. Only fonts whose licence allows embedding are used; without one (or for invisible OCR text), a standard font (Helvetica, Times or Courier) is used. Characters that neither can write (outside Western European scripts) are refused and named
- **One line at a time**: a longer or shorter line does not push the rest of the paragraph; lines set at an angle, text drawn as shapes and pages with inline images cannot be edited
- **Save keeps the original**: the first save after editing text opens Save As with "name - edited.pdf" (the suffix follows the app's language); the tab then shows that copy. A password-protected document stays protected
- On a scanned page, only text recognised by OCR can be edited: it is invisible, so only what search and copy find changes, and the app says so
- Editing the text of a digitally signed PDF invalidates its signature: the app warns when such a document is in Edit text

### Fill forms
- **Interactive form support** — text fields, checkboxes, radio buttons
- **Keyboard navigation** between fields (Tab / arrow keys)
- Filled values are saved back into the PDF

### Compress
- **Three quality presets**: Screen (smallest), Ebook (balanced), Print (high quality)
- JPEG re-encoding, FlateDecode stream compression, metadata stripping, dead object pruning
- How much a file shrinks depends on its content: mostly on the size and quality of its images; a file of text and vectors gains little
- Saves a copy: the Save As dialog opens in the original's folder and suggests "name - compressed.pdf" (the suffix follows the app's language), so the original is kept unless you choose to replace it

![Compress PDF side sheet with the three presets](docs/screenshots/compression.png)

### Scanned documents (OCR)
- A scanned PDF (pages that are only images) opens with a bar offering **Recognize text**; nothing runs until you click it
- Text is read by **Windows' own OCR engine**, on your PC: nothing is uploaded, nothing to download. Progress shows the page being read, with *Cancel*; pages that already have text are left alone
- The text becomes **selectable and copyable** at once, laid invisibly under the scan; *Save* (Ctrl+S) or *Save As* keeps it in the PDF
- **File › Export text (.txt)…** saves the document's text in a text file
- The language is chosen in **Settings › Text recognition (OCR)** among the languages installed in Windows; *Add a language…* opens Windows' language settings
- Characters outside Western European scripts are selectable after recognition but are not yet kept when saving; a page scanned sideways must be turned first (*Pages › Rotate*)

### Clean up the scan
- **File › Clean up the scan…** (or *Scan › Clean up the scan…*) makes a scan easy to read **and keeps its layout**: pages straightened, yellowed or unevenly lit paper made white, ink darkened, specks and the scanner's dark edges removed
- Stamps, logos, signatures and drawings stay where they are; colours are kept by default, or choose *Gray* or *Black & white* (smaller files)
- A **before / after preview** of the page in view, then *Clean up and save as…*: the result is always a **new file**, "*name* (cleaned).pdf" next to the original, which is never changed; it opens in a new tab
- The text of the cleaned pages is read again (Windows' OCR, as above), so it is selectable and searchable; pages that are not scans are copied as they are
- Stored as a scanner does it: the text as a sharp black-and-white layer (CCITT G4), the colours (stamps, logos, signatures) in a small JPEG under it, the white paper not at all — a cleaned copy stays close to the original's size

### Manage pages
- *Pages* in the tool rail shows every page as a thumbnail. **Reorder** by dragging a page, or a selection of pages, to a new place (a bar marks where they will land), or from the keyboard: Ctrl+← / Ctrl+→ moves the selected pages one place, Ctrl+↑ / Ctrl+↓ one row, Ctrl+Home / Ctrl+End to the start or the end, and each move is announced to screen readers. Rotate and delete pages in the same view
- **Insert pages** from another PDF: *Insert pages…* in the bar picks a file (or drop a PDF on the thumbnails), then asks which of its pages (all, or for example `1-3, 5`) and where, before or after a page (where the file was dropped, by default). *Blank page* adds an empty page after the selected one, of that page's size. Inserted pages keep their content as Merge keeps it: text stays text, and form fields, links and PDF Rider's annotations come along. A password-protected file asks for its password (and for its owner password when it restricts what can be done with it); a damaged file is refused with the reason
- The pending changes are listed at the bottom ("page 5 moved to position 1, page 2 rotated"); *Undo* (Ctrl+Z, Ctrl+Y to redo) takes them back one at a time, *Discard* drops them all, *Apply changes* puts them in the document, which you then save
- Annotations, form fields, links and bookmarks follow their pages; a password-protected document keeps its password when saved

### Merge
- **File › Merge PDFs…**, *Merge* in the tool rail or *Merge PDFs…* on the start screen : add PDFs with the file picker or by dropping them, put them in order by dragging or with the arrows, then *Merge & Save As…*; the merged file opens in the viewer
- Pages are copied as they are — text stays text, page sizes and orientation are unchanged
- Bookmarks, form fields (a duplicate field name gets a `_2` suffix so values stay separate), links and PDF Rider's editable annotations are kept; document info comes from the first file
- Encrypted or damaged files are named in the list with the reason, before merging; a password-protected document open in a tab can be merged, and the merged file keeps its password

![Merge side sheet: three PDFs in order, with their first page and folder](docs/screenshots/merge.png)

### Images and PDFs
- **File › Create PDF from images…**, *Create PDF from images…* on the start screen, or the message shown when images are dropped on the window (they open in tabs as they are; the message offers one PDF made from them): JPEG, PNG, TIFF, BMP, GIF and WebP pictures, put in order by dragging or with the arrows; a multi-page TIFF gives one page per TIFF page
- Pages at each image's size (from the resolution recorded in the file, 96 dpi when there is none), or on **A4** or **Letter** in portrait, landscape or the orientation of each image; JPEGs are embedded as they are, without re-compressing them, and EXIF rotation is followed
- Save As suggests the first image's name in its folder; the new PDF opens in a tab, and *Recognize the text afterwards* runs Windows' OCR on it
- **File › Export pages as images…** saves every page, the current page or a range (e.g. `1-3, 8`) as **PNG** or **JPEG** at 96, 150, 300 or 600 dpi, one file per page named after the document ("*report*-01.png"), in the folder you choose; the resolution is recorded in each file, and the app asks before replacing files already there
- The images show annotations, signatures and filled form fields as the viewer does, or leave them out (*Include annotations and form fields*); password-protected documents export too

### Password-protected PDFs
- A PDF that needs a password asks for it in the app's own dialog (in every interface language); a wrong password says so and asks again, *Cancel* opens nothing. A file with only an owner password (restrictions on printing, copying…) opens without a question
- Once open, the document is used like any other: read, annotate, sign, fill, print, OCR, compress, split, merge. **What you save from it keeps its protection** — the same passwords and restrictions — so *Save* never writes it out unprotected by accident
- **File › Remove password** saves a copy without protection ("*name* - unprotected.pdf" by default); **File › Protect with password** saves a copy encrypted with **AES-256**, the password typed twice, with an optional owner password ("*name* - protected.pdf"). For a file whose permissions restrict it, both first ask for its owner password
- The password stays in memory while the tab is open: it is never logged, saved or sent. To show and edit the document, PDF Rider works on a decrypted copy in your Windows temp folder, deleted when the tab or its window closes (and at the next start if the app was stopped abruptly)

### Images and comics
- **JPEG, PNG, GIF, BMP, WebP and TIFF images** and **CBZ comics** open in a tab like a PDF: from *File › Open*, by dropping them on the window, or from Explorer's *Open with*
- An image is one page, at its size (100 % shows it pixel for pixel), turned the way its camera's EXIF orientation says; a comic is one page per image, in reading order (*page2* before *page10*), without the files the system adds (`__MACOSX`, hidden files, `ComicInfo.xml`)
- Reading works as for a PDF: page navigation, zoom and fit, rotate the view, side by side, slideshow, print
- They open **read-only**: annotate, sign, OCR, compress, split, manage pages and passwords say so and offer **Save as PDF…**, which writes "*name*.pdf" beside the original (never changed); the tab then works like any PDF
- A damaged image, a CBZ without images or protected by a password, and a CBR (RAR archive) say why they cannot be opened. **EPUB, MOBI, CBR, DjVu, XPS and CHM do not open yet**
- Converted on the PC: each file becomes a PDF in your Windows temp folder (JPEG embedded as is, other images stored losslessly), deleted when its tab closes; nothing is uploaded
- **Settings › Images and comics** adds PDF Rider to Explorer's *Open with* for these files; it never makes PDF Rider their default app (the Microsoft Store version lists them in *Open with* by itself)

### Redact
- **File › Redact…** or *Redact* in the tool rail opens a side sheet. Mark what must go: drag a box over the page, select text (it is marked when you let go), find a word or phrase and *Mark all* its occurrences, or *Mark the whole page*. The marks are listed, each with a button to remove it
- **Apply redactions…** saves a new file ("*name* - redacted.pdf" by default; the open document is never replaced). Under each mark, the text, images (only the pixels under the mark) and drawings are **removed from the page content**, not just covered, and a black box is drawn in their place: text extraction, search and copy find nothing there. The rest of the page stays as it was — text remains text
- Annotations and form fields under a mark are removed, as are PDF Rider's own annotations there. The text the marks covered is taken out of the document's properties (title, subject…), bookmarks, alternate texts and PDF Rider's notes elsewhere in the document; XMP metadata and earlier revisions of the file are not carried over
- When what is under a mark cannot be cut out exactly (a font whose letter widths cannot be read, an image in a format that cannot be edited), the page has to be saved as a picture: PDF Rider names those pages and asks before saving anything. The copy is read back once written and is not kept if a marked character is still found under a mark
- Works with password-protected PDFs: the redacted copy keeps the protection. Everything happens on your PC, offline; it can be used from the keyboard (find, mark the page, remove) and with a screen reader

### Internationalized
- **20 languages** — switch instantly in Settings, no restart required
- UI fully translated: English, Français, 中文, हिन्दी, Español, العربية, বাংলা, Русский, Português, اردو, Bahasa Indonesia, Deutsch, 日本語, Kiswahili, मराठी, తెలుగు, Türkçe, தமிழ், Tiếng Việt, 한국어

![Settings in German](docs/screenshots/i18n.png)

### Light, dark or automatic theme
- **Settings › Theme**: *Auto* (the default) follows Windows' app mode and switches live when it changes; *Light* and *Dark* stay put whatever Windows says
- The whole interface follows — title bar, menus, tool rail, welcome screen, side sheets, page manager and settings, and the window's system menu (Alt+Space) even when Windows uses the other mode — and the saved theme is applied before the first paint, so there is no flash on startup
- PDF pages keep their own colours: documents are never inverted

![Light theme](docs/screenshots/light-theme.png)

### Look and feel
- PDF Rider's own frame: a title bar with the menus and the tabs, and a **tool rail** with every tool (Read, Annotate, Sign, Pages, Split, Merge, Compress, Scan, Print, Present, Settings) one click away
- Tools open in a **side sheet** next to the document instead of a dialog over it; Manage pages and Settings take over the work area
- The context bar holds page navigation, zoom, fit, rotate, undo/redo and *Save*, which shows a dot when there are unsaved changes
- Every feature works from the keyboard (shortcuts unchanged, arrow keys in the menus and the rail, Esc closes a sheet), with screen-reader labels and Windows high-contrast support
- Windows 11 snap layouts: press **Win+Z** (the maximize button is drawn by the app, so hovering it does not open them); dragging to screen edges and Win+arrows work as usual
- **Settings › About**: the author, the version (as the app reports it) and the release date, written in the interface language, with links to the source code and the MIT licence
- Display font: [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (SIL Open Font License 1.1, `public/fonts/OFL.txt`)

### Windows integration
- **Set as default PDF handler** directly from the app — no admin rights required
- **Print** silently from the command line (`pdf-rider-portable.exe --print file.pdf [more.pdf …]`) to the default printer
- **Print several PDFs from File Explorer**: select them, right-click › *Print* (when PDF Rider is the default PDF app). Explorer starts one process per file; they hand their file to the first one, which prints them one after another and reports any failure in a single dialog
- Registers both open and print verbs: in HKCU for the portable exe (Settings › *Set as default*), by the installer for the setup version, and in the package manifest for the Microsoft Store (MSIX) version
- **Print preview**: the Print sheet shows each sheet as it will come out, with the printer's real margins; each sheet takes its page's orientation automatically (a landscape page prints on a landscape sheet)
- **Store rating, rarely** (Microsoft Store version only, never the portable exe or the installer): after the third task that worked (a document saved after placing a signature, a merge, a text recognition), a small card at the bottom right asks for a rating, once, then at most once more four months later. *Rate* opens the Store's own rating dialog (or its review page when the dialog cannot start); *Don't ask again* and the close button dismiss it; it goes away by itself after 30 s. Nothing is offered in exchange, and whatever the stars, every rating goes to the Store
- Printing is done in-process (GDI), so it does not depend on the default PDF app or any other installed tool; print errors name the cause and what to do (printer not installed, no default printer, spooler stopped, …) with the Windows error code

---

## Download

**[→ Get it from the Microsoft Store](https://apps.microsoft.com/detail/9NJD0V2MC740)** (recommended: signed, and updates by itself)

Three ways to get it, all free (sizes of v1.0.1):

| | Size | |
|---|---|---|
| **[Microsoft Store](https://apps.microsoft.com/detail/9NJD0V2MC740)** | 3.6 MB package (MSIX) | Installs and updates through the Store |
| **Installer** (`pdf-rider-<version>-win-x64-setup.exe`, on the [releases page](https://github.com/pleymor/pdf-rider/releases/latest)) | 3.0 MB | Installs for your user and registers PDF Rider as a PDF app; uninstall from Windows' *Installed apps* |
| **Portable** (`pdf-rider-portable-<version>-win-x64.exe`, on the [releases page](https://github.com/pleymor/pdf-rider/releases/latest)) | 6.7 MB | No installer: drop it anywhere and run it |

Windows 10 or 11, 64-bit (x64). The app draws its interface with Microsoft Edge WebView2, which is part of Windows 11 and of up-to-date Windows 10; if it is missing, the installer downloads it and the portable exe needs it installed first ([from Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/)). The installer and the portable exe are not code-signed yet (v1.1.0 included; see [docs/code-signing.md](docs/code-signing.md)), so Windows SmartScreen may warn before running them; the Store package is signed by the Store, which is why it is the recommended download.

Not yet in winget, Scoop or Chocolatey. Their manifests are ready in [packaging/](packaging/). To install the portable exe with Scoop now: `scoop install https://raw.githubusercontent.com/pleymor/Pdf-Rider/main/packaging/scoop/pdf-rider.json`.

---

## Contributing

PDF Rider is built with **Rust + TypeScript + Tauri v2**. The codebase is intentionally small and straightforward. Contributions are welcome.

### Prerequisites

| Tool | Minimum version | Install |
|------|----------------|---------|
| Rust (stable) | 1.77 | [rustup.rs](https://rustup.rs) |
| Node.js | 18 | [nodejs.org](https://nodejs.org) |
| Tauri CLI | 2.x | `cargo install tauri-cli` |
| Visual Studio Build Tools | 2019+ | [visualstudio.microsoft.com](https://visualstudio.microsoft.com/visual-cpp-build-tools/) |

> **Platform**: Windows only (the portable `.exe` uses Windows-specific APIs for printing and file association).

### Build

```bash
# Clone
git clone https://github.com/pleymor/pdf-rider.git
cd pdf-rider

# Install JS dependencies
npm install

# Run in development (hot-reload frontend, auto-rebuild Rust on change)
npm run tauri dev

# Build a release portable executable
npm run tauri build
# Output: src-tauri/target/release/pdf-rider-portable.exe
```

### Architecture

```
pdf-rider/
├── src/                        # TypeScript frontend (Vite + PDF.js)
│   ├── main.ts                 # App entrypoint, event wiring
│   ├── tauri-bridge.ts         # All invoke() wrappers with types
│   ├── titlebar.ts             # Custom title bar: caption buttons, file name
│   ├── menus.ts                # Menu definitions (labels, shortcuts, events)
│   ├── toolbar.ts              # Title-bar menus and the context bar
│   ├── rail.ts                 # Tool rail
│   ├── sheet.ts                # Side sheet (focus trap, Esc) used by the tools
│   ├── shortcuts.ts            # Keyboard shortcuts
│   ├── compress-modal.ts       # Compress sheet (likewise *-modal.ts for each tool)
│   ├── ocr.ts                  # OCR: scanned pages, rendering for the engine, word placement, text export
│   ├── ocr-bar.ts              # The bar over a scanned document (offer, progress, Cancel)
│   ├── text-edit.ts            # Edit text: pending edits, which font a new text can use, the edited copy's name
│   ├── text-edit-layer.ts      # Edit text: the line buttons and the field over a page
│   ├── cleanup.ts              # Clean up the scan: scanned pages, rendering, placement, run
│   ├── clean-sheet.ts          # The Clean up sheet (colours, before / after, progress)
│   ├── signature-ink.ts        # Signature strokes: capture, smoothing, calligraphy nib, vector geometry
│   ├── i18n.ts                 # 20-language translation table
│   ├── i18n-rider*.ts          # Strings added by the redesign, in the 20 languages
│   ├── about.ts                # Settings › About: version (read at run time), release date
│   ├── store-rating.ts         # When to ask for a Store rating (Store build only, rarely)
│   ├── rating-prompt.ts        # The Store rating card
│   ├── build-info.ts           # Release date stamped at build time (used by vite.config.ts)
│   └── styles/app.css          # All styles
├── src-tauri/
│   ├── src/
│   │   ├── lib.rs              # App state, Tauri setup, command registration
│   │   ├── commands/           # Tauri command handlers (one file per feature)
│   │   │   ├── compress.rs     # compress_pdf command
│   │   │   ├── pdf.rs          # get_page_count, save_annotated_pdf, read_annotations, list_page_text
│   │   │   ├── ocr.rs          # ocr_languages, ocr_page, add_ocr_text, text export
│   │   │   ├── cleanup.rs      # clean_preview, clean_page, write_cleaned_pdf
│   │   │   ├── dialog.rs       # open/save dialog commands
│   │   │   ├── rating.rs       # Store rating dialog (StoreContext, Store build only)
│   │   │   └── shell.rs        # print, URL open, file association
│   │   └── pdf/
│   │       ├── compress.rs     # PDF compression logic (lopdf)
│   │       ├── system_font.rs  # Edit text: the installed font for a missing character, embedded as a subset
│   │       └── text_edit.rs    # Edit text: the lines of a page's content, rewritten with the edits
│   └── Cargo.toml
├── store/listing/              # Microsoft Store listing as code (texts and media, 20 languages)
├── scripts/store/              # Store submission through the submission API (run by CI)
├── scripts/social-preview.mjs  # GitHub social preview image (docs/social-preview.png)
├── scripts/winget/             # winget-pkgs update of a new release (run by CI)
├── scripts/signing/            # Signature status of the release exes (run by CI)
├── .github/actions/sign-windows/ # Code signing through SignPath, a no-op without its secret
├── packaging/winget/           # The winget manifest first submitted (Pleymor.PDFRider)
├── docs/press/                 # Press kit, English and French (links checked by scripts/press/__tests__/)
├── e2e/                        # Browser end-to-end checks (signature pad, rotated pages, viewer scrollbars, text selection, text markup, freehand drawing, sticky notes, printed annotations, certificate signatures, performance)
├── specs/                      # Feature specifications (one folder per feature)
└── index.html                  # Single-page app shell
```

**How a feature works end-to-end:**
1. User clicks a menu entry or context-bar button → `toolbar.ts` emits a typed event (rail tools go through `rail.ts`)
2. `main.ts` handles the event, calls a wrapper in `tauri-bridge.ts`
3. `tauri-bridge.ts` calls `invoke("command_name", { ...args })`
4. Tauri routes to the matching `#[tauri::command]` fn in `commands/`
5. The Rust handler processes the PDF (via `lopdf` or the filesystem) and returns a result
6. The result is displayed as a toast or used to update the UI

### Code quality checks

Run these before opening a PR — both must pass:

```bash
# Rust: lints and type checks
cd src-tauri && cargo clippy -- -D warnings

# TypeScript: type checks (no emit)
npx tsc --noEmit
```

After changing the signature pad, also run its end-to-end check. It draws loops, corners and fast strokes on the real pad in Chromium, then measures the ink against the input path on the pad, in the placed image and in a PDF stamped by the Rust writer:

```bash
npx playwright-core install chromium   # once, or point CHROMIUM at a Chromium binary
npm run e2e:signature
```

After changing how annotations are placed, drawn or written (overlay, coordinates, the Rust writer, flattening), run the rotated pages check. It builds synthetic pages with a `/Rotate` of 0, 90, 180 and 270 (on the page, as an indirect object, inherited from the page tree, with boxes whose origin is not 0,0, and an upright page turned in the viewer), places an image signature, a drawn signature and a typed text on each in Chromium, saves and flattens them with the Rust writer, and fails if any of them is not upright on screen, in the saved file seen by another viewer, reopened in the app, in the print rendering or in the flattened copy (from WSL, set `CARGO` as for the signature check):

```bash
npm run e2e:rotation
```

After changing Redact (`src-tauri/src/pdf/redact/`, `src/redact*.ts`), run the redaction check. In Chromium it marks a synthetic two-page letter (a found name on both pages, a box dragged over a drawing, a selected word, a page marked from the keyboard), checks what the app sends to the Rust side and that a page which must become a picture is announced first and drawn with its marks black; the Rust redaction then writes the files, and the check fails if the marked name is still found by pdf.js or anywhere in the files' bytes, metadata included, or if the rest of the page is no longer text (from WSL, set `CARGO` as for the signature check). CI runs the browser stage; `cargo test` covers the redaction engine itself (`src-tauri/src/pdf/redact/tests.rs`):

```bash
npm run e2e:redact
```

After changing the viewer's layout (page sizes, text or link layers, reflow), run the scrollbar check. It opens the real viewer in Chromium on a synthetic PDF whose text items run past the page edge, scrolls through it and fails if a horizontal scrollbar shows up at the default zoom, if a resize that changes only the height re-renders the pages, or if a pixel-ratio change does not (`PDF=path/to/file.pdf` checks a local file instead):

```bash
npm run e2e:hscroll
```

After changing the text layer or its styles (spans, selection colour, layer order), run the selection check. It opens the real viewer in Chromium on synthetic pages (one line, text set word by word, a justified paragraph, tight leading, mixed fonts and sizes on a line, monospace, a scaled CTM), selects their text, with a range and with the mouse, at 80, 100 and 150 % zoom, display scales of 100, 125 and 150 % and both themes, and compares the page with and without the selection. It fails if any part of the highlight is painted twice (darker where the boxes of two spans overlap), if the page's text does not stay visible under it, or if a page carries a second text layer or repeated spans (`QUICK=1` checks one zoom and scale, `SHOTS=folder` saves each selected page, `PDF=path/to/file.pdf` checks a local file). `npm run e2e:tabs` checks the same in split view:

```bash
npm run e2e:selection
```

After changing printing, annotation drawing or form fields, run the print check. It opens the real viewer in Chromium on a synthetic PDF carrying a highlight and an ink drawing from another tool, a text field and a checkbox filled in the app, and PDF Rider's rectangle, circle, text and image and drawn signatures, then fails if any of them is missing from the print preview or from the page image sent to the printer:

```bash
npm run e2e:print-annotations
```

After changing text markup (selection to quads, the overlay, the Rust writer, flattening), run the markup check. It marks text in the real viewer in Chromium with the Highlight tool (two lines dragged over, then Underline and Strike through, then a selection across two pages made before picking the tool, then the invisible words text recognition puts under a scanned page) and fails if a mark is not one quad per line on its text, if the page does not show it (with the text still dark under a highlight), or if it cannot be selected, recoloured and deleted. `e2e/markup.sh` then saves and flattens the marked document with the Rust writer and checks that pdf.js alone, without PDF Rider's overlay, shows every mark in its colour (from WSL, set `CARGO` as for the signature check):

```bash
npm run e2e:markup
e2e/markup.sh
```

After changing freehand drawing (pointer input, the overlay, the eraser, the Rust writer, flattening), run the drawing check. It draws in the real viewer in Chromium with the Draw tool, with a mouse, a pen whose pressure rises along the line, and a finger, at 100 and 200 % zoom and on a page turned by `/Rotate 90`, and fails if a stroke is not under the pointer in PDF space, if the line is not thicker where the pen pressed harder, if a finger scrolls the document instead of drawing, if the eraser takes more or less than the stroke it crosses, if a drawing cannot be selected on its line, recoloured, made thicker, deleted and brought back with undo, if a stroke drawn after one on another page joins an older drawing, if a nearly flat line bends or moves when its corner is dragged sideways, if the line changes when the mouse lifts, or if the calligraphy nib does not draw thin along its slant and thick across it. `e2e/ink.sh` then saves and flattens the drawn document with the Rust writer and checks that pdf.js alone, without PDF Rider's overlay, shows every stroke in its colour (from WSL, set `CARGO` as for the signature check):

```bash
npm run e2e:ink
e2e/ink.sh
```

After changing sticky notes (the Note tool, the note layer, the Rust writer, flattening), run the notes check. It pins notes in the real viewer in Chromium with the Note tool, with the mouse and from the keyboard, at 100 and 200 % zoom and on a page turned by `/Rotate 90`, and fails if a note's icon is not where the page was clicked (in PDF space and on screen), if it is not an upright button named after its comment that says whether it is open, if a click, Enter or Escape does not show or hide the comment, if dragging or the arrow keys do not move it, if Delete does not delete it, if any of these is not undone and redone one step at a time, or if the note pinned from the keyboard is out of view or its text box is not focused. `e2e/notes.sh` then saves and flattens the document with the Rust writer and checks that pdf.js alone, without PDF Rider's overlay, reads every note as a standard Text annotation with its comment, on its spot, without the Print flag (from WSL, set `CARGO` as for the signature check):

```bash
npm run e2e:notes
e2e/notes.sh
```

After changing the context bar (its controls, labels or styles), run the annotation toolbar check. It shows the real context bar in annotate mode above a synthetic PDF, with no style, shape, text, markup and pen styles, in several languages, at window widths from 1600 down to 640 px and display scales of 100, 125 and 150 %, then fails if a control is cut off, outside the window or covered by another, if a control is neither in the bar nor in its "More" (…) panel, if that panel opens outside the window, or if the wide layout changes where it fits (`SHOTS=folder` saves a screenshot of the bar for each width and scale):

```bash
npm run e2e:annot-toolbar
```

After changing Manage pages, run the reorder check. It opens a synthetic five-page PDF in the real app page in Chromium (the Rust side faked), drags a page and a selection of pages to new places, moves a page with Ctrl+←, undoes with Ctrl+Z and the *Undo* button, cancels a drag with Esc, then applies, and fails if the order shown, the pending changes, the screen-reader announcement, the order sent to the Rust side or the reopened document is wrong (`SHOTS=folder` saves a screenshot during the drag). The Rust tests check the saved file (`cargo test order`):

```bash
npm run e2e:reorder
```

After changing how pages are inserted, run the insert check. It opens a synthetic five-page PDF in the real app page in Chromium (the Rust side faked), inserts pages 2 and 3 of another file before page 1, a blank page after page 3, the pages of a password-protected file (a wrong password first), tries a damaged file, drops a file on page 2, undoes with Ctrl+Z, then applies, and fails if the thumbnails, the pending changes, the screen-reader announcements, the password and error messages, the pages sent to the Rust side or the reopened document are wrong (`SHOTS=folder` saves a screenshot of the insert sheet). The Rust tests check the saved file (`cargo test insert`):

```bash
npm run e2e:insert
```

After changing the window frame (title bar, tool rail, context bar, side sheets, welcome screen, settings or Manage pages), run the small-window check. It mounts the app's real markup in Chromium, sized to the minimum window size set in `src-tauri/tauri.conf.json` (`minWidth` × `minHeight`, currently 560 × 360, in logical pixels, so the same CSS size at every display scale) and a few larger sizes, at 100, 125 and 150 % scale, in English, French and Russian. It then fails if, in any view, a window button is not whole in the window, a control is cut off by a part that does not scroll or lies outside the window, controls of the context bar cover one another, or a title-bar menu or the "More" (…) panel opens outside the window (`MIN_W`/`MIN_H` check another minimum, `SHOTS=folder` saves a screenshot of each view at the minimum size):

```bash
npm run e2e:small-window
```

After changing Settings › About or how the release date is stamped, run the About check. It shows the settings page in Chromium, with the app's version answered as Tauri answers it (`tauri.conf.json`'s `version`), for a release build and a development build, in nine languages, in the light and dark themes, at the full and the minimum window size. It fails if the author, the version or the date (in the language's long format) is missing or wrong, a label is untranslated, the section does not fit, text or links fall under 4.5:1 contrast, or a link does not open in the browser through `open_url` (`SHOTS=folder` saves screenshots):

```bash
npm run e2e:about
```

After changing how password-protected PDFs are opened or saved (`src-tauri/src/pdf/protect.rs`, the password dialog, `tab.lock`), run the password check **on Windows, against the real app** (a build that embeds the frontend: `npm run build`, then `cargo build --features tauri/custom-protocol` in `src-tauri`). It writes PDFs encrypted with RC4 128-bit, AES-128 and AES-256 user passwords and one with only an owner password (`e2e/encrypted-pdfs.mjs`), opens them as Explorer does and checks the password dialog (wrong password, Cancel, owner-only files open without a question), that Save, Compress, Split, Merge and Print to PDF keep the password, *Remove password* and *Protect with password* (AES-256), and that no decrypted copy is left in the temp folder once the tabs are closed. Run it with Windows' node; it answers Windows' Save As dialog itself:

```bash
node e2e/password-app.e2e.mjs path\to\pdf-rider-portable.exe
```

After changing signing with a certificate (`src-tauri/src/pdf/certsign.rs`, `src-tauri/src/certsign_win.rs`, `src/cert-sign.ts`), run its checks. In Chromium, the Sign sheet and the signatures bar from the keyboard, in a small window and in three languages, and the signature box in other scripts (also run by CI):

```bash
npm run e2e:certsign
```

On Windows from WSL (it needs `openssl`), signed samples written by the Rust code (visible, on a turned page, invisible, ECDSA, with a cross-reference stream and a form, signed twice, password-protected) checked with OpenSSL against the test certificates of `src-tauri/tests/fixtures/certsign/`: the signature, SHA-256, the signing certificate attribute, the byte range and that a changed byte is caught:

```bash
npm run e2e:certsign-verify
```

And on the real app (Windows' node, a build that embeds the frontend; it answers Windows' Open and Save As dialogs itself): a visible and an invisible signature with the test .pfx, the copy's bytes and signature, the signatures bar, the warning on Save, a protected PDF:

```bash
node e2e/certsign-app.e2e.mjs path\to\pdf-rider-portable.exe
```

After changing how images and comics are opened (`src-tauri/src/formats/`, `src/formats.ts`, the read-only tabs), run the formats check **on Windows, against the real app** (built as for the password check). It draws PNG, JPEG (with an EXIF orientation), WebP, GIF and BMP images and writes a CBZ, opens them as Explorer does, and checks that each opens in its own tab with its pages drawn and in reading order, that the slideshow and rotation work, that Annotate and Compress say the file is read-only and offer *Save as PDF…*, that *Save as PDF* writes "*name*.pdf" beside the image, that a damaged image, an empty CBZ and a CBR say why they cannot be opened, and that the temp PDFs are gone once the tabs are closed. It answers Windows' Save As dialog with keystrokes; `NO_DIALOGS=1` skips that step when the desktop is in use:

```bash
node e2e/formats-app.e2e.mjs path\to\pdf-rider-portable.exe
```

After changing Create PDF from images or Export pages as images (`src-tauri/src/pdf/images.rs`, `src/images-sheet.ts`, `src/export-images-sheet.ts`, `src/image-export.ts`), run the conversion check. It opens the real app's frontend in Chromium with the backend answered by the script: images dropped on the start screen, their order, page size and orientation, Save As, the new tab and OCR; then pages 2-3 exported as PNG at 150 dpi, with and without an annotation, the question before replacing a file, the current page as a 300 dpi JPEG, and the menu in French:

```bash
npm run e2e:convert
```

Then on Windows, against the real app (a build that embeds the frontend, as for the password check), with Windows' node: it picks a JPEG, a PNG and a two-page TIFF in Windows' Open dialog, checks the PDF written (Letter landscape pages, the JPEG embedded as it is) and the PNGs exported from it (size, resolution, names, the question before replacing). It brings its windows to the front and types into Windows' dialogs, so run it on a desktop nobody is using:

```bash
node e2e/convert-app.e2e.mjs path\to\pdf-rider-portable.exe
```

After changing how the viewer renders pages (pre-rendering, releasing far pages, the render queue, page sizes), run the performance check. It opens the real viewer in Chromium at 150 % scale on synthetic PDFs built on the fly, then fails if scrolling a 200-page document at 6000 px/s shows a blank page in more than 10 % of the frames, if its canvases hold more than 250 MiB while it is scrolled to the end, or if a 120-page document of mixed page sizes, opened at page 80, has a page at the wrong size or moves the page on screen once its page sizes are read. The full benchmark it comes from (opening and scrolling times per stage, memory, real app on Windows) is in `e2e/perf/` and [docs/perf-checkup.md](docs/perf-checkup.md):

```bash
npm run e2e:perf
```

It also checks that the text, link and form layers, built just after a page is drawn, are there, and that after quick zooms there is one set of them at the final size.

JPEG images are decoded by the browser's decoder, behind a guard (`src/jpeg-decoder-guard.ts`) for the cases where it would draw differently from pdf.js. After changing the guard or upgrading pdf.js, compare the rendering of 16 kinds of JPEG (grayscale, CMYK, progressive, ICC profiles, EXIF orientation, masks…) with pdf.js's own decoder. It needs Python with Pillow:

```bash
python3 e2e/perf/jpeg-variants.py e2e/out/jpeg-variants   # once
node e2e/perf/jpeg-decoder.e2e.mjs
```

The **CI** workflow (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`: on Windows, in two parallel jobs, the frontend tests and build with `cargo clippy -- -D warnings`, and `cargo test` (including the printing tests against the real print spooler); on Linux the browser end-to-end checks above (the signature check's `draw` stage only, the `stamp` stage needs the Rust writer).

The **Packaging** workflow (`.github/workflows/packaging.yml`) runs on pull requests that touch `packaging/scoop`, `packaging/chocolatey` or `scripts/chocolatey`. On Windows it installs, starts, updates and uninstalls the Scoop manifest and the Chocolatey package, and runs Scoop's bucket tests and checkver (see [packaging/scoop](packaging/scoop/README.md) and [packaging/chocolatey](packaging/chocolatey/README.md)).

### Releasing

GitHub > **Actions** > **Bump & Release** > **Run workflow**, choose `patch`, `minor` or `major`. The workflow builds the portable exe, the installer and the MSIX (`build-msix.ps1`), pushes the tag, creates the GitHub release with generated notes, then submits to the Microsoft Store (app `9NJD0V2MC740`) through the submission API (`scripts/store/store-submit.js`):

- the MSIX **and the Store listing** of the 20 languages: texts, screenshots with captions, logos, super hero art, trailers and certification notes from `store/listing/` (see [store/listing/README.md](store/listing/README.md)), "What's new" from the release notes;
- it commits the submission and polls it until certification. No Partner Center step is needed. Edit the listing in `store/listing/`, not in Partner Center: a submission changed there can no longer be committed through the API.

The Store step is non-blocking: if it fails, the release stays published and **Publish to Microsoft Store** retries it (`gh workflow run store-publish.yml -f tag=vX.Y.Z`). That workflow also runs when a person publishes a release; releases created by the workflows themselves do not trigger it, so nothing is submitted twice. Inputs of both workflows: `update_listing` (default on; unchecked, only the package is sent with `msstore publish` and the listing stays as it is) and `replace_pending` (lets the run delete a pending draft that the pipeline did not create; a submission already in certification is never deleted). The repository variable `STORE_UPDATE_LISTING=false` switches every run to package only.

Settings › About shows the release date: both release workflows set `PDF_RIDER_RELEASE=true` on their build step, and `vite.config.ts` then stamps the day of the build (UTC) into the app (`src/build-info.ts`; `PDF_RIDER_RELEASE_DATE=YYYY-MM-DD` sets another day). Any other build says *Development build* with the date of its last commit. The version shown is the one the app reports at run time (`tauri.conf.json`, set by the workflow).

**winget** (`Pleymor.PDFRider` in [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs)): after the GitHub release, both release workflows run `scripts/winget/winget-update.ps1`, which opens the new version's pull request with Microsoft's `wingetcreate update` (the previous manifest is the template; the installer URL, its SHA256, the release date and the release notes link change). Skipped for a pre-release, does nothing without the `WINGET_TOKEN` secret, and non-blocking; **Update winget** retries it (`gh workflow run winget.yml -f version=X.Y.Z`). The winget-pkgs maintainers still review and merge each pull request. The first manifest submitted by hand is kept in [packaging/winget/](packaging/winget/).

**Chocolatey** (`pdf-rider`, [packaging/chocolatey/](packaging/chocolatey/README.md)): after the GitHub release, both release workflows run `scripts/chocolatey/choco-pack.ps1 -Push`. It builds the package around the release's portable exe and pushes it to the Community Repository for moderation. Skipped for a pre-release, does nothing without the `CHOCOLATEY_API_KEY` secret, and non-blocking; **Update Chocolatey** retries it (`gh workflow run chocolatey.yml -f version=X.Y.Z`).

**Scoop** ([packaging/scoop/](packaging/scoop/README.md)): no release step. The manifest's `checkver` and `autoupdate` let a bucket update it.

**Code signing** of the installer and the portable exe ([docs/code-signing.md](docs/code-signing.md)): after the build, both release workflows have the app exe signed through SignPath, rebuild the installer around it, then have the installer signed; each signing request waits for its approval in SignPath. Without the `SIGNPATH_API_TOKEN` secret these steps do nothing and the files stay unsigned; the job summary shows the signature status of both files either way. Variables: `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG`.

Secrets: `MICROSOFT_STORE_TENANT_ID`, `MICROSOFT_STORE_CLIENT_ID`, `MICROSOFT_STORE_CLIENT_SECRET` (an Entra app with the **Manager** role in Partner Center); `WINGET_TOKEN` (a classic GitHub token with the `public_repo` scope, of the account whose fork of winget-pkgs carries the pull requests; `wingetcreate` creates the fork if needed); `CHOCOLATEY_API_KEY` (the API key of the Chocolatey account that owns `pdf-rider`, set once the first version is approved).

Check the listing offline (limits, image sizes, payload, zip; no network):

```bash
node scripts/store/store-submit.js --dry-run [--msix file.msix] [--release-notes notes.md] [--out dir]
```

### Repository social preview

The image shown when the repository is linked (GitHub > **Settings** > **Social preview**) is `docs/social-preview.png`, 1280 × 640: the Store super hero art with the app's name and a one-line description. It is not set by any workflow: after changing the hero art, render it again and upload it there by hand.

```bash
node scripts/social-preview.mjs [out]   # default docs/social-preview.png; CHROMIUM=<path> for another Chromium
```

### Branching & commit conventions

| What | Convention |
|------|-----------|
| Branch name | `NNN-short-description` (e.g. `004-dark-mode`) |
| Commit message | Imperative, present tense: `Add dark mode toggle` |
| One commit per PR | Squash before merging |
| PR title | Same as the squashed commit message |

Feature branches are numbered sequentially. Pick the next available number from the existing `specs/` directories.

### Opening a PR

1. Fork the repo and create a branch from `main`
2. Make your changes — keep PRs focused on a single feature or fix
3. Run `cargo clippy` and `tsc --noEmit`, fix any warnings
4. Open a PR with a clear description of **what** and **why**
5. Link the relevant spec from `specs/` if one exists

### Good first issues

Check the [open issues](https://github.com/pleymor/pdf-rider/issues) — issues labeled [`good first issue`](https://github.com/pleymor/pdf-rider/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) are a great place to start.

---

## Press

The [press kit](docs/press/README.md) ([en français](docs/press/README.fr.md)) gathers what a blog, a video or a software directory needs: facts, short and long pitches in English and French, logos, light and dark screenshots, the trailer, and the features with their limits. Questions go to the [issues](https://github.com/pleymor/Pdf-Rider/issues).

---

## License

MIT — see [LICENSE](LICENSE) for details.
