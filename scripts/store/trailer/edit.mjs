// The trailer's edit: which part of which clip (record.mjs), for how long,
// under which caption, on which background. Read by render.mjs.
//
// A scene takes its clip from `from` to `to`: a mark of the clip ("start",
// "end", or one set by record.mjs, such as "split"), with an offset in
// seconds ("split-1.5"). It is played in `dur` seconds (faster or slower
// than recorded). `bg` is the background (the app's theme in that part); a
// clip with a theme switch sets `bgSwitch`: the background follows the app
// at the first click after the "theme" mark.
//
// Dark ≈ 23 s, light ≈ 23 s (the two switches count half each); the home
// screen opens (dark) and closes (light) the trailer.

export const FPS = 30;
export const XFADE = 0.25; // crossfade between scenes, seconds
export const THUMBNAIL_AT = 45.0; // the end card, also the thumbnail

export const SCENES = [
  { clip: "home", from: "start", to: "end", dur: 4.0, caption: "hook", bg: "dark" },
  { clip: "tabs", from: "start+3.3", to: "split+1.0", dur: 3.2, caption: "tabs", bg: "dark" },
  { clip: "tabs", from: "start+11.9", to: "end-0.6", dur: 2.4, caption: "tabs", bg: "dark" },
  { clip: "tolight", from: "theme-0.2", to: "start+4.6", dur: 1.5, caption: "theme", bg: "dark", bgSwitch: "light" },
  // the page is redrawn after the recognition: the wait is cut
  { clip: "ocr", from: "start+1.6", to: "run+0.5", dur: 1.3, caption: "ocr", bg: "light" },
  { clip: "ocr", from: "done+1.1", to: "end", dur: 3.0, caption: "ocr", bg: "light" },
  { clip: "clean", from: "start+0.6", to: "end", dur: 4.0, caption: "clean", bg: "light" },
  { clip: "annotate", from: "start+3.4", to: "start+11.0", dur: 3.9, caption: "sign", bg: "light" },
  { clip: "sign", from: "start+2.4", to: "end", dur: 5.2, caption: "sign", bg: "light" },
  { clip: "todark", from: "theme-0.2", to: "start+4.6", dur: 1.5, caption: "theme", bg: "light", bgSwitch: "dark" },
  { clip: "print", from: "start+0.5", to: "end", dur: 3.0, caption: "print", bg: "dark" },
  { clip: "merge", from: "start+0.4", to: "start+4.6", dur: 1.8, caption: "tools", bg: "dark" },
  { clip: "compress", from: "start+0.5", to: "start+3.2", dur: 1.2, caption: "tools", bg: "dark" },
  { clip: "pages", from: "start+0.6", to: "start+4.6", dur: 1.8, caption: "tools", bg: "dark" },
  { clip: "small", from: "shrink-0.1", to: "end", dur: 2.0, caption: "tools", bg: "dark" },
  { clip: "slideshow", from: "start+1.4", to: "end", dur: 2.6, caption: "present", bg: "dark" },
  { clip: "end", from: "start", to: "end", dur: 3.6, caption: "end", bg: "light" },
];

/** Captions: a headline and an optional line under it. */
export const CAPTIONS = {
  en: {
    hook: ["Your PDFs, in a flash.", "Read, mark, sign. On your PC, no account."],
    tabs: ["Tabs, side by side.", "And never the same file twice."],
    theme: ["Light or dark.", "Your call."],
    ocr: ["Scans become text.", "Windows' own OCR, right on your PC."],
    clean: ["Clean up the scan.", "Straightened, whitened, stamps kept."],
    sign: ["Mark it. Sign it.", "Shapes, notes and a real handwritten signature."],
    print: ["Print what you see.", "Annotations and signature included."],
    tools: ["Merge, compress, rearrange.", "Even in a small window."],
    present: ["Present in one click.", ""],
    end: ["PDF Rider", "Available on the Microsoft Store"],
  },
  fr: {
    hook: ["Vos PDF, en un clin d'œil.", "Lire, annoter, signer. Sur votre PC, sans compte."],
    tabs: ["Des onglets, côte à côte.", "Et jamais deux fois le même fichier."],
    theme: ["Clair ou sombre.", "À vous de choisir."],
    ocr: ["Les scans deviennent du texte.", "L'OCR de Windows, sur votre PC."],
    clean: ["Nettoyez le scan.", "Redressé, fond blanchi, tampons gardés."],
    sign: ["Annotez. Signez.", "Formes, notes et vraie signature manuscrite."],
    print: ["Imprimez ce que vous voyez.", "Annotations et signature comprises."],
    tools: ["Fusionnez, compressez, réorganisez.", "Même dans une petite fenêtre."],
    present: ["Présentez en un clic.", ""],
    end: ["PDF Rider", "Disponible sur le Microsoft Store"],
  },
};
