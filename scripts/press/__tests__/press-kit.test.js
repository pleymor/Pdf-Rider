// Press kit (docs/press/): its files point at the repository's own media (Store listing,
// icons, README screenshots), so these checks fail when one of them is renamed or removed,
// when a Store screenshot is added without being listed, or when the public text drifts from
// the rules it follows: no personal contact, no prices, the limits always stated.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PRESS = path.join(ROOT, 'docs', 'press');
const KITS = ['README.md', 'README.fr.md'];
const read = (file) => fs.readFileSync(path.join(PRESS, file), 'utf8');

/** Relative targets of Markdown links and images and of HTML src/href attributes. */
function localTargets(md) {
  const targets = [];
  for (const m of md.matchAll(/\]\(([^)\s]+)\)/g)) targets.push(m[1]);
  for (const m of md.matchAll(/\b(?:src|href)="([^"]+)"/g)) targets.push(m[1]);
  return targets.filter((t) => !/^(https?:|mailto:|#)/.test(t)).map((t) => t.split('#')[0]);
}

test('every local link and image of the press kit exists', () => {
  for (const kit of KITS) {
    const targets = localTargets(read(kit));
    assert.ok(targets.length > 40, `${kit}: expected the media links, found ${targets.length}`);
    for (const t of targets) {
      assert.ok(fs.existsSync(path.join(PRESS, t)), `${kit}: ${t} does not exist`);
    }
  }
});

test('the press kit shows every Store screenshot, in English and in French', () => {
  const store = JSON.parse(fs.readFileSync(path.join(ROOT, 'store', 'listing', 'store.json'), 'utf8'));
  for (const kit of KITS) {
    const md = read(kit);
    for (const shot of store.media.screenshots) {
      for (const lang of ['en-us', 'fr-fr']) {
        const file = `../../store/listing/${lang}/media/${shot}`;
        assert.ok(md.includes(file), `${kit}: ${file} is not listed`);
      }
    }
    assert.ok(/-light\.png/.test(md) && /-dark\.png/.test(md), `${kit}: light and dark screenshots`);
    assert.ok(md.includes(`media/${store.media.trailer.video}`), `${kit}: the trailer is not linked`);
  }
});

test('the only public contact is the GitHub issues, never an email address', () => {
  for (const kit of KITS) {
    const md = read(kit);
    assert.ok(md.includes('https://github.com/pleymor/Pdf-Rider/issues'), `${kit}: no link to the issues`);
    assert.ok(!/mailto:|[\w.+-]+@[\w-]+\.[\w.]+/.test(md), `${kit}: contains an email address`);
  }
});

test('the press kit quotes no price or subscription amount', () => {
  const amount = /[$€£]\s?\d|\d\s?(?:[$€£]|EUR\b|USD\b)|\/\s?(?:mo|month|mois)\b|per month|par mois/i;
  for (const kit of KITS) {
    const line = read(kit).split('\n').find((l) => amount.test(l));
    assert.equal(line, undefined, `${kit}: quotes an amount: ${line}`);
  }
});

test('the press kit states the limits in both languages', () => {
  const limits = {
    'README.md': [/Windows only/, /edits the text already in a PDF one line at a time only/, /invalidates its signature/, /eIDAS/, /Western European scripts is not saved yet/],
    'README.fr.md': [/uniquement sous Windows/, /ne modifie le texte déjà présent dans un PDF que ligne par ligne/, /invalide sa signature/, /eIDAS/, /alphabets d'Europe occidentale n'est pas encore enregistré/],
  };
  for (const kit of KITS) {
    const md = read(kit);
    for (const re of limits[kit]) assert.match(md, re, `${kit}: missing limit ${re}`);
  }
});

test('the README links the press kit', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('](docs/press/README.md)'), 'README does not link docs/press/README.md');
  assert.ok(readme.includes('](docs/press/README.fr.md)'), 'README does not link docs/press/README.fr.md');
});
