// Password-protected test PDFs, written with the standard security handler
// of ISO 32000 (algorithms 1, 2, 3, 5 and 2.B, 8, 9, 10) implemented here
// with Node's own crypto, independently of the app's PDF library (lopdf) and
// of its viewer (pdf.js), so the tests check them against the spec and not
// against themselves.
//
//   rc4-128  V2 R3, RC4 with a 128-bit key (Acrobat 5 "128-bit RC4")
//   aes-128  V4 R4, AESV2 crypt filter (Acrobat 7)
//   aes-256  V5 R6, AESV3 crypt filter (Acrobat X, PDF 2.0)
//
// Each document has `pages` pages reading "<title> - page N" (strings drawn
// in an encrypted content stream) and an encrypted /Info /Title, so both
// streams and strings must be decrypted to show it.
//
//   node e2e/encrypted-pdfs.mjs <folder>   writes the fixtures of FIXTURES there
import { createHash, createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");

/** Every permission granted (bits 1-2 clear, as required). */
export const ALL_PERMISSIONS = -4;
/** Printing, changing, copying, annotating, filling, extracting and assembling denied. */
export const NO_PERMISSIONS = -3904;

const md5 = (...parts) => createHash("md5").update(Buffer.concat(parts)).digest();
const int32le = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };

function rc4(key, data) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.alloc(data.length);
  let a = 0; j = 0;
  for (let k = 0; k < data.length; k++) {
    a = (a + 1) & 255; j = (j + s[a]) & 255; [s[a], s[j]] = [s[j], s[a]];
    out[k] = data[k] ^ s[(s[a] + s[j]) & 255];
  }
  return out;
}
const xorKey = (key, i) => Buffer.from(key.map((b) => b ^ i));
const padded = (pw) => Buffer.concat([Buffer.from(pw, "latin1"), PAD]).subarray(0, 32);

function aesCbc(bits, key, iv, data, pad = true) {
  const c = createCipheriv(`aes-${bits}-cbc`, key, iv);
  c.setAutoPadding(pad);
  return Buffer.concat([c.update(data), c.final()]);
}

/** R3/R4: O (algorithm 3), the file key (algorithm 2) and U (algorithm 5). */
function legacyKeys(userPw, ownerPw, p, id, encryptMetadata) {
  let h = md5(padded(ownerPw || userPw));
  for (let i = 0; i < 50; i++) h = md5(h);
  const ownerKey = h.subarray(0, 16);
  let o = rc4(ownerKey, padded(userPw));
  for (let i = 1; i <= 19; i++) o = rc4(xorKey(ownerKey, i), o);

  let k = md5(padded(userPw), o, int32le(p), id, encryptMetadata ? Buffer.alloc(0) : Buffer.from([255, 255, 255, 255]));
  for (let i = 0; i < 50; i++) k = md5(k.subarray(0, 16));
  const key = k.subarray(0, 16);

  let u = rc4(key, md5(PAD, id));
  for (let i = 1; i <= 19; i++) u = rc4(xorKey(key, i), u);
  return { o, u: Buffer.concat([u, Buffer.alloc(16)]), key };
}

/** Algorithm 2.B (R6): the hash of a password. */
function hash6(pw, salt, udata) {
  let k = createHash("sha256").update(Buffer.concat([pw, salt, udata])).digest();
  for (let i = 0; ; i++) {
    const k1 = Buffer.concat(Array(64).fill(Buffer.concat([pw, k, udata])));
    const e = aesCbc(128, k.subarray(0, 16), k.subarray(16, 32), k1, false);
    let sum = 0;
    for (let b = 0; b < 16; b++) sum += e[b];
    k = createHash(["sha256", "sha384", "sha512"][sum % 3]).update(e).digest();
    if (i >= 63 && e[e.length - 1] <= i - 31) break;
  }
  return k.subarray(0, 32);
}

/** R6: U, UE, O, OE and Perms around a random 256-bit file key (algorithms 8, 9, 10). */
function aes256Keys(userPw, ownerPw, p, encryptMetadata) {
  const key = randomBytes(32);
  const up = Buffer.from(userPw.normalize("NFKC"), "utf8").subarray(0, 127);
  const op = Buffer.from((ownerPw || userPw).normalize("NFKC"), "utf8").subarray(0, 127);
  const zero = Buffer.alloc(16);
  const [uv, uk, ov, ok] = [randomBytes(8), randomBytes(8), randomBytes(8), randomBytes(8)];
  const u = Buffer.concat([hash6(up, uv, Buffer.alloc(0)), uv, uk]);
  const ue = aesCbc(256, hash6(up, uk, Buffer.alloc(0)), zero, key, false);
  const o = Buffer.concat([hash6(op, ov, u), ov, ok]);
  const oe = aesCbc(256, hash6(op, ok, u), zero, key, false);
  const perms = Buffer.concat([int32le(p), Buffer.from([255, 255, 255, 255]), Buffer.from(encryptMetadata ? "Tadb" : "Fadb", "latin1"), randomBytes(4)]);
  const c = createCipheriv("aes-256-ecb", key, null);
  c.setAutoPadding(false);
  return { key, u, ue, o, oe, perms: Buffer.concat([c.update(perms), c.final()]) };
}

