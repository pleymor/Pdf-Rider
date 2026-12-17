import { invoke } from "@tauri-apps/api/core";
import type { Annotation, FormFieldValue } from "./models";
import type { OcrPageText, OcrResult } from "./ocr";
import type { CleanMode, CleanPageResult, CleanedPlacement } from "./cleanup";
import { splitTextEdits, type PageText, type TextEditRequest } from "./text-edit";

/** Opens a file-picker dialog filtered to PDF files. Returns the path or null. */
export async function openPdfDialog(): Promise<string | null> {
  return invoke<string | null>("open_pdf_dialog");
}

/** Opens a file-picker dialog allowing several PDF files. Returns the paths (empty if cancelled). */
export async function openPdfsDialog(): Promise<string[]> {
  return invoke<string[]>("open_pdfs_dialog");
}

/** Names of the Open dialog's filters (interface language). */
export interface OpenLabels { all?: string; pdf?: string; images?: string; comics?: string }

/** File › Open: PDFs, images and comics, several at once. Returns the paths (empty if cancelled). */
export async function openDocumentsDialog(labels: OpenLabels): Promise<string[]> {
  return invoke<string[]>("open_documents_dialog", { labels });
}

/** How an image or a comic was converted: its pages, and images of a comic left out (unreadable). */
export interface Converted { pages: number; skipped: number }

/**
 * Writes `filePath` (an image or a CBZ) as a PDF to `outPath`, a working
 * copy's name in the temp folder. Fails with a FORMAT_… code (formats.ts).
 */
export async function openAsPdf(filePath: string, outPath: string): Promise<Converted> {
  return invoke<Converted>("open_as_pdf", { filePath, outPath });
}

/** PDF Rider is in "Open with" for images and comics; null where the package declares it. */
export async function openWithState(): Promise<boolean | null> {
  return invoke<boolean | null>("open_with_state");
}

/** Offers (or stops offering) PDF Rider in "Open with" for images and comics; default apps unchanged. */
export async function setOpenWith(enabled: boolean): Promise<void> {
  return invoke<void>("set_open_with", { enabled });
}

/**
 * Opens a Save As dialog suggesting `currentPath`'s file name. With
 * `inOriginalFolder`, it opens in `currentPath`'s folder rather than the last
 * folder Windows remembers. Returns the chosen path or null.
 */
export async function savePdfDialog(
  currentPath: string,
  options: { inOriginalFolder?: boolean } = {},
): Promise<string | null> {
  return invoke<string | null>("save_pdf_dialog", {
    currentPath,
    inOriginalFolder: options.inOriginalFolder ?? false,
  });
}

/** Returns the number of pages in the PDF at `filePath`. */
export async function getPageCount(filePath: string): Promise<number> {
  return invoke<number>("get_page_count", { filePath });
}

/**
 * Stores `annotations` as JSON metadata in the PDF at `inputPath` and saves
 * the result to `outputPath`. Annotations are NOT burned into the content
 * stream, so they remain fully editable when the file is reopened.
 */
export async function saveAnnotatedPdf(
  inputPath: string,
  outputPath: string,
  annotations: Annotation[],
  rotationDelta = 0,
  formFields: FormFieldValue[] = [],
  lock: Lock | null = null,
): Promise<void> {
  // Pending edits of the page text (#66) rewrite the content; the rest are stored annotations.
  const split = splitTextEdits(annotations);
  return invoke<void>("save_annotated_pdf", {
    inputPath,
    outputPath,
    annotations: split.annotations,
    rotationDelta,
    formFields,
    ...lockArg(lock),
    textEdits: split.textEdits,
  });
}

/**
 * Writes a flattened copy of the PDF at `inputPath` to `outputPath`: the
 * annotations and filled form fields become page content and can no longer
 * be edited. The source is never modified. Fails with a message starting
 * with "FLATTEN_UNSAFE" when the copy could not be written without damage.
 */
export async function flattenPdf(
  inputPath: string,
  outputPath: string,
  annotations: Annotation[],
  rotationDelta = 0,
  formFields: FormFieldValue[] = [],
  lock: Lock | null = null,
): Promise<void> {
  const split = splitTextEdits(annotations);
  return invoke<void>("flatten_pdf", {
    inputPath, outputPath, annotations: split.annotations, rotationDelta, formFields, ...lockArg(lock), textEdits: split.textEdits,
  });
}

