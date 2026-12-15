#!/usr/bin/env node
// Synthetic documents for the Store and README screenshots: a community
// garden's annual report, a trail guide, a renovation quote, meeting minutes,
// a budget and a slide deck, in English and French. Every name, place and
// figure is made up. HTML pages printed to PDF by Chrome or Edge (Windows fonts).
//
//   node scripts/store/screenshots/make-docs.mjs <out-dir> [en|fr ...]
//
// Env: BROWSER_CHANNEL (default "chrome"; "msedge"; "" for playwright's own Chromium).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const out = process.argv[2];
if (!out) { console.error("usage: make-docs.mjs <out-dir> [en|fr ...]"); process.exit(2); }
const langs = process.argv.slice(3).length ? process.argv.slice(3) : ["en", "fr"];

const T = {
  en: {
    files: {
      report: "garden-annual-report-2026.pdf", guide: "spring-trail-guide.pdf", quote: "quote-kitchen-renovation.pdf",
      minutes: "minutes-general-meeting.pdf", budget: "budget-2027.pdf", slides: "open-day-2027.pdf",
    },
    org: "Riverside Community Garden",
    reportKicker: "Annual report · 2026",
    reportTitle: "A year<br>in the beds",
    reportLede: "Forty-eight plots, two school groups and one very long summer.",
    glance: "The year at a glance",
    glanceText: "This report covers the twelve months to 30 September 2026. It sets out what the garden grew, what it built and what it spent, and thanks the members who gave their weekends to the beds.",
    stats: [["48", "plots, all taken by March"], ["4.1 t", "of green waste composted"], ["−18 %", "water used, with rain tanks"]],
    chart: "Harvest per month, kg",
    months: ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct"],
    quote: "“We planted for the heat this year, and the beds held up.”",
    body1: "Spring came early and the first beans were picked in May. Eight new raised beds along the north fence brought the total to forty-eight plots, and the waiting list closed at twenty-three households.",
    body2: "Two school groups used the teaching bed on Wednesday mornings from April to October. The rain tanks, connected to the drip lines in May, cut the water bill by almost a fifth.",
    footer: "Riverside Community Garden · Annual report 2026",
    p3Title: "Where the money went",
    p3Lede: "Income came mostly from plot fees and the Saturday market stall. The largest spending was the north fence and its raised beds.",
    table: [["Plot fees", "4 320"], ["Market stall", "2 870"], ["Plant sale", "1 150"], ["Raised beds and fence", "−3 980"], ["Rain tanks and drip lines", "−1 640"], ["Tools and seeds", "−1 210"], ["Insurance", "−640"]],
    total: ["Balance carried over", "870"],
    p4Title: "Next season",
    p4: ["Open the orchard corner: six fruit trees donated by members.", "A second teaching bed for the primary school on Mill Road.", "A tool library, open on Saturday mornings.", "Replace the shed roof before the winter."],
    guideKicker: "Spring 2027", guideTitle: "Coastal trail guide", guideLede: "Five walks between the lighthouse and the river mouth, from an easy hour to a full day.",
    walks: [["Lighthouse loop", "4.2 km", "Easy"], ["Dune boardwalk", "6.8 km", "Easy"], ["Cliff path north", "9.5 km", "Moderate"], ["Estuary and marsh", "12 km", "Moderate"], ["The full coast", "21 km", "Hard"]],
    walkHead: ["Walk", "Distance", "Level"],
    tips: "Good to know", tipsText: "Tide times are posted at the car parks. Keep dogs on a lead from March to July, when birds nest in the dunes.",
    quoteFrom: "Studio Linden · Interior design", quoteNo: "Quote Q-2026-031", quoteDate: "Date: 9 December 2026",
    quoteFor: "For: A. Morgan, 14 Orchard Lane", quoteTitle: "Kitchen renovation",
    qHead: ["Description", "Qty", "Unit", "Total"],
    qRows: [["Design and plans", "1", "850.00", "850.00"], ["Oak worktop, fitted", "4.2 m", "310.00", "1 302.00"], ["Wall tiles, laid", "11 m²", "95.00", "1 045.00"], ["Lighting under cabinets", "6", "68.00", "408.00"], ["Painting, two coats", "1", "620.00", "620.00"]],
    qTotal: [["Subtotal", "4 225.00"], ["VAT 20 %", "845.00"], ["Total", "5 070.00"]],
    qTerms: "Valid for 60 days. 30 % deposit on signing, the balance on completion.",
    qSign: "Accepted by the client", qSignDate: "Date and signature",
    minutesTitle: "Minutes of the general meeting", minutesDate: "14 November 2026 · Garden shed",
    minutes: ["Present: 31 members. Apologies: 6.", "1. The annual report and accounts were approved.", "2. Plot fees stay the same for 2027.", "3. Volunteers are needed for the orchard corner in February.", "4. Next meeting: 13 March 2027."],
    budgetTitle: "Budget 2027", budgetLede: "Proposed to the general meeting.",
    budget: [["Plot fees", "4 400"], ["Market stall", "2 900"], ["Fruit trees", "−900"], ["Teaching bed", "−1 200"], ["Shed roof", "−1 800"], ["Insurance", "−660"]],
    slides: [["Open day", "Saturday 15 May 2027 · 10 am to 4 pm"], ["What's on", "Seed swap · Compost workshop · Children's trail · Soup at noon"], ["Thank you", "See you in the beds"]],
  },
  fr: {
    files: {
      report: "rapport-annuel-jardin-2026.pdf", guide: "guide-des-sentiers.pdf", quote: "devis-renovation-cuisine.pdf",
      minutes: "compte-rendu-assemblee.pdf", budget: "budget-2027.pdf", slides: "portes-ouvertes-2027.pdf",
    },
    org: "Jardin partagé des Berges",
    reportKicker: "Rapport annuel · 2026",
    reportTitle: "Une année<br>au potager",
    reportLede: "Quarante-huit parcelles, deux écoles et un très long été.",
    glance: "L'année en bref",
    glanceText: "Ce rapport couvre les douze mois clos le 30 septembre 2026. Il présente ce que le jardin a cultivé, construit et dépensé, et remercie les membres qui ont donné leurs week-ends aux parcelles.",
    stats: [["48", "parcelles, toutes prises en mars"], ["4,1 t", "de déchets verts compostés"], ["−18 %", "d'eau, grâce aux cuves"]],
    chart: "Récolte par mois, en kg",
    months: ["avr.", "mai", "juin", "juil.", "août", "sept.", "oct."],
    quote: "« Cette année, nous avons planté pour la chaleur, et les parcelles ont tenu. »",
    body1: "Le printemps est arrivé tôt et les premiers haricots ont été cueillis en mai. Huit nouveaux bacs le long de la clôture nord portent le total à quarante-huit parcelles ; la liste d'attente a été close à vingt-trois foyers.",
    body2: "Deux écoles ont utilisé la parcelle pédagogique le mercredi matin d'avril à octobre. Les cuves de récupération, raccordées au goutte-à-goutte en mai, ont réduit la facture d'eau de près d'un cinquième.",
    footer: "Jardin partagé des Berges · Rapport annuel 2026",
    p3Title: "Où est allé l'argent",
    p3Lede: "Les recettes viennent surtout des cotisations et du stand du marché du samedi. La plus grosse dépense : la clôture nord et ses bacs.",
    table: [["Cotisations", "4 320"], ["Stand du marché", "2 870"], ["Vente de plants", "1 150"], ["Bacs et clôture", "−3 980"], ["Cuves et goutte-à-goutte", "−1 640"], ["Outils et semences", "−1 210"], ["Assurance", "−640"]],
    total: ["Solde reporté", "870"],
    p4Title: "La saison prochaine",
    p4: ["Ouvrir le coin verger : six arbres fruitiers offerts par des membres.", "Une deuxième parcelle pédagogique pour l'école du Moulin.", "Une outilthèque, ouverte le samedi matin.", "Refaire le toit de la cabane avant l'hiver."],
    guideKicker: "Printemps 2027", guideTitle: "Guide des sentiers côtiers", guideLede: "Cinq balades entre le phare et l'embouchure, d'une petite heure à la journée.",
    walks: [["Boucle du phare", "4,2 km", "Facile"], ["Ponton des dunes", "6,8 km", "Facile"], ["Sentier des falaises", "9,5 km", "Moyen"], ["Estuaire et marais", "12 km", "Moyen"], ["Toute la côte", "21 km", "Difficile"]],
    walkHead: ["Balade", "Distance", "Niveau"],
    tips: "Bon à savoir", tipsText: "Les horaires des marées sont affichés aux parkings. Chiens en laisse de mars à juillet, quand les oiseaux nichent dans les dunes.",
    quoteFrom: "Atelier Tilleul · Architecture intérieure", quoteNo: "Devis D-2026-031", quoteDate: "Date : 9 décembre 2026",
    quoteFor: "Pour : A. Moreau, 14 allée des Vergers", quoteTitle: "Rénovation de cuisine",
    qHead: ["Désignation", "Qté", "P.U.", "Total"],
    qRows: [["Conception et plans", "1", "850,00", "850,00"], ["Plan de travail chêne, posé", "4,2 m", "310,00", "1 302,00"], ["Faïence murale, posée", "11 m²", "95,00", "1 045,00"], ["Éclairage sous meubles", "6", "68,00", "408,00"], ["Peinture, deux couches", "1", "620,00", "620,00"]],
    qTotal: [["Total HT", "4 225,00"], ["TVA 20 %", "845,00"], ["Total TTC", "5 070,00"]],
    qTerms: "Valable 60 jours. Acompte de 30 % à la signature, le solde à la fin des travaux.",
    qSign: "Bon pour accord", qSignDate: "Date et signature",
    minutesTitle: "Compte rendu de l'assemblée générale", minutesDate: "14 novembre 2026 · Cabane du jardin",
    minutes: ["Présents : 31 membres. Excusés : 6.", "1. Le rapport annuel et les comptes sont approuvés.", "2. Les cotisations restent inchangées en 2027.", "3. On cherche des bénévoles pour le coin verger en février.", "4. Prochaine réunion : 13 mars 2027."],
    budgetTitle: "Budget 2027", budgetLede: "Proposé à l'assemblée générale.",
    budget: [["Cotisations", "4 400"], ["Stand du marché", "2 900"], ["Arbres fruitiers", "−900"], ["Parcelle pédagogique", "−1 200"], ["Toit de la cabane", "−1 800"], ["Assurance", "−660"]],
    slides: [["Portes ouvertes", "Samedi 15 mai 2027 · de 10 h à 16 h"], ["Au programme", "Troc de graines · Atelier compost · Parcours enfants · Soupe à midi"], ["Merci !", "Rendez-vous au potager"]],
  },
};

