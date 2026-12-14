'use strict';
// Every Russian UI phrase used by the web client must have all 8 translations,
// and every error code the server can return must map to a translated phrase.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..', '..');
const webJs = path.join(root, 'web', 'js');
const CYR = /[А-Яа-яЁёІіЇїЄє]/;

function walk(dir, ext, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, ext, out); else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}
const load = (f) => import(pathToFileURL(path.join(webJs, f)).href);

function phrases() {
  const set = new Set();
  for (const f of walk(webJs, '.js')) {
    if (path.basename(f).startsWith('i18n')) continue;
    const src = fs.readFileSync(f, 'utf8');
    const re = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;
    let m;
    while ((m = re.exec(src))) {
      const s = (m[1] ?? m[2]).replace(/\\'/g, "'").replace(/\\"/g, '"');
      if (CYR.test(s) && !s.includes('${')) set.add(s);
    }
    // T('…') nested inside an attribute "…${T('…')}…" is hidden from the pass above.
    for (const t of src.matchAll(/\b(?:T|TP)\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/g)) {
      const s = (t[1] ?? t[2]).replace(/\\'/g, "'");
      if (CYR.test(s)) set.add(s);
    }
  }
  return [...set];
}

test('every UI phrase is translated into all 8 languages', async () => {
  const { lookup } = await load('i18n.js');
  const missing = [];
  for (const s of phrases()) {
    for (const lang of ['nl', 'en', 'uk', 'pl', 'ro', 'de', 'fr', 'es']) {
      const v = lookup(s, lang);
      if (!v || (lang !== 'uk' && CYR.test(v))) missing.push(`${lang}: ${s}`);
    }
  }
  assert.deepStrictEqual(missing, []);
});

test('placeholders survive translation', async () => {
  const { APP } = await load('i18n-app.js');
  const bad = [];
  for (const [ru, row] of Object.entries(APP)) {
    const want = (ru.match(/\{\w+\}/g) || []).sort().join();
    row.forEach((v, i) => { if ((v.match(/\{\w+\}/g) || []).sort().join() !== want) bad.push(`${i}: ${ru}`); });
  }
  assert.deepStrictEqual(bad, []);
});

test('every server error code has a translated message', async () => {
  const { ERRORS, APP } = await load('i18n-app.js');
  const codes = new Set();
  for (const f of walk(path.join(root, 'server'), '.js')) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?:fail|AppError)\(\s*'([a-z0-9_.]+)'/g)) codes.add(m[1]);
    for (const m of src.matchAll(/error: '([a-z0-9_.]+)'/g)) codes.add(m[1]);
  }
  assert.ok(codes.size > 50, 'found server error codes');
  const missing = [...codes].filter((c) => !ERRORS[c]);
  assert.deepStrictEqual(missing, []);
  for (const [code, ru] of Object.entries(ERRORS)) assert.ok(APP[ru], `ERRORS.${code} phrase is in APP`);
  for (const k of ['unknown', 'network', 'validation']) assert.ok(ERRORS[k]);
});

test('language detection defaults to Dutch', async () => {
  const { detectLang } = await load('i18n.js');
  assert.strictEqual(detectLang(undefined, []), 'nl');
  assert.strictEqual(detectLang(undefined, ['de-AT', 'en']), 'de');
  assert.strictEqual(detectLang('pl', ['de']), 'pl');
  assert.strictEqual(detectLang('xx', ['zz']), 'nl');
});

test('notification texts exist for all 9 languages', () => {
  const texts = require(path.join(root, 'shared', 'texts.js'));
  for (const l of ['nl', 'en', 'es', 'de', 'fr', 'ro', 'ru', 'uk', 'pl']) {
    const s = texts.notification('offer_received', l, { job: 'Kantoor', company: 'Schilder B' });
    assert.ok(s.includes('Kantoor'), l);
  }
});
