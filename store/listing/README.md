# Microsoft Store listing as code

Every release (Bump & Release, Publish to Microsoft Store) sends this folder to the Store
with the package, through the Microsoft Store submission API
(`scripts/store/store-submit.js`). Edit the listing here, not in Partner Center.

The submission is a copy of the last published one. Fields that the submission API documents
as deprecated, read-only or obsolete are not sent back: pricing `sales` and
`isAdvancedPricingModel`, and the listing privacy policy, support contact and website URL.
Change those, and sales, in Partner Center
([manage-app-submissions](https://learn.microsoft.com/windows/uwp/monetize/manage-app-submissions)).

```
store/listing/
  store.json                 languages, media slots, fallback language, submission name prefix
  certification-notes.txt    "Notes for certification", sent with every submission
  <lang>/listing.json        texts of one Store language (20, store.json "languages")
  <lang>/media/...           that language's own media (optional, see Fallback)
```

`store.json` `languages` must match the `<Resource Language>` entries of
`src-tauri/AppxManifest.xml` and the interface languages of `src/i18n.ts`: the tests check
both. Adding an interface language means adding it in the three places, with its
`listing.json`.

## listing.json

| Key | Store field | Limit (checked offline) |
|---|---|---|
| `title` | Product name | must be the reserved name, `PDF Rider`. Only sent for a language outside the MSIX: the 20 package languages take the name from the manifest (setting it as well makes the submission fail after commit) |
| `shortDescription` | Short description | 1000 characters (advised under 270) |
| `description` | Description | array of lines joined with a line break; 10000 characters |
| `features` | Product features | 20 items, 120 characters each (the Partner Center form) |
| `keywords` | Search terms | 7 terms, 30 characters each, 21 words in all |
| `screenshotCaptions` | Screenshot captions | one per screenshot, in the order of `store.json`; 200 characters |
| `trailerTitle` | Trailer title | 255 characters |

### What the texts claim

Every language starts its short description and its description with "Free and open source."
(the app is MIT-licensed), and ends its description with a "Good to know" paragraph that keeps
the claims honest: Windows only; it edits a PDF's existing text one line at a time only (no
reflow, no images), and editing a digitally signed PDF invalidates its signature; a drawn signature is not a qualified electronic signature (eIDAS);
OCR text outside the Western European alphabets (Windows-1252: Cyrillic, Arabic, Asian and
Indic scripts, Turkish ğ, Vietnamese ư…) is selectable but not yet kept when saving
(`src-tauri/src/pdf/ocr_text.rs`). Change that paragraph in the 20 languages when one of these
limits goes away. Search terms describe what the app does: no "PDF editor", since it edits
existing text a line at a time only.

Screenshots are in the order that sells best: signature, OCR of a scan and scan clean-up
first. The file names carry that order; `store.json` and every `screenshotCaptions` follow it.

"What's new" (1500 characters) is not in these files: it comes from the release notes of the
tag being published (GitHub release body). The Markdown is turned into plain text (bullets
`•`, no `by @user in <PR>`, no conventional-commit prefix, no "Full Changelog"). A language
can have its own text with a block in the release notes (edit the release body before the
Store step runs, or rerun Publish to Microsoft Store after editing it):

```markdown
<!-- store-whats-new:fr-fr -->
* Aperçu avant impression, avec les vraies marges de l'imprimante
<!-- /store-whats-new -->
```

Without release notes, the current "What's new" of each language is kept.

## Media and fallback

`store.json` lists the media slots (paths relative to `<lang>/media/`): 10 screenshots, the
Store's maximum (`Screenshot`, 1366x768 to 3840x2160 PNG; ours are 1920x1080), the 1:1 box art (`StoreLogoSquare`, 1080 or 2160),
the 2:3 poster art (`StoreLogo9x16`, 720x1080 or 1440x2160), the 1:1 app tile icon (`Icon`,
300x300), the 16:9 super hero art (`PromotionalArt16x9`, 1920x1080 or 3840x2160) and a trailer
(`trailer/trailer.mp4`, 1920x1080, with `trailer/thumbnail.png`, 1920x1080).

**Fallback**: for each slot, a language uses its own file when `<lang>/media/<path>` exists,
otherwise the `en-us` one. The upload zip holds each file once, shared by every language that
falls back to it (the way Microsoft's StoreBroker does it). Today:

- `en-us`: every slot, English interface (screenshots from `scripts/store/screenshots/`,
  trailer from `scripts/store/trailer/`, see below; logos and hero art from the Store kit,
  `marketing/store-submission/en/`).
- `fr-fr`: its own screenshots and trailer (French interface, same scripts), box art and
  poster art (`marketing/store-submission/fr/`); the tile icon and super hero art, identical
  in both languages, come from `en-us`.
- the 18 other languages: English media by fallback; texts translated from the English
  listing, **to be proofread by native speakers**.

The `en-us` and `fr-fr` texts follow the Store kit (`store-listing.txt`, `fiche-store.txt`);
its "What's new" section is not copied, since it comes from the release notes.
A `<lang>/media/PLACEHOLDER.md` file marks placeholder media: the dry run warns while it exists.

### Regenerating the screenshots

The screenshots are the real app on Windows, driven over WebView2's debugging port (CDP) at
1280 × 800 and a 200 % scale, on synthetic documents (every name, place and figure is made
up), then set under their caption. Three scripts in `scripts/store/screenshots/`, run with
Windows' node and Chrome:

```bash
# in a copy of the source, first set another "identifier" in src-tauri/tauri.conf.json (for
# instance com.pdfrider.app.storeshots): the single-instance lock is keyed on it, so the
# capture never hands its files to a PDF Rider already running, and its settings stay apart
npm run build && cd src-tauri && cargo build --release --features tauri/custom-protocol
node scripts/store/screenshots/make-docs.mjs <docs>                    # synthetic PDFs, en and fr
node scripts/store/screenshots/capture.mjs <exe> <docs> <raw> en       # then fr; "de settings" for the README
node scripts/store/screenshots/compose.mjs <raw> store/listing docs/screenshots
```

`compose.mjs` takes each headline and the line under it from `screenshotCaptions` of `en-us`
and `fr-fr` (the first sentence, with any one- or two-word sentences after it, is the
headline), so change a caption, then compose again. The OCR scenes need an OCR language
installed in Windows. Printer names are replaced by a generic one in the Print sheet.

### Regenerating the trailer

The trailer (`trailer/trailer.mp4` and `trailer/thumbnail.png` of `en-us` and `fr-fr`; the
other languages fall back to `en-us`) is the real app too, recorded on Windows over the same
CDP port, on the same synthetic documents, then edited and encoded by four scripts in
`scripts/store/trailer/`:

| Script | Does | Runs with |
|---|---|---|
| `record.mjs` | drives the app and records each clip (CDP screencast, pointer moves and clicks) | Windows' node |
| `edit.mjs` | the edit: scenes, durations, backgrounds (dark ≈ light), captions in English and French | (data) |
| `render.mjs` | draws each frame: background, caption, window, pointer, crossfades; and the thumbnail | Windows' node and Chrome |
| `encode.mjs` | H.264 High 1920 × 1080 30 fps, closed GOP; AAC 48 kHz stereo at −16 LUFS | node with ffmpeg (`FFMPEG`) |
| `music.mjs` | the music, synthesized by the script (CC0, `LICENSE-music.md`), called by `encode.mjs` | node |

```bash
# same build and docs as the screenshots (another "identifier", e.g. com.pdfrider.app.trailer)
node scripts/store/trailer/record.mjs <exe> <docs> <clips> en      # then fr; the app shows on screen
node scripts/store/trailer/render.mjs <clips> <render> en          # then fr
FFMPEG=ffmpeg node scripts/store/trailer/encode.mjs <render> en store/listing/en-us/media/trailer/trailer.mp4 store/listing/en-us/media/trailer/thumbnail.png
FFMPEG=ffmpeg node scripts/store/trailer/encode.mjs <render> fr store/listing/fr-fr/media/trailer/trailer.mp4 store/listing/fr-fr/media/trailer/thumbnail.png
```

To change a caption or a scene's length, edit `edit.mjs`, then render and encode again (no new
recording). The thumbnail is the end card: the home screen, light, with "Available on the
Microsoft Store". The trailer's title is `trailerTitle` in each `listing.json`.

## Check offline

```bash
node scripts/store/store-submit.js --dry-run [--msix file.msix] [--release-notes notes.md] [--out dir]
npm test   # scripts/store/__tests__/
```

The dry run prints the submission summary, the zip content and "What's new", checks every
limit and image size, and with `--out` writes `payload.json`, `summary.json` and `upload.zip`.

## What a release does in the Store

1. reads the app; a pending submission is handled first:
   - a draft or failed submission created by this pipeline (its certification notes end with
     the `[pdf-rider-ci]` line) is deleted;
   - any other draft (one made in Partner Center, or by `msstore publish`) stops the run with
     a message; rerun Publish to Microsoft Store with `replace_pending` to let it delete that
     draft;
   - a submission in progress (commit, pre-processing, certification, publishing) stops the
     run: the Store allows one pending submission and that one cannot be replaced. Rerun
     Publish to Microsoft Store with the tag once it is published.
2. creates a submission (a copy of the last published one), replaces the package, the texts,
   screenshots, logos, hero art and trailers of the 20 languages, and the certification notes.
   Other fields (properties, pricing, age ratings, Xbox images, listings in other languages)
   stay as they are;
3. updates the submission, uploads the zip, commits, and polls until it reaches certification
   (30 minutes at most: past the commit the Store carries on by itself; a commit still
   pending at that point fails the step). A `CommitFailed` prints the Store's
   errors, and for the opaque `InvalidState` the known causes.

The listing languages are lower case (`en-us`): the API rejects `en-US`.
