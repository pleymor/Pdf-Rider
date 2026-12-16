// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PasswordDialog, ProtectDialog, type AskPassword } from "../password-dialog";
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
const submit = (form: string) => $<HTMLFormElement>(form).requestSubmit();

/** The dialogs as index.html ships them. */
function markup(): string {
  const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
  const doc = new DOMParser().parseFromString(html, "text/html");
  return ["password-dialog", "protect-dialog"].map((id) => doc.getElementById(id)!.outerHTML).join("");
}

const t = getTranslations("en");
const opts = (check: AskPassword["check"]): AskPassword => ({
  title: t.passwordTitle!, lede: t.passwordLede!.replace("{name}", "secret.pdf"), label: t.passwordLabel!,
  submit: t.passwordOpen!, wrong: t.passwordWrong!, empty: t.passwordEmpty!, check,
});

describe("PasswordDialog", () => {
  let dialog: PasswordDialog;
  beforeEach(() => {
    Sheet.closeCurrent(); // a sheet a previous test left open
    document.body.innerHTML = `<button id="opener">open</button>${markup()}`;
    $("#opener").focus();
    dialog = new PasswordDialog($("#password-dialog"));
  });

  it("is an accessible dialog: modal, titled, described, its field labelled and focused", async () => {
    void dialog.ask(opts(async () => "ok"));
    const d = $("#password-dialog");
    expect(d.classList.contains("hidden")).toBe(false);
    expect(d.getAttribute("role")).toBe("dialog");
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect($(`#${d.getAttribute("aria-labelledby")}`).textContent).toBe("Password required");
    expect($(`#${d.getAttribute("aria-describedby")}`).textContent).toBe("secret.pdf is protected by a password. Enter it to open the document.");
    const input = $<HTMLInputElement>("#password-input");
    expect(input.type).toBe("password");
    expect(input.labels?.[0]?.textContent).toBe("Password");
    expect(input.autocomplete).toBe("off");
    expect(document.activeElement).toBe(input);
    expect($("#password-error").getAttribute("role")).toBe("alert");
    expect($("#password-error").hidden).toBe(true);
  });

  it("resolves with the password the check accepts, and forgets it", async () => {
    const tried: string[] = [];
    const answer = dialog.ask(opts(async (pw) => { tried.push(pw); return pw === "right" ? "ok" : "wrong"; }));
    type("#password-input", "right");
    submit("#password-form");
    expect(await answer).toBe("right");
    expect(tried).toEqual(["right"]);
    expect($("#password-dialog").classList.contains("hidden")).toBe(true);
    expect($<HTMLInputElement>("#password-input").value).toBe("");
    expect(document.activeElement).toBe($("#opener"));
  });

  it("says a wrong password is wrong and asks again, the field selected", async () => {
    let settled = false;
    const answer = dialog.ask(opts(async (pw) => (pw === "right" ? "ok" : "wrong")));
    void answer.then(() => { settled = true; });
    type("#password-input", "nope");
    submit("#password-form");
    await tick();
    const input = $<HTMLInputElement>("#password-input");
    expect(settled).toBe(false);
    expect($("#password-error").hidden).toBe(false);
    expect($("#password-error").textContent).toBe(t.passwordWrong);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
    // Typing again clears the message
    type("#password-input", "righ");
    expect($("#password-error").hidden).toBe(true);
    expect(input.getAttribute("aria-invalid")).toBe("false");
    type("#password-input", "right");
    submit("#password-form");
    expect(await answer).toBe("right");
  });

  it("asks for a password when none is typed, without checking", async () => {
    let checks = 0;
    void dialog.ask(opts(async () => { checks++; return "ok"; }));
    submit("#password-form");
    await tick();
    expect(checks).toBe(0);
    expect($("#password-error").textContent).toBe(t.passwordEmpty);
  });

  it("Cancel, Escape and the close button resolve with null", async () => {
    for (const how of ["#password-cancel-btn", "Escape", "#password-close-btn"]) {
      const answer = dialog.ask(opts(async () => "ok"));
      type("#password-input", "typed");
      if (how === "Escape") press("Escape"); else $(how).click();
      expect(await answer, how).toBeNull();
      expect($<HTMLInputElement>("#password-input").value, how).toBe("");
    }
  });

  it("shows the password on demand", () => {
    void dialog.ask(opts(async () => "ok"));
    const show = $<HTMLInputElement>("#password-show");
    show.click();
    expect($<HTMLInputElement>("#password-input").type).toBe("text");
    show.click();
    expect($<HTMLInputElement>("#password-input").type).toBe("password");
  });

  it("a check that fails otherwise closes the dialog with null", async () => {
    const answer = dialog.ask(opts(async () => "failed"));
    type("#password-input", "x");
    submit("#password-form");
    expect(await answer).toBeNull();
    expect($("#password-dialog").classList.contains("hidden")).toBe(true);
  });

  it("asks one question at a time: a second waits for the first", async () => {
    const first = dialog.ask({ ...opts(async () => "ok"), lede: "first.pdf" });
    const second = dialog.ask({ ...opts(async () => "ok"), lede: "second.pdf" });
    expect($("#password-lede").textContent).toBe("first.pdf");
    type("#password-input", "a");
    submit("#password-form");
    expect(await first).toBe("a");
    await tick();
    expect($("#password-lede").textContent).toBe("second.pdf");
    expect($("#password-dialog").classList.contains("hidden")).toBe(false);
    press("Escape");
    expect(await second).toBeNull();
  });
});