const CSS = `
@page { size: A4; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #1f2a28; }
.page { width: 210mm; height: 297mm; position: relative; overflow: hidden; page-break-after: always; padding: 22mm 20mm; }
.page:last-child { page-break-after: auto; }
h1, h2, h3 { font-family: Georgia, "Times New Roman", serif; font-weight: 700; margin: 0; color: #1d4b44; }
h2 { font-size: 23pt; margin-bottom: 4mm; }
p { font-size: 10.5pt; line-height: 1.55; margin: 0 0 3.5mm; }
.kicker { font-size: 8.5pt; letter-spacing: .22em; text-transform: uppercase; color: #c9973f; font-weight: 600; }
.foot { position: absolute; left: 20mm; right: 20mm; bottom: 12mm; border-top: .3mm solid #d7dedc; padding-top: 2.5mm; font-size: 7.5pt; color: #7a8784; display: flex; justify-content: space-between; }
.stats { display: flex; gap: 5mm; margin: 6mm 0 8mm; }
.stat { flex: 1; background: #eef4f2; border-radius: 3mm; padding: 4.5mm 5mm; }
.stat b { display: block; font-family: Georgia, serif; font-size: 20pt; color: #1d6b5f; }
.stat span { font-size: 8pt; color: #4f5f5b; }
.cols { columns: 2; column-gap: 8mm; }
blockquote { margin: 6mm 0; padding-left: 5mm; border-left: 1.2mm solid #e0b25a; font-family: Georgia, serif; font-size: 13pt; color: #1d6b5f; line-height: 1.4; }
table { width: 100%; border-collapse: collapse; font-size: 10pt; }
td, th { padding: 2.6mm 2mm; border-bottom: .3mm solid #e1e7e5; text-align: left; }
th { font-size: 8pt; text-transform: uppercase; letter-spacing: .08em; color: #6b7a76; font-weight: 600; }
td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; }
tr.total td { font-weight: 700; border-bottom: none; border-top: .6mm solid #1d4b44; }
`;