const hex = (b) => `<${b.toString("hex").toUpperCase()}>`;
const pdfString = (s) => `(${s.replace(/[\\()]/g, (c) => `\\${c}`)})`;

/**
 * A PDF protected with `method`. `userPassword` "" with an `ownerPassword`:
 * opens without a password, restricted by `permissions` (an owner password
 * only). Returns the file's bytes.
 */
export function buildEncryptedPdf({ method, userPassword = "", ownerPassword = "", permissions = ALL_PERMISSIONS, title = "SECRET", pages = 2 }) {
  if (!["rc4-128", "aes-128", "aes-256"].includes(method)) throw new Error(`unknown method ${method}`);
  const id = randomBytes(16);
  const encryptMetadata = true;
  let encryptDict, objectKey, encrypt;
  if (method === "aes-256") {
    const k = aes256Keys(userPassword, ownerPassword, permissions, encryptMetadata);
    encryptDict = `<< /Filter /Standard /V 5 /R 6 /Length 256 /P ${permissions} /EncryptMetadata true`
      + ` /CF << /StdCF << /Type /CryptFilter /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF`
      + ` /O ${hex(k.o)} /U ${hex(k.u)} /OE ${hex(k.oe)} /UE ${hex(k.ue)} /Perms ${hex(k.perms)} >>`;
    encrypt = (_num, data) => { const iv = randomBytes(16); return Buffer.concat([iv, aesCbc(256, k.key, iv, data)]); };
  } else {
    const k = legacyKeys(userPassword, ownerPassword, permissions, id, encryptMetadata);
    const aes = method === "aes-128";
    encryptDict = aes
      ? `<< /Filter /Standard /V 4 /R 4 /Length 128 /P ${permissions}`
        + ` /CF << /StdCF << /Type /CryptFilter /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF`
        + ` /O ${hex(k.o)} /U ${hex(k.u)} >>`
      : `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${permissions} /O ${hex(k.o)} /U ${hex(k.u)} >>`;
    // Algorithm 1: a key per object (generation 0)
    objectKey = (num) => md5(k.key, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0]), aes ? Buffer.from("sAlT") : Buffer.alloc(0)).subarray(0, 16);
    encrypt = aes
      ? (num, data) => { const iv = randomBytes(16); return Buffer.concat([iv, aesCbc(128, objectKey(num), iv, data)]); }
      : (num, data) => rc4(objectKey(num), data);
  }

  // Objects: each a function of its number, so strings and streams are encrypted with it.
  const objs = [];
  const add = (f) => { objs.push(f); return objs.length; };
  const str = (num, s) => hex(encrypt(num, Buffer.from(s, "latin1")));
  const stream = (num, dict, data) => {
    const enc = encrypt(num, Buffer.from(data, "latin1"));
    return Buffer.concat([Buffer.from(`<< ${dict} /Length ${enc.length} >>\nstream\n`, "latin1"), enc, Buffer.from("\nendstream", "latin1")]);
  };
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (let p = 1; p <= pages; p++) {
    const text = `BT /F1 28 Tf 60 760 Td ${pdfString(`${title} - page ${p}`)} Tj ET`;
    const content = add((num) => stream(num, "", text));
    kids.push(add(() => `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objs[catalog - 1] = () => `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = () => `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  const info = add((num) => `<< /Title ${str(num, title)} /Producer ${str(num, "pdf-rider e2e")} >>`);
  const enc = add(() => encryptDict);

  const chunks = [Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  let length = chunks[0].length;
  const offsets = [];
  objs.forEach((f, i) => {
    const body = f(i + 1);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"), Buffer.from("\nendobj\n", "latin1")]);
    offsets.push(length);
    chunks.push(b);
    length += b.length;
  });
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) tail += `${String(off).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R /Encrypt ${enc} 0 R /ID [${hex(id)} ${hex(id)}] >>\nstartxref\n${length}\n%%EOF\n`;
  chunks.push(Buffer.from(tail, "latin1"));
  return Buffer.concat(chunks);
}

/** The cases the tests open: name, how it is protected, the password that opens it. */
export const FIXTURES = [
  { name: "user-rc4-128", method: "rc4-128", userPassword: "rider-rc4", ownerPassword: "owner-rc4", password: "rider-rc4" },
  { name: "user-aes-128", method: "aes-128", userPassword: "rider-aes128", ownerPassword: "owner-aes128", password: "rider-aes128" },
  { name: "user-aes-256", method: "aes-256", userPassword: "rider-aes256 é", ownerPassword: "owner-aes256", password: "rider-aes256 é" },
  { name: "owner-only", method: "aes-128", userPassword: "", ownerPassword: "owner-only", permissions: NO_PERMISSIONS, password: null },
];

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2];
  if (!dir) { console.error("usage: node e2e/encrypted-pdfs.mjs <folder>"); process.exit(2); }
  mkdirSync(dir, { recursive: true });
  for (const f of FIXTURES) writeFileSync(join(dir, `${f.name}.pdf`), buildEncryptedPdf({ ...f, title: f.name.toUpperCase() }));
  console.log(`wrote ${FIXTURES.length} PDFs to ${dir}`);
}