describe("ProtectDialog", () => {
  let dialog: ProtectDialog;
  beforeEach(() => {
    Sheet.closeCurrent(); // a sheet a previous test left open
    document.body.innerHTML = `<button id="opener">open</button>${markup()}`;
    $("#opener").focus();
    dialog = new ProtectDialog($("#protect-dialog"), () => t);
  });

  it("labels its three fields and focuses the first", () => {
    void dialog.ask();
    const d = $("#protect-dialog");
    expect(d.getAttribute("role")).toBe("dialog");
    expect(d.getAttribute("aria-modal")).toBe("true");
    for (const id of ["protect-password", "protect-confirm", "protect-owner"]) {
      const input = $<HTMLInputElement>(`#${id}`);
      expect(input.type, id).toBe("password");
      expect(input.autocomplete, id).toBe("new-password");
      expect(input.labels?.[0]?.textContent, id).toBeTruthy();
    }
    expect($<HTMLInputElement>("#protect-owner").getAttribute("aria-describedby")).toBe("protect-owner-hint");
    expect(document.activeElement).toBe($("#protect-password"));
  });

  it("refuses an empty password and two different ones", async () => {
    let settled = false;
    void dialog.ask().then(() => { settled = true; });
    submit("#protect-form");
    expect($("#protect-error").textContent).toBe(t.protectEmpty);
    expect($("#protect-password").getAttribute("aria-invalid")).toBe("true");
    type("#protect-password", "secret");
    type("#protect-confirm", "secreT");
    submit("#protect-form");
    expect($("#protect-error").textContent).toBe(t.protectMismatch);
    expect($("#protect-confirm").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe($("#protect-confirm"));
    await tick();
    expect(settled).toBe(false);
  });

  it("resolves with the passwords, owner optional, and forgets them", async () => {
    const answer = dialog.ask();
    type("#protect-password", "secret");
    type("#protect-confirm", "secret");
    type("#protect-owner", "boss");
    submit("#protect-form");
    expect(await answer).toEqual({ user: "secret", owner: "boss" });
    for (const id of ["protect-password", "protect-confirm", "protect-owner"]) expect($<HTMLInputElement>(`#${id}`).value).toBe("");
    const again = dialog.ask();
    type("#protect-password", "x");
    type("#protect-confirm", "x");
    submit("#protect-form");
    expect(await again).toEqual({ user: "x", owner: "" });
  });

  it("Escape resolves with null", async () => {
    const answer = dialog.ask();
    press("Escape");
    expect(await answer).toBeNull();
  });

  it("shows the passwords on demand", () => {
    void dialog.ask();
    $<HTMLInputElement>("#protect-show").click();
    for (const id of ["protect-password", "protect-confirm", "protect-owner"]) expect($<HTMLInputElement>(`#${id}`).type).toBe("text");
  });
});