function bars(values, labels) {
  const max = Math.max(...values);
  const w = 160, h = 62, bw = w / values.length;
  const rects = values.map((v, i) => {
    const bh = (v / max) * (h - 10);
    const x = i * bw + bw * 0.18, y = h - bh;
    const fill = v === max ? "#1d6b5f" : "#8cc3b8";
    return `<rect x="${x}" y="${y}" width="${bw * 0.64}" height="${bh}" rx="1" fill="${fill}"/>`
      + `<text x="${x + bw * 0.32}" y="${y - 1.6}" font-size="3.2" text-anchor="middle" fill="#4f5f5b">${v}</text>`
      + `<text x="${x + bw * 0.32}" y="${h + 5}" font-size="3.2" text-anchor="middle" fill="#7a8784">${labels[i]}</text>`;
  }).join("");
  return `<svg viewBox="0 -4 ${w} ${h + 10}" width="100%"><line x1="0" y1="${h}" x2="${w}" y2="${h}" stroke="#b8c6c2" stroke-width=".3"/>${rects}</svg>`;
}

function report(t) {
  const cover = `<div class="page" style="padding:0;background:#163f3a;color:#fff">
    <svg viewBox="0 0 210 297" width="210mm" height="297mm" style="position:absolute;inset:0">
      <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f5b52"/><stop offset="1" stop-color="#163f3a"/></linearGradient></defs>
      <rect width="210" height="297" fill="url(#sky)"/>
      <circle cx="150" cy="92" r="26" fill="#f0cf86"/>
      <path d="M0 170 Q40 140 80 160 T160 150 T210 158 V297 H0Z" fill="#2c6d5f"/>
      <path d="M0 195 Q50 172 105 188 T210 182 V297 H0Z" fill="#245c50"/>
      ${Array.from({ length: 9 }, (_, i) => `<g transform="translate(${18 + i * 22} ${206 + (i % 2) * 4})"><rect x="-6" y="0" width="12" height="5" rx="1" fill="#183f37"/><path d="M-4 0 q2 -9 4 -10 q2 1 4 10z" fill="#7fc0a2"/><path d="M-1 0 q-5 -6 -7 -5 q1 4 7 5z" fill="#5fa985"/></g>`).join("")}
    </svg>
    <div style="position:absolute;left:20mm;top:22mm;font-size:8.5pt;letter-spacing:.22em;text-transform:uppercase;font-weight:600">${t.org}</div>
    <div style="position:absolute;left:20mm;right:20mm;bottom:28mm">
      <div class="kicker">${t.reportKicker}</div>
      <h1 style="color:#fff;font-size:40pt;line-height:1.05;margin:4mm 0 5mm">${t.reportTitle}</h1>
      <p style="font-size:12pt;color:#d7ebe4">${t.reportLede}</p>
    </div></div>`;
  const p2 = `<div class="page">
    <h2>${t.glance}</h2><p>${t.glanceText}</p>
    <div class="stats">${t.stats.map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join("")}</div>
    <h3 style="font-size:11pt;margin-bottom:3mm">${t.chart}</h3>
    ${bars([42, 118, 236, 318, 341, 207, 96], t.months)}
    <blockquote>${t.quote}</blockquote>
    <div class="cols"><p>${t.body1}</p><p>${t.body2}</p></div>
    <div class="foot"><span>${t.footer}</span><span>2</span></div></div>`;
  const p3 = `<div class="page"><h2>${t.p3Title}</h2><p>${t.p3Lede}</p>
    <table style="margin-top:6mm">${t.table.map(([a, b]) => `<tr><td>${a}</td><td class="n">${b} €</td></tr>`).join("")}
    <tr class="total"><td>${t.total[0]}</td><td class="n">${t.total[1]} €</td></tr></table>
    <div class="foot"><span>${t.footer}</span><span>3</span></div></div>`;
  const p4 = `<div class="page"><h2>${t.p4Title}</h2>
    <ul style="font-size:11pt;line-height:1.9;padding-left:5mm">${t.p4.map((x) => `<li>${x}</li>`).join("")}</ul>
    <div class="foot"><span>${t.footer}</span><span>4</span></div></div>`;
  return cover + p2 + p3 + p4;
}

