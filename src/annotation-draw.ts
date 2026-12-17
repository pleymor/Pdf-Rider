// Drawing of PDF Rider's annotations on a 2D canvas: the overlay on screen
// (CanvasOverlay) and the pages rendered for printing and for the print
// preview (PdfViewer) go through the same code, so the printout shows what
// the screen shows.
import { rgbToCss, type Annotation, type TextEditAnnotation } from "./models";
import { drawSignatureVector } from "./signature-ink";
import { markupLine, STRIKE_AT, UNDERLINE_AT } from "./text-markup";
import { nibHalf, NIB_HAIRLINE, pressureWidth } from "./ink";
import { editFontFamily } from "./text-edit";

/** Where the page is on the canvas. */
export interface AnnotationGeometry {
  /** PDF user-space point → canvas pixels (rotation included). */
  toCanvas(pdfX: number, pdfY: number): [number, number];
  /** Canvas pixels per PDF point. */
  scale: number;
  /** Page rotation on the canvas, in degrees. */
  rotation: number;
  /**
   * Canvas pixels per unit of line width. The overlay keeps strokes at their
   * screen width at any zoom (1); a page rendered for printing passes `scale`,
   * so a stroke is as thick on paper as in the saved file (in points).
   */
  lineScale: number;
}

export function textFont(ann: { italic: boolean; bold: boolean; fontSize: number }, scale: number): string {
  return `${ann.italic ? "italic" : "normal"} ${ann.bold ? "bold" : "300"} ${ann.fontSize * scale}px Segoe UI, Helvetica, Arial, sans-serif`;
}

/** The CSS font closest to an edited run's (its preview until saved). */
export function textEditFont(ann: Pick<TextEditAnnotation, "italic" | "bold" | "size" | "family" | "similar">, scale: number): string {
  return `${ann.italic ? "italic" : "normal"} ${ann.bold ? "bold" : "normal"} ${ann.size * scale}px ${editFontFamily(ann)}`;
}

/** Split text on explicit newlines then word-wrap each paragraph to maxWidth. */
export function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const result: string[] = [];
  for (const para of text.split("\n")) {
    if (!para) { result.push(""); continue; }
    const words = para.split(" ");
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        result.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    result.push(line);
  }
  return result;
}

/** The decoded image of an image signature (not needed for a vector one). */
export function loadSignatureImage(imageData: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = `data:image/png;base64,${imageData}`;
  return img.decode().then(() => img);
}

/**
 * Draw `ann`. An image signature is drawn only when its decoded `image` is
 * given (see loadSignatureImage).
 */
