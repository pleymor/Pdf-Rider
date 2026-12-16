// End-to-end harness for certificate signatures (#64): mounts the real Sign
// sheet and signatures bar of index.html, with the app's CSS, the real
// CertSignDialog and SignaturesBar, and stand-ins for Windows (a list of
// certificates, a .pfx picker, a .pfx check whose password is "secret"). The
// driver (certsign.e2e.mjs) uses them from the keyboard in Chromium and draws
// signature boxes. Not part of the app build.
import { CertSignDialog, SignaturesBar, drawAppearance, appearanceDate, type CertChoice } from "../src/cert-sign";
import { getTranslations, applyTranslationsToDOM } from "../src/i18n";
import type { CertificateInfo, SignatureCheck } from "../src/tauri-bridge";

const html = await (await fetch("/index.html")).text();
const doc = new DOMParser().parseFromString(html, "text/html");
document.getElementById("mount")!.innerHTML = ["sig-bar", "certsign-dialog"].map((id) => doc.getElementById(id)!.outerHTML).join("");

let lang = "en";
const t = () => getTranslations(lang);
const CERTS: CertificateInfo[] = [
  { id: "A".repeat(40), name: "Ada Lovelace", issuer: "Analytical Engines CA", notAfter: "2028-03-01" },
  { id: "B".repeat(40), name: "Jean-Baptiste Émile de La Rochefoucauld-Liancourt (Signature qualifiée)", issuer: "Agence Nationale des Titres Sécurisés — Carte d'identité", notAfter: "2031-06-30" },
];
let certs = CERTS;
const dialog = new CertSignDialog(document.getElementById("certsign-dialog")!, t, {
  listCertificates: async () => certs,
  pickFile: async () => "C:\\Users\\me\\Documents\\my certificate.pfx",
  checkFile: async (_path, password) => {
    if (password !== "secret") throw new Error("WRONG_PASSWORD");
    return { id: "C".repeat(40), name: "Grace Hopper", issuer: "Navy CA", notAfter: "2029-12-09" };
  },
});
const bar = new SignaturesBar(document.getElementById("sig-bar")!, t);

declare global {
  interface Window {
    harness: {
      setLang(l: string): void;
      setCerts(empty: boolean): void;
      ask(hasDrawn: boolean): void;
      answer(): CertChoice | null | undefined;
      showBar(checks: SignatureCheck[]): void;
      appearance(name: string, lang: string, withDrawn: boolean): Promise<string>;
    };
  }
}

let last: CertChoice | null | undefined;
window.harness = {
  setLang(l) { lang = l; applyTranslationsToDOM(t()); document.documentElement.dir = l === "ar" || l === "ur" ? "rtl" : "ltr"; bar.applyTranslations(); },
  setCerts(empty) { certs = empty ? [] : CERTS; },
  ask(hasDrawn) {
    last = undefined;
    document.getElementById("opener")!.focus();
    void dialog.ask({ hasDrawn }).then((a) => { last = a; });
  },
  answer: () => last,
  showBar(checks) { bar.show(checks); },
  async appearance(name, l, withDrawn) {
    let drawn: HTMLImageElement | null = null;
    if (withDrawn) {
      const c = document.createElement("canvas");
      c.width = 300; c.height = 100;
      const g = c.getContext("2d")!;
      g.lineWidth = 6; g.beginPath(); g.moveTo(10, 80); g.bezierCurveTo(80, -20, 160, 140, 290, 20); g.stroke();
      drawn = new Image();
      drawn.src = c.toDataURL();
      await drawn.decode();
    }
    const tl = getTranslations(l);
    return drawAppearance({
      label: tl.certAppearanceBy!, name,
      date: tl.certAppearanceDate!.replace("{date}", appearanceDate(new Date(Date.UTC(2026, 11, 16, 11)), l, 60)),
      drawn, rtl: l === "ar" || l === "ur",
    });
  },
};
document.body.dataset.ready = "1";