function guide(t) {
  const map = `<svg viewBox="0 0 170 110" width="100%" style="border-radius:3mm;background:#e8f1f4;margin:6mm 0">
    <path d="M0 0 H70 Q60 30 78 55 T72 110 H0Z" fill="#cfe3c6"/>
    <path d="M70 0 Q60 30 78 55 T72 110" fill="none" stroke="#e7d39a" stroke-width="5"/>
    <path d="M20 95 C35 70 50 60 60 40 S68 15 62 8" fill="none" stroke="#c0503c" stroke-width="1.4" stroke-dasharray="3 2"/>
    <path d="M12 30 C25 40 38 48 52 70" fill="none" stroke="#2f6f9f" stroke-width="1.4" stroke-dasharray="3 2"/>
    <circle cx="62" cy="8" r="3" fill="#163f3a"/><text x="44" y="6" font-size="4" fill="#163f3a">⚑</text>
    <circle cx="20" cy="95" r="2.4" fill="#c0503c"/><circle cx="12" cy="30" r="2.4" fill="#2f6f9f"/>
    <text x="110" y="60" font-size="6" fill="#7aa3b4" font-style="italic">~ ~ ~</text></svg>`;
  return `<div class="page"><div class="kicker">${t.guideKicker}</div>
    <h2 style="font-size:28pt;margin-top:3mm">${t.guideTitle}</h2><p style="font-size:12pt">${t.guideLede}</p>${map}
    <table><tr>${t.walkHead.map((h, i) => `<th class="${i ? "n" : ""}">${h}</th>`).join("")}</tr>
    ${t.walks.map(([a, b, c]) => `<tr><td>${a}</td><td class="n">${b}</td><td class="n">${c}</td></tr>`).join("")}</table>
    <h3 style="font-size:12pt;margin:8mm 0 2mm">${t.tips}</h3><p>${t.tipsText}</p>
    <div class="foot"><span>${t.guideTitle}</span><span>1</span></div></div>
    <div class="page"><h2>${t.walks[0][0]}</h2><p>${t.tipsText}</p><div class="foot"><span>${t.guideTitle}</span><span>2</span></div></div>`;
}

