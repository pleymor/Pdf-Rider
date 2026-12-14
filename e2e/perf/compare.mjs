#!/usr/bin/env node
// Before/after table from two JSON outputs of perf.e2e.mjs (JSON=path):
//   node e2e/perf/compare.mjs before.json after.json
import { readFileSync } from "node:fs";
const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, "utf8")));
const f = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const ab = (x, y, d = 0) => `${f(x, d)} → ${f(y, d)}`;
console.log("| Fichier | 1er canvas (ms) | getDocument (ms) | tailles des pages (ms) | 1500 px/s : blanc % ; latence p95 | 6000 px/s : blanc % ; latence p95 | Canvas max pendant le défilement (Mio) |");
console.log("|---|---|---|---|---|---|---|");
for (const r of a) {
  const s = b.find((x) => x.file === r.file);
  if (!s) continue;
  const sc = (o, i) => o.scrolls[i];
  const scroll = (i) => r.scrolls[i] ? `${ab(sc(r, i).blankFramePct, sc(s, i).blankFramePct)} ; ${ab(sc(r, i).latencyP95, sc(s, i).latencyP95)}` : "–";
  const mem = r.scrolls.length ? ab(Math.max(...r.scrolls.map((x) => x.maxCanvasMiB)), Math.max(...s.scrolls.map((x) => x.maxCanvasMiB))) : "–";
  console.log(`| ${r.file.replace(".pdf", "")} | ${ab(r.open.firstCanvasPainted, s.open.firstCanvasPainted)} | ${ab(r.open.getDocument, s.open.getDocument)} | ${ab(r.open.pageSizesLoop, s.open.pageSizesLoop)} | ${scroll(0)} | ${scroll(1)} | ${mem} |`);
}
