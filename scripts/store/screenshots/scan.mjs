// The scanned invoice of the Store screenshots and the trailer: a crooked,
// yellowed scan with a rubber stamp, drawn in the app's page, as an
// image-only PDF (no text: the OCR has something to read). Every name, place
// and figure is made up. Used by capture.mjs and ../trailer/record.mjs.
import { deflateSync } from "node:zlib";

/** The scanned invoice: lines drawn into the image (synthetic). */
export const scanText = (docLang) => docLang === "fr" ? ({
  head: "Atelier Vélo du Canal", sub: "Réparation et entretien de vélos",
  title: "FACTURE N° 2026-0417", meta: ["Date : 3 décembre 2026", "Client : C. Dubois"],
  rows: [["Révision complète", "1", "65,00"], ["Pneu 700x28 et chambre à air", "2", "58,00"], ["Câbles et gaines de frein", "1", "24,50"], ["Réglage du dérailleur", "1", "15,00"]],
  head3: ["Désignation", "Qté", "Montant"], total: "Total TTC : 162,50 EUR", stamp: "PAYÉ", thanks: "Merci de votre visite !",
}) : ({
  head: "Canal Street Bike Workshop", sub: "Bicycle repairs and servicing",
  title: "INVOICE No. 2026-0417", meta: ["Date: 3 December 2026", "Customer: C. Dawson"],
  rows: [["Full service", "1", "65.00"], ["Tyre 700x28 and inner tube", "2", "58.00"], ["Brake cables and housing", "1", "24.50"], ["Derailleur adjustment", "1", "15.00"]],
  head3: ["Description", "Qty", "Amount"], total: "Total: 162.50 EUR", stamp: "PAID", thanks: "Thank you for your visit!",
});


/** A one-page PDF drawing an RGB image over the whole A4 page. */
export function imagePdf(px, w, h) {
  const data = deflateSync(px);
  const content = Buffer.from("q 595 0 0 842 0 0 cm /Im1 Do Q", "latin1");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
    [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>`, data],
    [`<< /Length ${content.length} >>`, content],
  ];
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  let len = parts[0].length;
  const offsets = [];
  for (const [i, o] of objs.entries()) {
    offsets.push(len);
    const b = typeof o === "string"
      ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1")
      : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o[0]}\nstream\n`, "latin1"), o[1], Buffer.from("\nendstream\nendobj\n", "latin1")]);
    parts.push(b); len += b.length;
  }
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) tail += `${String(off).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  parts.push(Buffer.from(tail, "latin1"));
  return Buffer.concat(parts);
}

/** The scan as a PDF file (Buffer), drawn by the page of a running app. */
export async function scanPdf(page, docLang) {
  const { w, h, b64 } = await page.evaluate((S) => {
    const w = 1654, h = 2339;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    const light = g.createLinearGradient(0, 0, w, h);
    light.addColorStop(0, "#f3ecd8"); light.addColorStop(1, "#ddd3b8");
    g.fillStyle = light; g.fillRect(0, 0, w, h);
    g.save();
    g.translate(w / 2, h / 2); g.rotate(1.2 * Math.PI / 180); g.translate(-w / 2, -h / 2);
    g.fillStyle = "#2a2622";
    g.beginPath(); g.arc(210, 250, 56, 0, Math.PI * 2); g.lineWidth = 10; g.strokeStyle = "#2a2622"; g.stroke();
    g.beginPath(); g.arc(210, 250, 20, 0, Math.PI * 2); g.fill();
    g.font = "bold 58px Georgia"; g.fillText(S.head, 300, 250);
    g.font = "34px Arial"; g.fillText(S.sub, 300, 300);
    g.font = "bold 50px Arial"; g.fillText(S.title, 160, 500);
    g.font = "38px Arial"; S.meta.forEach((m, i) => g.fillText(m, 160, 580 + i * 58));
    let y = 820;
    g.font = "bold 36px Arial";
    g.fillText(S.head3[0], 160, y); g.fillText(S.head3[1], 1040, y); g.fillText(S.head3[2], 1260, y);
    g.fillRect(160, y + 24, 1330, 4);
    g.font = "38px Arial";
    for (const r of S.rows) { y += 96; g.fillText(r[0], 160, y); g.fillText(r[1], 1060, y); g.fillText(r[2], 1280, y); }
    g.fillRect(860, y + 50, 630, 4);
    g.font = "bold 44px Arial"; g.fillText(S.total, 880, y + 130);
    g.font = "italic 38px Georgia"; g.fillText(S.thanks, 160, y + 330);
    // A blue rubber stamp, a little crooked
    g.save(); g.translate(1180, y + 420); g.rotate(-0.22);
    g.strokeStyle = "rgba(30, 70, 170, 0.8)"; g.lineWidth = 9; g.strokeRect(-170, -70, 340, 140);
    g.fillStyle = "rgba(30, 70, 170, 0.8)"; g.font = "bold 84px Arial"; g.textAlign = "center"; g.fillText(S.stamp, 0, 30);
    g.restore();
    g.restore();
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    g.fillStyle = "#3a3530";
    for (let i = 0; i < 260; i++) g.fillRect(rnd() * w, 1500 + rnd() * (h - 1600), 2 + rnd() * 3, 2 + rnd() * 3);
    g.fillStyle = "#1c1a18"; g.fillRect(0, 0, 22, h);
    const rgba = g.getImageData(0, 0, w, h).data;
    const rgb = new Uint8Array(w * h * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      const n = ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) % 11 - 5;
      rgb[j] = Math.max(0, Math.min(255, rgba[i] + n));
      rgb[j + 1] = Math.max(0, Math.min(255, rgba[i + 1] + n));
      rgb[j + 2] = Math.max(0, Math.min(255, rgba[i + 2] + n));
    }
    let s = "";
    for (let i = 0; i < rgb.length; i += 0x8000) s += String.fromCharCode(...rgb.subarray(i, i + 0x8000));
    return { w, h, b64: btoa(s) };
  }, scanText(docLang));
  return imagePdf(Buffer.from(b64, "base64"), w, h);
}