/**
 * The text of page `page` (1-based) of the PDF at `filePath` that Edit text
 * can change (#66): its runs, their fonts, and whether the file is signed.
 */
export async function listPageText(filePath: string, page: number): Promise<PageText> {
  return invoke<PageText>("list_page_text", { filePath, page });
}

// ── Redact (src-tauri/src/commands/redact.rs) ───────────────────────────────

/** An area to redact, in the page's default user space (PDF points, before /Rotate). */
export interface RedactArea { page: number; x: number; y: number; width: number; height: number }

/** A page to save as a picture: the JPEG (base64) of the page, marks blacked out, over `bbox` (user space). */
export interface RedactRaster { page: number; jpeg: string; width: number; height: number; bbox: [number, number, number, number] }

/** What a redaction removed. */
export interface RedactReport { pages: number; glyphs: number; images: number; paths: number; annotations: number; rasterized: number }

/** The pages whose marks cannot be cut out of their content: they need saving as pictures. */
export async function redactionPlan(inputPath: string, marks: RedactArea[]): Promise<{ page: number; reason: string }[]> {
  return invoke("redaction_plan", { inputPath, marks });
}

/**
 * Writes a copy of the PDF at `inputPath` (not changed) to `outputPath`
 * without what lies under `marks`: text, images, drawings, annotations, and
 * `terms` in its metadata. Fails with "REDACT_NEEDS_IMAGE:<page>" when a page
 * needs a picture it was not given, "REDACT_UNSAFE" when the copy did not
 * pass its check (nothing is written then).
 */
export async function applyRedactions(
  inputPath: string,
  outputPath: string,
  marks: RedactArea[],
  annotations: Annotation[],
  rotationDelta: number,
  formFields: FormFieldValue[],
  rasterPages: RedactRaster[],
  terms: string[],
  lock: Lock | null = null,
): Promise<RedactReport> {
  return invoke("apply_redactions", { inputPath, outputPath, marks, annotations, rotationDelta, formFields, rasterPages, terms, ...lockArg(lock) });
}

/** Creates a copy of the PDF with annotation content streams emptied (display use).
 *  CCAnnot metadata is preserved. Returns true if streams were found and cleared. */
export async function stripAnnotationStreams(
  inputPath: string,
  outputPath: string,
): Promise<boolean> {
  return invoke<boolean>("strip_annotation_streams", { inputPath, outputPath });
}

/**
 * Reads editable annotations stored in the PDF's CCAnnot catalog entry.
 * Returns an empty array if the file has no stored annotations.
 */
export async function readAnnotations(
  filePath: string
): Promise<Annotation[]> {
  return invoke<Annotation[]>("read_annotations", { filePath });
}

// ── Windows and tabs (src-tauri/src/app_windows.rs) ─────────────────────────

/** What this window is for: tabs ("viewer") or Explorer's Print verb ("print"). */
export interface Boot {
  label: string;
  role: "viewer" | "print";
}

export async function bootWindow(): Promise<Boot> {
  return invoke<Boot>("boot_window");
}

/** Something Rust queued for this window. */
export type InboxItem =
  | { kind: "open"; path: string }
  | { kind: "adopt"; tab: unknown }
  | { kind: "focus"; tab: string };

/** Takes what this window must do (files to open, tabs to adopt or show). */
export async function takeInbox(): Promise<InboxItem[]> {
  return invoke<InboxItem[]>("take_inbox");
}

/** Where a file is already open. */
export interface OpenElsewhere {
  window: string;
  tab: string;
}

/**
 * Records that `tab` holds the file. When another tab (of any window) already
 * holds it, returns where; Rust brings another window's tab to the front.
 */
export async function claimFile(path: string, tab: string): Promise<OpenElsewhere | null> {
  return invoke<OpenElsewhere | null>("claim_file", { path, tab });
}

/** The tab closed: its file may be opened again. */
export async function releaseFile(tab: string): Promise<void> {
  return invoke<void>("release_file", { tab });
}

/** Where the file is open, other than in `tab` (checked before Save As). */
export async function fileOpenElsewhere(path: string, tab: string): Promise<OpenElsewhere | null> {
  return invoke<OpenElsewhere | null>("file_open_elsewhere", { path, tab });
}

