// The title-bar menus, as data: labels, shortcut hints and the event each
// entry sends. Unchanged by the redesign apart from the icons the flyouts show.

import type { ActiveToolState, ToolKind } from "./models";
import { CSS_UNITS } from "./models";
import type { Translations } from "./i18n";
import {
  ICON_C_SAVE, ICON_FEAT_COMPRESS, ICON_FEAT_MERGE, ICON_FEAT_PRINT, ICON_SETTINGS,
  ICON_C_UNDO, ICON_C_REDO, ICON_ZOOM_IN, ICON_ZOOM_OUT, ICON_FIT_WIDTH, ICON_FIT_HEIGHT,
  ICON_ROTATE_CW, ICON_SLIDESHOW, ICON_FEAT_PAGES, ICON_FEAT_SPLIT, ICON_OPEN_FILE, ICON_FEAT_SCAN, ICON_FEAT_REDACT,
} from "./icons";

export type ToolbarEvent =
  | { type: "open" }
  | { type: "save" }
  | { type: "save-as" }
  | { type: "flatten" }
  | { type: "redact" }
  | { type: "add-password" }
  | { type: "remove-password" }
  | { type: "cert-sign" }
  | { type: "compress" }
  | { type: "ocr" }
  | { type: "clean-scan" }
  | { type: "export-text" }
  | { type: "export-images" }
  | { type: "images-to-pdf" }
  | { type: "rotate" }
  | { type: "zoom-in" }
  | { type: "zoom-out" }
  | { type: "zoom-set"; scale: number }
  | { type: "fit-width" }
  | { type: "fit-height" }
  | { type: "page-prev" }
  | { type: "page-next" }
  | { type: "page-goto"; page: number }
  | { type: "tool-change"; tool: ToolKind }
  /** The Note tool, pressed from the keyboard: a note in view on the current page. */
  | { type: "note-place" }
  | { type: "style-change"; style: ActiveToolState }
  | { type: "layer-change"; dir: "front" | "back" }
  | { type: "annotate-done" }
  | { type: "signature" }
  | { type: "pages" }
  | { type: "split" }
  | { type: "merge" }
  | { type: "print" }
  | { type: "slideshow"; from: "first" | "current" }
  | { type: "settings" }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "close-tab" }
  | { type: "toggle-split" };

export interface MenuItemDef {
  label: keyof Translations;
  shortcut?: string;
  event: ToolbarEvent;
  icon?: string;
  requiresDoc?: boolean;
  /** Only for a password-protected document. */
  requiresProtected?: boolean;
}

export interface MenuDef {
  id: string;
  label: keyof Translations;
  items: (MenuItemDef | null)[]; // null = separator
}

export const MENUS: readonly MenuDef[] = [
  {
    id: "file",
    label: "menuFile",
    items: [
      { label: "btnOpen", shortcut: "Ctrl+O", event: { type: "open" }, icon: ICON_OPEN_FILE },
      { label: "menuCloseTab", shortcut: "Ctrl+W", event: { type: "close-tab" }, requiresDoc: true },
      null,
      { label: "btnSave", shortcut: "Ctrl+S", event: { type: "save" }, icon: ICON_C_SAVE, requiresDoc: true },
      { label: "btnSaveAs", shortcut: "Ctrl+Shift+S", event: { type: "save-as" }, requiresDoc: true },
      { label: "menuFlatten", event: { type: "flatten" }, requiresDoc: true },
      { label: "menuRedact", event: { type: "redact" }, icon: ICON_FEAT_REDACT, requiresDoc: true },
      { label: "menuAddPassword", event: { type: "add-password" }, requiresDoc: true },
      { label: "menuRemovePassword", event: { type: "remove-password" }, requiresDoc: true, requiresProtected: true },
      { label: "menuCertSign", event: { type: "cert-sign" }, requiresDoc: true },
      { label: "btnCompress", shortcut: "Ctrl+Shift+E", event: { type: "compress" }, icon: ICON_FEAT_COMPRESS, requiresDoc: true },
      { label: "menuMerge", event: { type: "merge" }, icon: ICON_FEAT_MERGE },
      { label: "menuImagesToPdf", event: { type: "images-to-pdf" } },
      null,
      { label: "menuOcr", event: { type: "ocr" }, icon: ICON_FEAT_SCAN, requiresDoc: true },
      { label: "menuCleanScan", event: { type: "clean-scan" }, requiresDoc: true },
      { label: "menuExportText", event: { type: "export-text" }, requiresDoc: true },
      { label: "menuExportImages", event: { type: "export-images" }, requiresDoc: true },
      null,
      { label: "menuPrint", shortcut: "Ctrl+P", event: { type: "print" }, icon: ICON_FEAT_PRINT, requiresDoc: true },
      null,
      { label: "menuSettings", event: { type: "settings" }, icon: ICON_SETTINGS },
    ],
  },
  {
    id: "edit",
    label: "menuEdit",
    items: [
      { label: "menuUndo", shortcut: "Ctrl+Z", event: { type: "undo" }, icon: ICON_C_UNDO, requiresDoc: true },
      { label: "menuRedo", shortcut: "Ctrl+Y", event: { type: "redo" }, icon: ICON_C_REDO, requiresDoc: true },
    ],
  },
  {
    id: "view",
    label: "menuView",
    items: [
      { label: "menuZoomIn", shortcut: "Ctrl++", event: { type: "zoom-in" }, icon: ICON_ZOOM_IN, requiresDoc: true },
      { label: "menuZoomOut", shortcut: "Ctrl+−", event: { type: "zoom-out" }, icon: ICON_ZOOM_OUT, requiresDoc: true },
      { label: "menuResetZoom", shortcut: "Ctrl+0", event: { type: "zoom-set", scale: CSS_UNITS }, requiresDoc: true },
      null,
      { label: "menuFitWidth", event: { type: "fit-width" }, icon: ICON_FIT_WIDTH, requiresDoc: true },
      { label: "menuFitHeight", event: { type: "fit-height" }, icon: ICON_FIT_HEIGHT, requiresDoc: true },
      null,
      { label: "menuRotate", event: { type: "rotate" }, icon: ICON_ROTATE_CW, requiresDoc: true },
      null,
      { label: "menuSplitView", shortcut: "Ctrl+\\", event: { type: "toggle-split" }, requiresDoc: true },
      null,
      { label: "menuSlideshowStart", shortcut: "F5", event: { type: "slideshow", from: "first" }, icon: ICON_SLIDESHOW, requiresDoc: true },
      { label: "menuSlideshowCurrent", shortcut: "Shift+F5", event: { type: "slideshow", from: "current" }, requiresDoc: true },
    ],
  },
  {
    id: "pages",
    label: "menuPages",
    items: [
      { label: "menuManagePages", event: { type: "pages" }, icon: ICON_FEAT_PAGES, requiresDoc: true },
      { label: "menuSplit", event: { type: "split" }, icon: ICON_FEAT_SPLIT, requiresDoc: true },
    ],
  },
];