function quote(t) {
  return `<div class="page">
    <div style="display:flex;justify-content:space-between;align-items:flex-start">
      <div><div style="font-family:Georgia,serif;font-size:17pt;color:#1d4b44;font-weight:700">${t.quoteFrom.split(" · ")[0]}</div>
      <div style="font-size:9pt;color:#6b7a76">${t.quoteFrom.split(" · ")[1]}</div></div>
      <div style="text-align:right;font-size:9.5pt"><b>${t.quoteNo}</b><br>${t.quoteDate}</div></div>
    <p style="margin-top:12mm">${t.quoteFor}</p>
    <h2 style="margin-top:6mm">${t.quoteTitle}</h2>
    <table style="margin-top:4mm"><tr>${t.qHead.map((h, i) => `<th class="${i ? "n" : ""}">${h}</th>`).join("")}</tr>
    ${t.qRows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? "n" : ""}">${c}</td>`).join("")}</tr>`).join("")}</table>
    <table style="width:45%;margin:5mm 0 0 auto">${t.qTotal.map(([a, b], i) => `<tr class="${i === 2 ? "total" : ""}"><td>${a}</td><td class="n">${b} €</td></tr>`).join("")}</table>
    <p style="margin-top:10mm;font-size:9.5pt;color:#4f5f5b">${t.qTerms}</p>
    <div style="margin-top:12mm;margin-left:auto;width:75mm;height:42mm;border:.3mm solid #c8d2cf;border-radius:2mm;padding:3mm 4mm;font-size:9pt;color:#6b7a76">
      <b style="color:#1f2a28">${t.qSign}</b><br>${t.qSignDate}</div>
    <div class="foot"><span>${t.quoteFrom}</span><span>1 / 1</span></div></div>`;
}