/**
 * Moves a tab to the window under the screen point (physical pixels) where it
 * was dropped, or to a new window there. Returns the adopting window's label.
 */
export async function moveTab(tab: string, snapshot: unknown, x: number, y: number, newWindow: boolean): Promise<string> {
  return invoke<string>("move_tab", { tab, snapshot, point: { x, y }, newWindow });
}

/** `--print` mode: removes and returns the files waiting to be printed. */
export async function takePrintJobs(): Promise<string[]> {
  return invoke<string[]>("take_print_jobs");
}

/**
 * `--print` mode: returns files handed over meanwhile, or closes the queue
 * (later files are then printed by a new process) when there are none.
 */
export async function finishPrintSession(): Promise<string[]> {
  return invoke<string[]>("finish_print_session");
}

/** Returns true if our ProgID is already registered in HKCU. */
export async function checkPdfAssociation(): Promise<boolean> {
  return invoke<boolean>("check_pdf_association");
}

/** Writes ProgID and .pdf association into HKCU (no admin required). */
export async function registerPdfHandler(): Promise<void> {
  return invoke<void>("register_pdf_handler");
}

/** Removes all HKCU registry entries created by registerPdfHandler. */
export async function unregisterPdfHandler(): Promise<void> {
  return invoke<void>("unregister_pdf_handler");
}

/** Registers the print verb under both ProgIDs. */
export async function registerPrintVerb(): Promise<void> {
  return invoke<void>("register_print_verb");
}

/** Extracts selected pages from a PDF into a new file, preserving vector text. */
export async function extractPdfPages(
  inputPath: string,
  outputPath: string,
  pages: number[],
  lock: Lock | null = null,
): Promise<void> {
  return invoke<void>("extract_pdf_pages", { inputPath, outputPath, pages, ...lockArg(lock) });
}

export interface SplitRange {
  /** 1-based inclusive */
  start: number;
  /** 1-based inclusive */
  end: number;
}

/** Splits a PDF into one output file per range. Returns the list of created paths. */
export async function splitPdf(
  inputPath: string,
  outputDir: string,
  baseName: string,
  ranges: SplitRange[],
  lock: Lock | null = null,
): Promise<string[]> {
  return invoke<string[]>("split_pdf", { inputPath, outputDir, baseName, ranges, ...lockArg(lock) });
}

/**
 * Merges `inputPaths`, in that order, into a new PDF at `outputPath` (which
 * may be one of the inputs). Resolves to the merged page count; rejects with
 * a message naming the file at fault (invalid, encrypted, unwritable…).
 */
export async function mergePdfs(inputPaths: string[], outputPath: string, lock: Lock | null = null): Promise<number> {
  return invoke<number>("merge_pdfs", { inputPaths, outputPath, ...lockArg(lock) });
}

/** Checks that a PDF can be merged; resolves to its page count, rejects with the reason. */
export async function checkMergeInput(filePath: string): Promise<number> {
  return invoke<number>("check_merge_input", { filePath });
}

/** Opens a folder-picker dialog. Returns the chosen path or null. */
export async function pickDirectoryDialog(): Promise<string | null> {
  return invoke<string | null>("pick_directory_dialog");
}

export interface PrinterList {
  printers: string[];
  defaultPrinter: string;
}

/** Returns the list of available printers and the default printer name. */
export async function listPrinters(): Promise<PrinterList> {
  return invoke<PrinterList>("list_printers");
}

/**
 * Sends pre-rendered page images (base64 JPEG) to a printer (default printer
 * when `printerName` is omitted). Rejects with a `PrintError`
 * (`{ kind, message }`) whose message names the cause and the remedy.
 */
export async function printPages(
  pagesB64: string[],
  printerName?: string,
  copies?: number,
  fitMode?: string,
): Promise<void> {
  return invoke<void>("print_pages", {
    pagesB64,
    printerName: printerName ?? null,
    copies: copies ?? null,
    fitMode: fitMode ?? null,
  });
}

/** Paper size and printable area of a printer (the default one when empty), in both orientations. */
export async function printerPaper(printerName?: string): Promise<import("./print-preview").PrinterPaper> {
  return invoke("printer_paper", { printerName: printerName ?? null });
}

