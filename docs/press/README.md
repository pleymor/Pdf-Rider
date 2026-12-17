# PDF Rider press kit

**English** · [Français](README.fr.md)

Everything needed to write about PDF Rider, on one page: facts, pitches, logos, screenshots, the trailer, and what the app does and does not do. Accurate for **version 1.1.0** (16 December 2026). Every claim can be checked in this repository's source code, on the [releases page](https://github.com/pleymor/Pdf-Rider/releases) (dates and download sizes) or on the [Microsoft Store listing](https://apps.microsoft.com/detail/9NJD0V2MC740).

**Questions, interviews, a review copy?** There is nothing to buy, so no review copy is needed. Ask anything in a [GitHub issue](https://github.com/pleymor/Pdf-Rider/issues/new) on this repository: the answer will be public too.

---

## At a glance

| | |
|---|---|
| **Name** | PDF Rider (two words) |
| **What** | A PDF reader for Windows that also annotates, signs, fills forms, merges, splits, compresses and turns scans into text |
| **Developer** | Pleymor |
| **Version** | 1.1.0, released 16 December 2026; 1.0.0 was released on 15 December 2026 |
| **Platform** | Windows 10 and 11, 64-bit (x64) only. The Store package needs Windows 10 version 2004 or later |
| **Price** | Free. No account, no subscription, no in-app purchase, no ads |
| **License** | MIT, source code on [GitHub](https://github.com/pleymor/Pdf-Rider) |
| **Get it** | [Microsoft Store](https://apps.microsoft.com/detail/9NJD0V2MC740) (3.7 MB package), or from the [releases page](https://github.com/pleymor/Pdf-Rider/releases/latest): installer (3.0 MB) or portable executable that needs no install (6.7 MB) |
| **Privacy** | No telemetry. The app makes no network requests of its own: its content security policy (`src-tauri/tauri.conf.json`) allows none. Text recognition uses the engine built into Windows, on the PC |
| **Interface languages** | 20: English, French, Chinese, Hindi, Spanish, Arabic, Bengali, Russian, Portuguese, Urdu, Indonesian, German, Japanese, Swahili, Marathi, Telugu, Turkish, Tamil, Vietnamese, Korean |
| **Built with** | Rust and TypeScript on Tauri 2 (Microsoft Edge WebView2), PDF.js for rendering, lopdf for writing PDFs |

---

## Pitch

### Short (one paragraph)

PDF Rider is a free and open-source PDF reader for Windows. Besides reading, it annotates, signs, fills forms, merges, splits and compresses PDFs, and turns scanned pages into selectable text with the OCR engine built into Windows. Everything happens on your PC: no account, no subscription, no telemetry. It weighs 3 MB as an installer.

### Long

Most people need a few things from a PDF app: read the document, fill in a form, sign it, maybe merge two files or make one small enough to email. Free readers often keep some of these, such as text recognition, merging or compression, for a paid subscription, and online tools ask you to upload your documents to someone else's server.

PDF Rider does them on your PC, for free. It is a small Windows app (a 3 MB installer, a 6.7 MB portable executable, or the Microsoft Store) that opens every PDF as a tab of one window, shows two documents side by side, and keeps its tools in a rail next to the page. You can add text, rectangles and circles that stay editable, highlight, underline or strike through the text of a page, draw freehand with the mouse, a pen or a finger, draw a signature with a calligraphy pen, fill form fields, merge and split files, compress with three presets, reorder, insert, rotate or delete pages, print with a real preview, or show a PDF as a full-screen slideshow.

Scanned documents get special care. A scanned PDF opens with an offer to recognize its text; Windows' own OCR engine reads the pages locally, and the text becomes selectable and copyable, and is saved in the PDF. *Clean up the scan* straightens the pages, whitens yellowed paper and removes specks and dark edges, keeping the layout, stamps and signatures, in a new file next to the original.

The app has no account, no ads and no telemetry, and makes no network requests of its own. It speaks 20 languages, follows Windows' light or dark mode, works entirely from the keyboard and supports screen readers and high contrast. The source code is on GitHub under the MIT license.

What it is not: PDF Rider runs on Windows only, it edits the text already in a PDF one line at a time only (no reflow of paragraphs, no editing of images), and it signs with a certificate but does not make qualified electronic signatures under eIDAS by itself. The limits are listed below.

---

## Features

**Read**
- Crisp pages at any zoom (PDF.js rendering), fit to width or height, rotation, keyboard navigation
- Tabs in one window; a file is never opened twice; drag a tab out to give it its own window
- Two documents side by side, each with its own zoom, page and scroll
- Full-screen slideshow, advancing by hand or by itself
- Images (JPEG, PNG, GIF, BMP, WebP, TIFF) and CBZ comics open in a tab too, read-only, one page per image in reading order; save one as a PDF to annotate or sign it

**Annotate, sign, fill**
- Text annotations (bold, italic, underline, size, colour, alignment), rectangles and circles, still editable when the file is reopened
- Highlight, underline or strike through the page's own text, across several lines; saved as standard PDF annotations, so other PDF readers show them too
- Draw freehand on a page with the mouse, a pen (its pressure sets the line's thickness) or a finger, and erase stroke by stroke; saved as standard PDF ink annotations, so other PDF readers show them too
- Sticky-note comments: pin a comment to a spot on the page, shown as a small icon that opens on a click; saved as standard PDF notes, so other PDF readers show them too, and not printed; notes made in other readers are shown and kept
- Signature drawn with a calligraphy pen on a large pad, or from an image; drawn signatures are placed as vectors, sharp at any size, and can be kept for next time
- Sign with a certificate: from Windows (smart cards included) or a .pfx file, with a visible box or invisibly, in a new file (PAdES, the private key never leaves Windows, no timestamp server); a signed PDF shows who signed it and whether it changed since
- Flatten annotations: a copy where annotations and filled fields can no longer be edited
- Edit text: a line of the page's own text is edited in place, in its font, size and colour when the font has the characters (otherwise the same font installed on the computer, or the closest one, embedded, and the app says so); the old text is taken out of the page, and the first save goes to a copy, "name - edited.pdf"
- Redact: mark areas, selected text or every occurrence of a word, then save a new file where the text, images and drawings under the marks are removed from the page (not just covered) and that text is taken out of the document's properties; the rest of the page stays text
- Fill forms: text fields, checkboxes, radio buttons; values are saved in the PDF

**Scans**
- Text recognition (OCR) with the engine built into Windows, on the PC, in the OCR languages installed in Windows; the text is selectable, copyable, saved in the PDF, and can be exported as a .txt file
- Clean up the scan: straight pages, white paper, no specks or dark scanner edges, layout and stamps kept, in a new file (the original is never changed)

**Pages and files**
- Merge PDFs by dropping them on the window; text stays text, bookmarks, form fields and links are kept
- Split: one file per page, every N pages, or chosen ranges
- Compress with three presets (Screen, Ebook, Print) into a copy; the original is kept
- Reorder pages by dragging them (or with the keyboard), rotate or delete them; annotations, links and bookmarks follow their pages
- Insert the pages of another PDF (all, or a range) before or after any page, or a blank page
- Password-protected PDFs: asks for the password in the app, keeps it on everything saved from the document; remove it, or protect a copy with AES-256
- Create a PDF from images (JPEG, PNG, multi-page TIFF, BMP, GIF, WebP) at their size or on A4 or Letter pages; export pages as PNG or JPEG images at 96 to 600 dpi, with or without annotations

**Print and Windows**
- Print preview with the printer's real margins; annotations, signatures and filled forms print too
- Print one or several PDFs from File Explorer (right-click, Print) when PDF Rider is the default PDF app
- Set as the default PDF app from the app itself, without administrator rights

**Everyone**
- Light, dark or automatic theme following Windows; documents are never inverted
- Everything from the keyboard, screen-reader labels, Windows high-contrast support
- 20 interface languages, switched in Settings without a restart

## Limits

- **Windows only.** Windows 10 and 11, 64-bit (x64). No macOS, Linux, mobile or web version.
- **Existing text: one line at a time; images: not at all.** Edit text changes a line in place: a longer line does not push the rest of the paragraph, lines set at an angle cannot be edited, characters outside Western European scripts can only be written when the document's font already has them, and editing a digitally signed PDF invalidates its signature (the app warns). On a scan, only the invisible OCR text can be edited. Redact only removes what its marks cover.
- **Signatures are not eIDAS-qualified by themselves.** A drawn signature is a drawing or an image placed on the page. *Sign with a certificate* makes a digital signature (PAdES B-B) with your own certificate; it is a qualified electronic signature under the EU eIDAS regulation only when the certificate and the card holding it are qualified ones. It adds no timestamp (no timestamp server is called), so the signing time is the PC's clock.
- **OCR outside Western European scripts is not saved yet.** Recognized text in other scripts (Cyrillic, Arabic, Asian and Indic scripts, letters such as Turkish ğ or Vietnamese ư) can be selected and copied after recognition, but is not yet kept when the file is saved. Recognition only offers the OCR languages installed in Windows, and a page scanned sideways must be rotated first.
- **Few formats besides PDF.** Images and CBZ comics open; EPUB, MOBI, CBR, DjVu, XPS and CHM do not.
- **Not code-signed yet.** The installer and the portable executable are not code-signed, so Windows SmartScreen may warn before running them. The Microsoft Store package is signed by the Store, which is why it is the recommended download.
- **Not yet in winget or Scoop.**
- **Not a full PDF suite.** PDFs are created from images only: no conversion from or to Office formats, or document comparison.

How it compares with Adobe Acrobat Reader and Acrobat Pro, feature by feature, with sources: [README › Why PDF Rider?](../../README.md#why-pdf-rider)

---

## Logos

The mark is a white page leaning forward with two speed strokes, on crimson (`#B3133D`; page corner `#F7B6C4`). Please keep its colours and proportions, and write the name as **PDF Rider**.

| Preview | File | Size |
|---|---|---|
| <img src="../../src-tauri/icons/icon.svg" width="96" alt="PDF Rider icon"> | [icon.svg](../../src-tauri/icons/icon.svg) | Vector (SVG) |
| | [icon-source.png](../../src-tauri/icons/icon-source.png) | 1024 × 1024 PNG |
| | [app-tile-icon-1x1-300x300.png](../../store/listing/en-us/media/logos/app-tile-icon-1x1-300x300.png) | 300 × 300 PNG |
| <img src="../../store/listing/en-us/media/logos/box-art-1x1-2160x2160.png" width="160" alt="Box art: icon, name and the line PDFs, minus the drama."> | Box art, icon and name with the app: [English](../../store/listing/en-us/media/logos/box-art-1x1-2160x2160.png), [French](../../store/listing/fr-fr/media/logos/box-art-1x1-2160x2160.png) | 2160 × 2160 PNG |
| <img src="../../store/listing/en-us/media/logos/poster-art-2x3-1440x2160.png" width="107" alt="Poster art"> | Poster art: [English](../../store/listing/en-us/media/logos/poster-art-2x3-1440x2160.png), [French](../../store/listing/fr-fr/media/logos/poster-art-2x3-1440x2160.png) | 1440 × 2160 PNG |
| <img src="../../store/listing/en-us/media/hero/super-hero-art-16x9-3840x2160.png" width="240" alt="Hero art: pages in motion, no text"> | [Hero art](../../store/listing/en-us/media/hero/super-hero-art-16x9-3840x2160.png), no text | 3840 × 2160 PNG |
| <img src="../social-preview.png" width="240" alt="Banner: hero art with the name and a one-line description"> | [Banner](../social-preview.png) with the name and a one-line description | 1280 × 640 PNG |

The display font of the app and of the banner is [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (SIL Open Font License 1.1).

## Screenshots

The Microsoft Store screenshots, 1920 × 1080 PNG, the real app on synthetic documents (every name, place and figure is made up), each under its caption. Light and dark theme. Each exists with an English and a French interface.

| | Theme | Caption | French |
|---|---|---|---|
| <img src="../../store/listing/en-us/media/screenshots/01-sign-dark.png" width="320" alt="Signature drawn with the calligraphy pen"> | Dark | Sign it. Done. ([full size](../../store/listing/en-us/media/screenshots/01-sign-dark.png)) | [FR](../../store/listing/fr-fr/media/screenshots/01-sign-dark.png) |
| <img src="../../store/listing/en-us/media/screenshots/02-ocr-light.png" width="320" alt="Scanned invoice with its recognized text highlighted"> | Light | Scans become text. ([full size](../../store/listing/en-us/media/screenshots/02-ocr-light.png)) | [FR](../../store/listing/fr-fr/media/screenshots/02-ocr-light.png) |
| <img src="../../store/listing/en-us/media/screenshots/03-clean-dark.png" width="320" alt="Clean up the scan, before and after"> | Dark | Clean up the scan. ([full size](../../store/listing/en-us/media/screenshots/03-clean-dark.png)) | [FR](../../store/listing/fr-fr/media/screenshots/03-clean-dark.png) |
| <img src="../../store/listing/en-us/media/screenshots/04-tabs-light.png" width="320" alt="Several PDFs in tabs"> | Light | All your PDFs, one window. ([full size](../../store/listing/en-us/media/screenshots/04-tabs-light.png)) | [FR](../../store/listing/fr-fr/media/screenshots/04-tabs-light.png) |
| <img src="../../store/listing/en-us/media/screenshots/05-split-dark.png" width="320" alt="Two documents side by side"> | Dark | Side by side. ([full size](../../store/listing/en-us/media/screenshots/05-split-dark.png)) | [FR](../../store/listing/fr-fr/media/screenshots/05-split-dark.png) |
| <img src="../../store/listing/en-us/media/screenshots/06-annotate-light.png" width="320" alt="Rectangle, circle and text annotations"> | Light | Scribble with style. ([full size](../../store/listing/en-us/media/screenshots/06-annotate-light.png)) | [FR](../../store/listing/fr-fr/media/screenshots/06-annotate-light.png) |
| <img src="../../store/listing/en-us/media/screenshots/07-print-light.png" width="320" alt="Print preview"> | Light | Preview, then print. ([full size](../../store/listing/en-us/media/screenshots/07-print-light.png)) | [FR](../../store/listing/fr-fr/media/screenshots/07-print-light.png) |
| <img src="../../store/listing/en-us/media/screenshots/08-merge-dark.png" width="320" alt="Merge sheet with three PDFs"> | Dark | Drop. Merge. Boom. ([full size](../../store/listing/en-us/media/screenshots/08-merge-dark.png)) | [FR](../../store/listing/fr-fr/media/screenshots/08-merge-dark.png) |
| <img src="../../store/listing/en-us/media/screenshots/09-compress-light.png" width="320" alt="Compress sheet with three presets"> | Light | Lighter files. ([full size](../../store/listing/en-us/media/screenshots/09-compress-light.png)) | [FR](../../store/listing/fr-fr/media/screenshots/09-compress-light.png) |
| <img src="../../store/listing/en-us/media/screenshots/10-slideshow-dark.png" width="320" alt="Full-screen slideshow"> | Dark | Showtime! ([full size](../../store/listing/en-us/media/screenshots/10-slideshow-dark.png)) | [FR](../../store/listing/fr-fr/media/screenshots/10-slideshow-dark.png) |

Without captions, just the window (1280 × 800 PNG, English interface except the last): [main view, dark](../screenshots/main-page.png), [light theme](../screenshots/light-theme.png), [side by side](../screenshots/side-by-side.png), [OCR](../screenshots/ocr.png), [clean up](../screenshots/clean-up.png), [annotations](../screenshots/annotations.png), [signature](../screenshots/signature.png), [print preview](../screenshots/print-preview.png), [merge](../screenshots/merge.png), [compress](../screenshots/compression.png), [settings in German](../screenshots/i18n.png).

## Trailer

46 seconds, 1920 × 1080 H.264 MP4 with music (about 11 MB): tabs, OCR, scan clean-up, signature, print preview. The real app, recorded on Windows. The music is synthesized by the build script and released under CC0 ([LICENSE-music.md](../../scripts/store/trailer/LICENSE-music.md)).

<a href="../../store/listing/en-us/media/trailer/trailer.mp4"><img src="../../store/listing/en-us/media/trailer/thumbnail.png" width="480" alt="PDF Rider trailer: play the 46-second video"></a>

- English: [trailer.mp4](../../store/listing/en-us/media/trailer/trailer.mp4), [thumbnail](../../store/listing/en-us/media/trailer/thumbnail.png)
- French: [trailer.mp4](../../store/listing/fr-fr/media/trailer/trailer.mp4), [thumbnail](../../store/listing/fr-fr/media/trailer/thumbnail.png)

It is also the trailer of the [Microsoft Store listing](https://apps.microsoft.com/detail/9NJD0V2MC740) (`store/listing/store.json`).

---

## Links

- Microsoft Store: https://apps.microsoft.com/detail/9NJD0V2MC740
- Downloads (installer, portable): https://github.com/pleymor/Pdf-Rider/releases/latest
- Source code: https://github.com/pleymor/Pdf-Rider
- Contact: [GitHub issues](https://github.com/pleymor/Pdf-Rider/issues) (public; there is no press email address)