export function drawAnnotation(ctx: CanvasRenderingContext2D, ann: Annotation, geo: AnnotationGeometry, image?: CanvasImageSource): void {
  // A note is an icon over the page (see notes.ts), not drawn: nor printed.
  if (ann.kind === "note") return;
  const { scale, lineScale } = geo;
  // How far the page has turned since the annotation was placed upright.
  const rotRad = (relativeRotation(ann, geo.rotation) * Math.PI) / 180;

  if (ann.kind === "rect") {
    const [x1, y1] = geo.toCanvas(ann.x, ann.y + ann.height); // PDF top-left
    const [x2, y2] = geo.toCanvas(ann.x + ann.width, ann.y);  // PDF bottom-right
    ctx.strokeStyle = rgbToCss(ann.color);
    ctx.lineWidth   = ann.strokeWidth * lineScale;
    ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));

  } else if (ann.kind === "circle") {
    const [x1, y1] = geo.toCanvas(ann.x, ann.y + ann.height);
    const [x2, y2] = geo.toCanvas(ann.x + ann.width, ann.y);
    ctx.strokeStyle = rgbToCss(ann.color);
    ctx.lineWidth   = ann.strokeWidth * lineScale;
    ctx.beginPath();
    ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();

  } else if (ann.kind === "text") {
    const [x, y] = geo.toCanvas(ann.x, ann.y);
    ctx.save();
    ctx.translate(x, y);
    if (rotRad !== 0) ctx.rotate(rotRad);
    ctx.fillStyle = rgbToCss(ann.color);
    ctx.font      = textFont(ann, scale);
    ctx.textAlign = ann.alignment as CanvasTextAlign;
    const lineH   = ann.fontSize * scale * 1.2;
    const maxW    = ann.width * scale;
    const tx      = ann.alignment === "left" ? 0 : ann.alignment === "right" ? maxW : maxW / 2;
    const lines   = wrapLines(ctx, ann.content, maxW);
    lines.forEach((line, i) => {
      const ly = i * lineH;
      ctx.fillText(line, tx, ly);
      if (ann.underline) {
        const w      = ctx.measureText(line).width;
        const ulY    = ly + ann.fontSize * scale * 0.12;
        const startX = ann.alignment === "left" ? 0 : ann.alignment === "right" ? tx - w : tx - w / 2;
        ctx.strokeStyle = rgbToCss(ann.color);
        ctx.lineWidth   = lineScale;
        ctx.beginPath();
        ctx.moveTo(startX, ulY);
        ctx.lineTo(startX + w, ulY);
        ctx.stroke();
      }
    });
    ctx.restore();

  } else if (ann.kind === "markup") {
    ctx.save();
    if (ann.style === "highlight") {
      // Like a highlighter pen: tints the paper, the text stays as dark.
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = rgbToCss(ann.color);
      ctx.beginPath();
      for (const q of ann.quads) {
        const pts = [geo.toCanvas(q[0], q[1]), geo.toCanvas(q[2], q[3]), geo.toCanvas(q[6], q[7]), geo.toCanvas(q[4], q[5])];
        ctx.moveTo(...pts[0]);
        for (const p of pts.slice(1)) ctx.lineTo(...p);
        ctx.closePath();
      }
      ctx.fill();
    } else {
      const t = ann.style === "underline" ? UNDERLINE_AT : STRIKE_AT;
      ctx.strokeStyle = rgbToCss(ann.color);
      ctx.lineCap = "butt";
      for (const q of ann.quads) {
        const { from, to, width } = markupLine(q, t);
        ctx.lineWidth = width * scale;
        ctx.beginPath();
        ctx.moveTo(...geo.toCanvas(...from));
        ctx.lineTo(...geo.toCanvas(...to));
        ctx.stroke();
      }
    }
    ctx.restore();

  } else if (ann.kind === "ink" && ann.nib === "calligraphy") {
    // As src-tauri/src/pdf/ink.rs saves it: the area the nib sweeps between
    // consecutive points, one shape per segment, all turning the same way and
    // filled together (no seams, no hole where a stroke turns back over
    // itself), then a hairline down the middle; a tap is the nib's short
    // slanted mark. As the signature's nib (src/signature-ink.ts).
    const css = rgbToCss(ann.color);
    ctx.save();
    ctx.fillStyle = css;
    ctx.strokeStyle = css;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const hairline = ann.strokeWidth * NIB_HAIRLINE * scale;
    // The nib in canvas pixels, at a PDF point (turns with the page).
    const nibAt = (x: number, y: number, w: number): [number, number] => {
      const [hx, hy] = nibHalf(w);
      const [ax, ay] = geo.toCanvas(x, y), [bx, by] = geo.toCanvas(x + hx, y + hy);
      return [bx - ax, by - ay];
    };
    const paths: [number, number][][] = [];
    const taps: { at: [number, number]; nib: [number, number] }[] = [];
    ctx.beginPath();
    ann.strokes.forEach((s, i) => {
      const n = s.length >> 1;
      if (!n) return;
      const pr = ann.pressures?.[i]?.length === n ? ann.pressures[i] : null;
      const width = (k: number) => pr ? pressureWidth(ann.strokeWidth, n > 1 ? (pr[k] + pr[k + 1]) / 2 : pr[0]) : ann.strokeWidth;
      const pts = Array.from({ length: n }, (_, k) => geo.toCanvas(s[2 * k], s[2 * k + 1]));
      if (n === 1) { taps.push({ at: pts[0], nib: nibAt(s[0], s[1], width(0)) }); return; }
      for (let k = 0; k + 1 < n; k++) {
        const [hx, hy] = nibAt(s[2 * k], s[2 * k + 1], width(k));
        const [[x0, y0], [x1, y1]] = [pts[k], pts[k + 1]];
        const q: [number, number][] = [[x0 + hx, y0 + hy], [x1 + hx, y1 + hy], [x1 - hx, y1 - hy], [x0 - hx, y0 - hy]];
        let area = 0;
        for (let j = 0; j < 4; j++) { const p = q[j], r = q[(j + 1) % 4]; area += p[0] * r[1] - r[0] * p[1]; }
        if (area < 0) q.reverse();
        ctx.moveTo(...q[0]);
        for (let j = 1; j < 4; j++) ctx.lineTo(...q[j]);
        ctx.closePath();
      }
      paths.push(pts);
    });
    if (paths.length) ctx.fill("nonzero");
    for (const { at: [x, y], nib: [hx, hy] } of taps) {
      ctx.lineWidth = hairline * 1.5;
      ctx.beginPath();
      ctx.moveTo(x - hx, y - hy);
      ctx.lineTo(x + hx, y + hy);
      ctx.stroke();
    }
    for (const pts of paths) {
      ctx.lineWidth = hairline;
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      for (const p of pts.slice(1)) ctx.lineTo(...p);
      ctx.stroke();
    }
    ctx.restore();

  } else if (ann.kind === "ink") {
    // As src-tauri/src/pdf/ink.rs saves it: round caps and joins; one path
    // per stroke, or one line per segment where the pen's pressure sets its
    // width. Widths are in points: the line is on the paper (zooms with it).
    ctx.save();
    ctx.strokeStyle = rgbToCss(ann.color);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ann.strokes.forEach((s, i) => {
      const n = s.length >> 1;
      if (!n) return;
      const pr = ann.pressures?.[i]?.length === n ? ann.pressures[i] : null;
      if (pr && n > 1) {
        for (let k = 0; k < n - 1; k++) {
          ctx.lineWidth = pressureWidth(ann.strokeWidth, (pr[k] + pr[k + 1]) / 2) * scale;
          ctx.beginPath();
          ctx.moveTo(...geo.toCanvas(s[2 * k], s[2 * k + 1]));
          ctx.lineTo(...geo.toCanvas(s[2 * k + 2], s[2 * k + 3]));
          ctx.stroke();
        }
        return;
      }
      ctx.lineWidth = (pr ? pressureWidth(ann.strokeWidth, pr[0]) : ann.strokeWidth) * scale;
      ctx.beginPath();
      ctx.moveTo(...geo.toCanvas(s[0], s[1]));
      // A tap: a dot, drawn by the round caps of a line of no length.
      if (n === 1) ctx.lineTo(...geo.toCanvas(s[0], s[1]));
      for (let k = 1; k < n; k++) ctx.lineTo(...geo.toCanvas(s[2 * k], s[2 * k + 1]));
      ctx.stroke();
    });
    ctx.restore();

  } else if (ann.kind === "textEdit") {
    // Invisible (OCR) text: nothing to see change.
    if (ann.invisible) return;
    const [x, y] = geo.toCanvas(ann.x, ann.baseline);
    ctx.save();
    ctx.translate(x, y);
    if (rotRad !== 0) ctx.rotate(rotRad);
    ctx.font = textEditFont(ann, scale);
    const width = Math.max(ann.width * scale, ctx.measureText(ann.content).width);
    const above = ann.size * scale * 0.95;
    const below = ann.size * scale * 0.3;
    // The old line, covered with the page's colour around it.
    ctx.fillStyle = rgbToCss(ann.background);
    ctx.fillRect(-1, -above, width + 2, above + below);
    ctx.fillStyle = rgbToCss(ann.color);
    ctx.textAlign = "left";
    ctx.fillText(ann.content, 0, 0);
    ctx.restore();

  } else if (ann.kind === "signature") {
    if (!ann.vector && !image) return;
    // Centre of its box; the signature's own width and height (the box's,
    // swapped when it was placed on a page turned a quarter).
    const [x1, y1] = geo.toCanvas(ann.x, ann.y);
    const [x2, y2] = geo.toCanvas(ann.x + ann.width, ann.y + ann.height);
    const quarter = normRotation(ann.rotation ?? 0) % 180 !== 0;
    const w = (quarter ? ann.height : ann.width) * scale;
    const h = (quarter ? ann.width : ann.height) * scale;
    ctx.save();
    ctx.translate((x1 + x2) / 2, (y1 + y2) / 2);
    if (rotRad !== 0) ctx.rotate(rotRad);
    // Vector signature: paths, sharp at any zoom.
    if (ann.vector) drawSignatureVector(ctx, ann.vector, -w / 2, -h / 2, w);
    else ctx.drawImage(image!, -w / 2, -h / 2, w, h);
    ctx.restore();
  }
}

/** `deg` in [0, 360). */
export function normRotation(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}

/** Turn on the canvas, in degrees clockwise, of `ann` drawn on a page shown at `pageRotation`. */
export function relativeRotation(ann: Annotation, pageRotation: number): number {
  const own = ann.kind === "text" || ann.kind === "signature" ? ann.rotation ?? 0 : 0;
  return normRotation(pageRotation - own);
}

/** Draw every annotation of a page, waiting for image signatures to decode (printing). */
export async function drawAnnotations(ctx: CanvasRenderingContext2D, anns: Annotation[], geo: AnnotationGeometry): Promise<void> {
  const images = await Promise.all(anns.map(a =>
    a.kind === "signature" && !a.vector && a.imageData ? loadSignatureImage(a.imageData).catch(() => undefined) : undefined));
  anns.forEach((a, i) => drawAnnotation(ctx, a, geo, images[i]));
}