/** Opens Windows Settings → Default Apps. */
export async function openDefaultAppsSettings(): Promise<void> {
  return invoke<void>("open_default_apps_settings");
}

/** Opens File Explorer on the file's folder with the file selected. */
export async function showInFolder(path: string): Promise<void> {
  return invoke<void>("show_in_folder", { path });
}

/** True only in the Microsoft Store (MSIX) build: the portable and installer builds never ask for a rating. */
export async function storeRatingAvailable(): Promise<boolean> {
  return invoke<boolean>("store_rating_available");
}

/** Opens the Store's own rating dialog (Store build only). */
export async function requestStoreRating(): Promise<"rated" | "canceled" | "openedStorePage" | "timedOut"> {
  return invoke("request_store_rating");
}

/** Opens an http/https URL in the system default browser. */
export async function openUrl(url: string): Promise<void> {
  return invoke<void>("open_url", { url });
}

export interface PageOperation {
  page: number;
  rotation: number;
  delete: boolean;
}

/**
 * Applies per-page rotation and deletion to a PDF, then saves. The pages are
 * saved in the order of `operations` (each page listed once), or as they are
 * when that order is ascending.
 */
export async function modifyPages(
  inputPath: string,
  outputPath: string,
  operations: PageOperation[],
): Promise<void> {
  return invoke<void>("modify_pages", { inputPath, outputPath, operations });
}

/** One page of a document whose pages are put together anew (`assemblePages`). */
export interface PagePlacement {
  /** Its number in its file; 0 for a blank page. */
  page: number;
  /** Degrees added to its rotation (a multiple of 90). */
  rotation: number;
  /** Taken from `sources[source]`; from the document itself when absent. */
  source?: number;
  /** A new blank page of this size, in points. */
  blank?: { width: number; height: number };
}

/**
 * Writes `pages`, in that order, to `outputPath`: pages of `inputPath`, of
 * the files `sources` (pages inserted from them; unlocked copies when
 * protected), or new blank pages. Pages of `inputPath` not listed are
 * dropped. Returns the page count. Content is kept as Merge keeps it.
 */
export async function assemblePages(
  inputPath: string,
  outputPath: string,
  pages: PagePlacement[],
  sources: string[],
): Promise<number> {
  return invoke<number>("assemble_pages", { inputPath, outputPath, pages, sources });
}

export interface CompressResult {
  originalBytes: number;
  compressedBytes: number;
}

/**
 * Compresses JPEG image streams in `inputPath` at the given quality level
 * and writes the result to `outputPath`. Returns both file sizes in bytes.
 */
export async function compressPdf(
  inputPath: string,
  outputPath: string,
  level: "screen" | "ebook" | "print",
  lock: Lock | null = null,
): Promise<CompressResult> {
  return invoke<CompressResult>("compress_pdf", { inputPath, outputPath, level, ...lockArg(lock) });
}

// ── Text recognition (src-tauri/src/commands/ocr.rs) ────────────────────────

/** A recognition language installed in Windows. */
export interface OcrLanguage { tag: string; name: string }

/** The OCR languages installed in Windows (empty when none). */
export async function ocrLanguages(): Promise<OcrLanguage[]> {
  return invoke<OcrLanguage[]>("ocr_languages");
}

/**
 * Reads the text of a page image (8-bit gray, row after row) with Windows'
 * OCR. The pixels go as the raw body of the call, not as JSON.
 */
export async function ocrPage(gray: Uint8Array, width: number, height: number, language: string): Promise<OcrResult> {
  const headers: Record<string, string> = { "x-width": String(width), "x-height": String(height) };
  if (language) headers["x-language"] = language;
  return invoke<OcrResult>("ocr_page", gray, { headers });
}

/** Writes `inputPath` with the invisible words of `pages` to `outputPath`. Returns the pages written. */
export async function addOcrText(inputPath: string, outputPath: string, pages: OcrPageText[]): Promise<number> {
  return invoke<number>("add_ocr_text", { inputPath, outputPath, pages });
}

/** A Save As dialog for a text file, suggesting the PDF's name with .txt. */
export async function saveTextDialog(pdfPath: string): Promise<string | null> {
  return invoke<string | null>("save_text_dialog", { pdfPath });
}