const simple = (title, lede, rows, footer) => `<div class="page"><h2>${title}</h2><p>${lede}</p>
  <table style="margin-top:5mm">${rows.map((r) => Array.isArray(r) ? `<tr><td>${r[0]}</td><td class="n">${r[1]} €</td></tr>` : `<tr><td>${r}</td></tr>`).join("")}</table>
  <div class="foot"><span>${footer}</span><span>1</span></div></div>`;

function slides(t) {
  const bg = ["#163f3a", "#f4efe4", "#c9973f"], fg = ["#fff", "#1d4b44", "#fff"];
  return t.slides.map(([h, s], i) => `<div class="page" style="width:297mm;height:167mm;padding:0;background:${bg[i]};color:${fg[i]}">
    <svg viewBox="0 0 297 167" width="297mm" height="167mm" style="position:absolute;inset:0">
      <circle cx="245" cy="40" r="${i === 1 ? 0 : 22}" fill="#f0cf86" opacity=".9"/>
      <path d="M0 130 Q70 108 150 124 T297 118 V167 H0Z" fill="${i === 1 ? "#cfe3c6" : "#2c6d5f"}" opacity="${i === 2 ? 0.35 : 1}"/></svg>
    <div style="position:absolute;left:24mm;top:46mm;right:24mm">
      <div class="kicker" style="color:${i === 1 ? "#c9973f" : "#f0cf86"}">${t.org}</div>
      <h1 style="color:${fg[i]};font-size:44pt;margin:4mm 0">${h}</h1>
      <div style="font-size:16pt;opacity:.92">${s}</div></div></div>`).join("");
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chrome", headless: true });
try {
  for (const lang of langs) {
    const t = T[lang];
    const dir = join(out, lang);
    mkdirSync(dir, { recursive: true });
    const docs = [
      [t.files.report, report(t)], [t.files.guide, guide(t)], [t.files.quote, quote(t)],
      [t.files.minutes, simple(t.minutesTitle, t.minutesDate, t.minutes, t.org)],
      [t.files.budget, simple(t.budgetTitle, t.budgetLede, t.budget, t.org)],
      [t.files.slides, slides(t), true],
    ];
    for (const [name, body, landscape] of docs) {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>${CSS}${landscape ? "@page{size:297mm 167mm}" : ""}</style></head><body>${body}</body></html>`);
      await page.pdf({ path: join(dir, name), printBackground: true, preferCSSPageSize: true });
      await page.close();
      console.log(join(dir, name));
    }
  }
} finally {
  await browser.close();
}
