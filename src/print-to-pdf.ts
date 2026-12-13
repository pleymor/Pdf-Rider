// "Print" to a PDF printer copies the chosen pages into a new PDF instead of
// rasterising them. The copy must hold what the screen (and the print
// preview) shows: the annotations and form values of the app, saved or not.
import type { Annotation, FormFieldValue } from "./models";

export interface PrintToPdfState {
  /** The document's file. */
  filePath: string;
  /** The copy shown when the file had PDF Rider annotations (their burned layer stripped), or null. */
  displayFilePath: string | null;
  annotations: Annotation[];
  rotation: number;
  formFields: FormFieldValue[];
}

export interface PrintToPdfDeps {
  /** A temporary file to write the annotated copy to. */
  tempPath(): Promise<string>;
  /** Writes `input` with the current annotations, rotation and form values to `output` (saveAnnotatedPdf). */
  saveAnnotated(input: string, output: string): Promise<void>;
}

/** The PDF to copy the pages from. */
export async function pdfToCopyForPrint(s: PrintToPdfState, deps: PrintToPdfDeps): Promise<string> {
  const edited = s.annotations.length > 0 || s.rotation !== 0 || s.formFields.length > 0 || s.displayFilePath !== null;
  if (!edited) return s.filePath;
  const out = await deps.tempPath();
  await deps.saveAnnotated(s.displayFilePath ?? s.filePath, out);
  return out;
}