/** Writes `text` to `path` (UTF-8 with BOM, Windows line endings). */
export async function writeTextFile(path: string, text: string): Promise<void> {
  return invoke<void>("write_text_file", { path, text });
}

/** Opens Windows' language settings (where an OCR language is added). */
export async function openLanguageSettings(): Promise<void> {
  return invoke<void>("open_language_settings");
}

// ── Cleaning up a scan (src-tauri/src/commands/cleanup.rs) ──────────────────

function cleanHeaders(width: number, height: number, dpi: number, mode: CleanMode): Record<string, string> {
  return { "x-width": String(width), "x-height": String(height), "x-dpi": String(dpi), "x-mode": mode };
}

/** The page (RGB, row after row) cleaned, as a JPEG, for the before / after preview. */
export async function cleanPreview(rgb: Uint8Array, width: number, height: number, dpi: number, mode: CleanMode): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer | number[]>("clean_preview", rgb, { headers: cleanHeaders(width, height, dpi, mode) });
  return buf instanceof ArrayBuffer ? new Uint8Array(buf) : Uint8Array.from(buf);
}

/** Cleans one page into `session` and reads its text again (`language`: BCP-47 tag, "" for Windows' languages). */
export async function cleanPage(
  rgb: Uint8Array, width: number, height: number, dpi: number, mode: CleanMode,
  session: string, page: number, language: string, storeDpi: number,
): Promise<CleanPageResult> {
  const headers = {
    ...cleanHeaders(width, height, dpi, mode), "x-session": session, "x-page": String(page), "x-store-dpi": String(storeDpi),
  } as Record<string, string>;
  if (language) headers["x-language"] = language;
  return invoke<CleanPageResult>("clean_page", rgb, { headers });
}

/** Writes the cleaned copy: `inputPath` with the cleaned pages of `session`, to `outputPath` (a new file). */
export async function writeCleanedPdf(session: string, inputPath: string, outputPath: string, pages: CleanedPlacement[], lock: Lock | null = null): Promise<number> {
  return invoke<number>("write_cleaned_pdf", { session, inputPath, outputPath, pages, ...lockArg(lock) });
}

/** Forgets the cleaned pages of a session (cancelled or failed). */
export async function dropCleanSession(session: string): Promise<void> {
  return invoke<void>("drop_clean_session", { session });
}

// ── Password-protected PDFs (src-tauri/src/commands/protect.rs) ─────────────

/**
 * The protection to put back on a file written from a protected document's
 * unlocked copy: that of `source`, opened with `password` ("" with an owner
 * password only). The password stays in memory; it is never logged or stored.
 */
export interface Lock { source: string; password: string }

const lockArg = (lock: Lock | null) => (lock ? { lock } : {});

/** How a file is protected. */
export interface LockInfo {
  encrypted: boolean;
  /** It opens only with a password. */
  needsPassword: boolean;
  /** Its permissions deny something (printing, changing, copying…). */
  restricted: boolean;
}

/** The error of a wrong password. */
export const WRONG_PASSWORD = "WRONG_PASSWORD";

export async function pdfLockInfo(filePath: string): Promise<LockInfo> {
  return invoke<LockInfo>("pdf_lock_info", { filePath });
}

/**
 * Writes the unlocked (decrypted) copy of `filePath` to `outPath`, an
 * unlocked copy's name in the temp folder. Rejects with WRONG_PASSWORD.
 * `owner`: the password given is the owner password.
 */
export async function unlockPdf(filePath: string, password: string, outPath: string): Promise<{ owner: boolean }> {
  return invoke<{ owner: boolean }>("unlock_pdf", { filePath, password, outPath });
}

export async function isOwnerPassword(filePath: string, password: string): Promise<boolean> {
  return invoke<boolean>("is_owner_password", { filePath, password });
}

/** Writes `inputPath` to `outputPath` protected with AES-256 (owner "": the user password). */
export async function protectPdf(inputPath: string, outputPath: string, userPassword: string, ownerPassword: string): Promise<void> {
  return invoke<void>("protect_pdf", { inputPath, outputPath, userPassword, ownerPassword });
}

/** Deletes the unlocked copies of tab `tab`, except `keep`. */
export async function discardUnlocked(tab: string, keep: string[] = []): Promise<number> {
  return invoke<number>("discard_unlocked", { tab, keep });
}

