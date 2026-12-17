// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CertSignDialog, SignaturesBar, signEdits, pdfDate, parsePdfDate, signatureStatus, signatureText, appearanceDate,
  type CertSignDeps,
} from "../cert-sign";
import type { CertificateInfo, SignatureCheck } from "../tauri-bridge";
import type { Annotation } from "../models";
import { getTranslations } from "../i18n";
import { Sheet } from "../sheet";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const tick = () => new Promise((r) => setTimeout(r, 0));
const press = (k: string) => {
  const ev = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(ev);
};
const type = (sel: string, value: string) => {
  const el = $<HTMLInputElement>(sel);
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = () => $<HTMLFormElement>("#certsign-form").requestSubmit();
const t = getTranslations("en");

function markup(ids: string[]): string {
  const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
  const doc = new DOMParser().parseFromString(html, "text/html");
  return ids.map((id) => doc.getElementById(id)!.outerHTML).join("");
}

const ADA: CertificateInfo = { id: "A".repeat(40), name: "Ada Lovelace", issuer: "Analytical CA", notAfter: "2028-03-01" };
const BOB: CertificateInfo = { id: "B".repeat(40), name: "Bob Card", issuer: "National ID CA", notAfter: "2030-01-31" };

describe("PDF dates", () => {
  it("are written in the PC's time zone, as PDF dates", () => {
    const at = new Date(Date.UTC(2026, 11, 16, 11, 0, 5));
    expect(pdfDate(at, 60)).toBe("D:20261216120005+01'00'");
    expect(pdfDate(at, -330)).toBe("D:20261216053005-05'30'");
    expect(pdfDate(at, 0)).toBe("D:20261216110005+00'00'");
  });

  it("are read back, with or without a time zone", () => {
    expect(parsePdfDate("D:20261216120005+01'00'")?.toISOString()).toBe("2026-12-16T11:00:05.000Z");
    expect(parsePdfDate("D:20261216110005Z")?.toISOString()).toBe("2026-12-16T11:00:05.000Z");
    expect(parsePdfDate("D:2026")?.getUTCFullYear()).toBe(2026);
    expect(parsePdfDate("yesterday")).toBeNull();
    expect(parsePdfDate(null)).toBeNull();
  });

  it("show in the signature box with the date, time and time zone", () => {
    const s = appearanceDate(new Date(Date.UTC(2026, 11, 16, 11, 0)), "en", 60);
    expect(s).toMatch(/2026/);
    expect(s).toMatch(/UTC\+01:00/);
  });
});

describe("What a signature check says", () => {
  const check = (o: Partial<SignatureCheck>): SignatureCheck => ({
    field: "Signature1", signer: "Ada Lovelace", issuer: "Analytical CA", time: "D:20261216120000+01'00'",
    intact: true, coversWholeFile: true, trusted: true, ...o,
  });

  it("tells valid, untrusted, changed afterwards and invalid apart", () => {
    expect(signatureStatus(check({}))).toBe("valid");
    expect(signatureStatus(check({ trusted: false }))).toBe("untrusted");
    expect(signatureStatus(check({ coversWholeFile: false }))).toBe("changed");
    expect(signatureStatus(check({ coversWholeFile: false, trusted: false }))).toBe("changed");
    expect(signatureStatus(check({ intact: false }))).toBe("invalid");
  });

  it("names the signer in each sentence", () => {
    expect(signatureText(check({}), t)).toBe("Signed by Ada Lovelace. The document has not changed since.");
    expect(signatureText(check({ trusted: false }), t)).toContain("does not trust");
    expect(signatureText(check({ coversWholeFile: false }), t)).toBe("Signed by Ada Lovelace. The document was changed after this signature.");
    expect(signatureText(check({ intact: false, signer: null }), t)).toBe("The signature of an unknown signer is not valid: the document was changed or the signature is damaged.");
  });
});

describe("SignaturesBar", () => {
  let bar: SignaturesBar;
  beforeEach(() => {
    document.body.innerHTML = markup(["sig-bar"]);
    bar = new SignaturesBar($("#sig-bar"), () => t);
  });
  const check = (o: Partial<SignatureCheck>): SignatureCheck => ({
    field: "Signature1", signer: "Ada Lovelace", issuer: "Analytical CA", time: "D:20261216120000+01'00'",
    intact: true, coversWholeFile: true, trusted: true, ...o,
  });

  it("is hidden for a document without signatures", () => {
    bar.show([]);
    expect($("#sig-bar").hidden).toBe(true);
    bar.show(null);
    expect($("#sig-bar").hidden).toBe(true);
  });

  it("says who signed and whether the document changed, in a status region", () => {
    bar.show([check({ trusted: false })]);
    expect($("#sig-bar").hidden).toBe(false);
    expect($("#sig-bar-text").getAttribute("role")).toBe("status");
    expect($("#sig-bar-text").textContent).toBe(t.sigUntrusted!.replace("{name}", "Ada Lovelace"));
    expect($("#sig-bar").dataset.tone).toBe("warn");
    bar.show([check({ intact: false })]);
    expect($("#sig-bar").dataset.tone).toBe("bad");
    bar.show([check({})]);
    expect($("#sig-bar").dataset.tone).toBe("ok");
  });

  it("counts several signatures, the worst sets its tone, and Details lists each", () => {
    bar.show([check({ coversWholeFile: false }), check({ field: "Signature2", signer: "Bob Card", trusted: false })]);
    expect($("#sig-bar-text").textContent).toBe("Signatures in this document: 2");
    expect($("#sig-bar").dataset.tone).toBe("warn");
    const details = $<HTMLButtonElement>("#sig-bar-details");
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect($("#sig-bar-list").hidden).toBe(true);
    details.click();
    expect(details.getAttribute("aria-expanded")).toBe("true");
    const items = [...document.querySelectorAll("#sig-bar-list li")].map((li) => li.textContent ?? "");
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("Signed by Ada Lovelace. The document was changed after this signature.");
    expect(items[0]).toContain("Analytical CA");
    expect(items[1]).toContain("Bob Card");
    details.click();
    expect($("#sig-bar-list").hidden).toBe(true);
  });
});

describe("CertSignDialog", () => {
  let dialog: CertSignDialog;
  let certs: CertificateInfo[];
  let picked: string | null;
  let fileCert: CertificateInfo | Error;
  let checked: Array<[string, string]>;
  const deps: CertSignDeps = {
    listCertificates: async () => certs,
    pickFile: async () => picked,
    checkFile: async (path, password) => {
      checked.push([path, password]);
      if (fileCert instanceof Error) throw fileCert;
      return fileCert;
    },
  };

  beforeEach(() => {
    Sheet.closeCurrent();
    document.body.innerHTML = `<button id="opener">open</button>${markup(["certsign-dialog"])}`;
    $("#opener").focus();
    certs = [ADA, BOB];
    picked = "C:\\certs\\me.pfx";
    fileCert = BOB;
    checked = [];
    dialog = new CertSignDialog($("#certsign-dialog"), () => t, deps);
  });

  it("is an accessible dialog that lists the certificates as radio buttons", async () => {
    void dialog.ask({ hasDrawn: true });
    await tick();
    const d = $("#certsign-dialog");
    expect(d.classList.contains("hidden")).toBe(false);
    expect(d.getAttribute("role")).toBe("dialog");
    expect($(`#${d.getAttribute("aria-labelledby")}`).textContent).toBe("Sign with a certificate");
    const radios = [...document.querySelectorAll<HTMLInputElement>("#certsign-list input[type=radio]")];
    expect(radios).toHaveLength(2);
    const labels = radios.map((r) => r.closest("label")!.textContent ?? "");
    expect(labels[0]).toContain("Ada Lovelace");
    expect(labels[0]).toContain("Issued by Analytical CA, valid until");
    expect(labels[1]).toContain("Bob Card");
    expect(radios.every((r) => !r.checked)).toBe(true);
    expect(document.activeElement).toBe(radios[0]);
  });

  it("asks to choose a certificate, then gives the one chosen", async () => {
    const answer = dialog.ask({ hasDrawn: false });
    await tick();
    submit();
    expect($("#certsign-error").hidden).toBe(false);
    expect($("#certsign-error").textContent).toBe("Choose a certificate.");
    document.querySelectorAll<HTMLInputElement>("#certsign-list input")[1].click();
    expect($("#certsign-error").hidden).toBe(true);
    submit();
    await tick();
    expect(await answer).toEqual({ source: { kind: "store", id: BOB.id }, signer: "Bob Card", visible: true, includeDrawn: false });
    expect($("#certsign-dialog").classList.contains("hidden")).toBe(true);
  });

  it("selects the only certificate there is", async () => {
    certs = [ADA];
    const answer = dialog.ask({ hasDrawn: false });
    await tick();
    expect(document.querySelector<HTMLInputElement>("#certsign-list input")!.checked).toBe(true);
    submit();
    await tick();
    expect((await answer)?.source).toEqual({ kind: "store", id: ADA.id });
  });

  it("says when Windows has no certificate that can sign, and looks again on Refresh", async () => {
    certs = [];
    void dialog.ask({ hasDrawn: false });
    await tick();
    expect($("#certsign-store-status").textContent).toBe(t.certStoreEmpty);
    expect(document.activeElement).toBe($("#certsign-refresh"));
    certs = [ADA];
    $<HTMLButtonElement>("#certsign-refresh").click();
    await tick();
    expect(document.querySelectorAll("#certsign-list input")).toHaveLength(1);
    expect($("#certsign-store-status").textContent).toBe("");
  });

  it("signs with a .pfx file once its password opens it, and forgets the password", async () => {
    const answer = dialog.ask({ hasDrawn: false });
    await tick();
    $<HTMLInputElement>("input[name=certsign-source][value=file]").click();
    expect($("#certsign-file").hidden).toBe(false);
    expect($("#certsign-store").hidden).toBe(true);
    submit();
    await tick();
    expect($("#certsign-error").textContent).toBe("Choose a certificate file.");
    $<HTMLButtonElement>("#certsign-file-btn").click();
    await tick();
    expect($("#certsign-file-name").textContent).toBe("me.pfx");
    fileCert = new Error("WRONG_PASSWORD");
    type("#certsign-password", "nope");
    submit();
    await tick();
    expect($("#certsign-error").textContent).toBe(t.certFileWrong);
    expect($("#certsign-password").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe($("#certsign-password"));
    fileCert = BOB;
    type("#certsign-password", "secret");
    submit();
    await tick();
    await tick();
    expect(await answer).toEqual({ source: { kind: "pfx", path: "C:\\certs\\me.pfx", password: "secret" }, signer: "Bob Card", visible: true, includeDrawn: false });
    expect(checked).toEqual([["C:\\certs\\me.pfx", "nope"], ["C:\\certs\\me.pfx", "secret"]]);
    expect($<HTMLInputElement>("#certsign-password").value).toBe("");
  });

  it("tells a file that is not a certificate, or holds none that can sign", async () => {
    void dialog.ask({ hasDrawn: false });
    await tick();
    $<HTMLInputElement>("input[name=certsign-source][value=file]").click();
    $<HTMLButtonElement>("#certsign-file-btn").click();
    await tick();
    fileCert = new Error("NOT_A_PFX");
    submit();
    await tick();
    expect($("#certsign-error").textContent).toBe(t.certFileInvalid);
    fileCert = new Error("NO_SIGNING_CERTIFICATE");
    submit();
    await tick();
    expect($("#certsign-error").textContent).toBe(t.certFileNoKey);
  });

  it("is visible by default; the drawn signature is offered only when there is one and it shows", async () => {
    let answer = dialog.ask({ hasDrawn: false });
    await tick();
    expect($<HTMLInputElement>("#certsign-visible").checked).toBe(true);
    expect($("#certsign-drawn-row").hidden).toBe(true);
    press("Escape");
    expect(await answer).toBeNull();

    answer = dialog.ask({ hasDrawn: true });
    await tick();
    expect($("#certsign-drawn-row").hidden).toBe(false);
    const drawn = $<HTMLInputElement>("#certsign-drawn");
    drawn.click();
    expect(drawn.checked).toBe(true);
    $<HTMLInputElement>("#certsign-visible").click();
    expect(drawn.disabled).toBe(true);
    document.querySelectorAll<HTMLInputElement>("#certsign-list input")[0].click();
    submit();
    await tick();
    expect(await answer).toEqual({ source: { kind: "store", id: ADA.id }, signer: "Ada Lovelace", visible: false, includeDrawn: false });
  });

  it("answers nothing on Cancel, and returns focus", async () => {
    const answer = dialog.ask({ hasDrawn: false });
    await tick();
    $<HTMLButtonElement>("#certsign-cancel-btn").click();
    expect(await answer).toBeNull();
    expect(document.activeElement).toBe($("#opener"));
  });
});

describe("signEdits", () => {
  it("sends edits of the page's text apart from the annotations, as Save does", () => {
    const rect = { kind: "rect", page: 1, x: 0, y: 0, width: 10, height: 10, color: { r: 0, g: 0, b: 0 }, strokeWidth: 1 } as unknown as Annotation;
    const edit = { kind: "textEdit", page: 1, run: 7, original: "Hello World", content: "Hello Lord" } as unknown as Annotation;
    expect(signEdits([rect, edit], 90, [{ name: "n", value: "v" }])).toEqual({
      annotations: [rect],
      rotationDelta: 90,
      formFields: [{ name: "n", value: "v" }],
      textEdits: [{ page: 1, run: 7, original: "Hello World", content: "Hello Lord" }],
    });
  });
});
