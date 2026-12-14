// Form fields filled in the app (the form layer's values, by field name) as
// pdf.js annotation-storage entries, so that a page rendered for printing
// draws them (AnnotationMode.ENABLE_STORAGE) instead of the values saved in
// the file.

/** The parts of a pdf.js widget annotation (page.getAnnotations()) used here. */
export interface WidgetData {
  id: string;
  subtype: string;
  fieldName?: string;
  fieldType?: string;
  checkBox?: boolean;
  radioButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
}

/** Storage entries (annotation id → { value }) for the widgets whose field has a value in `values`. */
export function formStorageEntries(widgets: WidgetData[], values: Map<string, string>): Array<[string, { value: string | boolean }]> {
  const out: Array<[string, { value: string | boolean }]> = [];
  for (const a of widgets) {
    if (a.subtype !== "Widget" || !a.fieldName) continue;
    const v = values.get(a.fieldName);
    if (v === undefined) continue;
    if (a.fieldType === "Tx" || a.fieldType === "Ch") {
      out.push([a.id, { value: v }]);
    } else if (a.fieldType === "Btn" && a.checkBox) {
      // The form layer stores "true" / "false" (see PdfPageView.buildFormLayer)
      out.push([a.id, { value: !!v && v !== "Off" && v !== "false" }]);
    } else if (a.fieldType === "Btn" && a.radioButton) {
      // The chosen button of the group is the one whose value was stored.
      // "true" names no button (the form layer stores it when the widget has
      // no export value): the file's state is printed then.
      const own = a.buttonValue ?? a.exportValue;
      if (own !== undefined && own !== null && v !== "true") out.push([a.id, { value: v === own }]);
    }
  }
  return out;
}