/** Deletes one unlocked copy (only such a copy, in the temp folder). */
export async function removeUnlocked(path: string): Promise<void> {
  return invoke<void>("remove_unlocked", { path });
}

// ── Certificate signatures (src-tauri/src/commands/certsign.rs) ──────────────

/** A certificate that can sign. */
export interface CertificateInfo {
  /** SHA-1 thumbprint (hexadecimal): how Windows finds it again. */
  id: string;
  name: string;
  issuer: string;
  /** Valid until (YYYY-MM-DD). */
  notAfter: string;
}

/** Where the certificate to sign with is: the user's Windows store, or a .pfx/.p12 file and its password. */
export type CertSource = { kind: "store"; id: string } | { kind: "pfx"; path: string; password: string };

/** What checking a signature of a file found (offline). */
export interface SignatureCheck {
  field: string;
  signer: string | null;
  issuer: string | null;
  /** The signing time it claims, a PDF date (D:YYYYMMDDHHmmSS+HH'mm'). */
  time: string | null;
  /** The bytes it covers are those signed, with that certificate. */
  intact: boolean;
  /** Nothing was added to the file after it. */
  coversWholeFile: boolean;
  /** The signer's certificate leads to a root this PC trusts. */
  trusted: boolean;
}

export interface CertSignRequest {
  sourcePath: string;
  displayPath: string;
  outputPath: string;
  edits: { annotations: Annotation[]; rotationDelta: number; formFields: FormFieldValue[]; textEdits: TextEditRequest[] } | null;
  lock: Lock | null;
  /** The box the signature shows in (a placed signature, its image the appearance); null: invisible. */
  visible: Annotation | null;
  signingTime: string;
}

/** The certificates of the user's personal store (smart cards included) that can sign. */
export async function signingCertificates(): Promise<CertificateInfo[]> {
  return invoke<CertificateInfo[]>("signing_certificates");
}

/** Opens a file-picker dialog for a .pfx/.p12 file. */
export async function openPfxDialog(): Promise<string | null> {
  return invoke<string | null>("open_pfx_dialog");
}

/** The certificate of a .pfx/.p12 file. Rejects with WRONG_PASSWORD, NOT_A_PFX or NO_SIGNING_CERTIFICATE. */
export async function pfxCertificate(path: string, password: string): Promise<CertificateInfo> {
  return invoke<CertificateInfo>("pfx_certificate", { path, password });
}

/** Signs the document into `request.outputPath`; returns the signer's name. */
export async function signWithCertificate(request: CertSignRequest, certificate: CertSource): Promise<string> {
  return invoke<string>("sign_with_certificate", { request, certificate });
}

/** The signatures of `filePath` (with its password when protected), checked. */
export async function pdfSignatures(filePath: string, password: string | null = null): Promise<SignatureCheck[]> {
  return invoke<SignatureCheck[]>("pdf_signatures", { filePath, password });
}

// ── Conversions ───────────────────────────────────────────────────────────────

export type ImagesPageSizeArg = "fit" | "a4" | "letter";
export type ImagesOrientationArg = "auto" | "portrait" | "landscape";

/** File picker for images (several at once); `label` names the filter. */
export async function openImagesDialog(label: string): Promise<string[]> {
  return invoke<string[]>("open_images_dialog", { label });
}

/** How many pages an image gives (more than one for a multi-page TIFF); rejects with IMAGE_UNREADABLE. */
export async function imageInfo(path: string): Promise<{ pages: number }> {
  return invoke<{ pages: number }>("image_info", { path });
}

/** Writes a new PDF from the images, in order; returns its page count. */
export async function imagesToPdf(paths: string[], outputPath: string, pageSize: ImagesPageSizeArg, orientation: ImagesOrientationArg): Promise<number> {
  return invoke<number>("images_to_pdf", { paths, outputPath, pageSize, orientation });
}

/** Writes an exported page image (a .png or .jpg file). */
export async function writeImageFile(path: string, bytes: Uint8Array): Promise<void> {
  await invoke("write_image_file", bytes, { headers: { "x-path": encodeURIComponent(path) } });
}

/** The paths among `paths` that already exist. */
export async function existingFiles(paths: string[]): Promise<string[]> {
  return invoke<string[]>("existing_files", { paths });
}
