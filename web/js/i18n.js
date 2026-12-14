// Davylen i18n. Same scheme as the prototype: the key is the Russian source phrase,
// translations are looked up per language. Dutch is the default (commercial) language.
//  - i18n-base.js: phrases inherited from the prototype
//  - i18n-app.js:  phrases of the commercial platform, as [nl, en, uk, pl, ro, de, fr, es]
// Legal documents are NOT translated here: they live in /legal/ and need professional review.
import { BASE, PLURALS as BASE_PLURALS } from './i18n-base.js';
import { APP, APP_ORDER, PLURALS as APP_PLURALS, ERRORS } from './i18n-app.js';

export const LANGS = [['nl', 'Nederlands'], ['en', 'English'], ['es', 'Español'], ['de', 'Deutsch'], ['fr', 'Français'], ['ro', 'Română'], ['ru', 'Русский'], ['uk', 'Українська'], ['pl', 'Polski']];
export const LOCALES = { nl: 'nl-NL', en: 'en-GB', es: 'es-ES', de: 'de-DE', fr: 'fr-FR', ro: 'ro-RO', ru: 'ru-RU', uk: 'uk-UA', pl: 'pl-PL' };

export function detectLang(saved, wanted = []) {
  if (LOCALES[saved]) return saved;
  for (const w of wanted) { const code = String(w || '').slice(0, 2).toLowerCase(); if (LOCALES[code]) return code; }
  return 'nl';
}

let saved; try { saved = localStorage.davylenLang; } catch { /* private mode */ }
let wanted = []; try { wanted = navigator.languages || [navigator.language]; } catch { /* no navigator */ }
export let LANG = detectLang(saved, wanted);
export let LOC = LOCALES[LANG];

/** For tests and server-side rendering. */
export function useLang(code) { if (LOCALES[code]) { LANG = code; LOC = LOCALES[code]; } }

export function lookup(s, lang = LANG) {
  if (lang === 'ru') return s;
  const row = APP[s];
  if (row) { const v = row[APP_ORDER.indexOf(lang)]; if (v) return v; }
  return BASE[lang]?.[s] ?? null;
}

export function T(s, vars) {
  let out = lookup(s) ?? s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));
  return out;
}

/** Plural forms: TP('years', 3) */
export function TP(key, n) {
  const table = APP_PLURALS[key] || (key === 'years' ? BASE_PLURALS : null);
  if (!table) return String(n);
  const forms = table[LANG] || table.en;
  const cat = new Intl.PluralRules(LOC).select(n);
  return (forms[cat] || forms.other).replace('{n}', n);
}

/** Translated text for an API error code. */
export function TE(code, params = {}) {
  const phrase = ERRORS[code] || ERRORS[String(code).split('.')[0] + '.*'] || ERRORS.unknown;
  return T(phrase, params);
}

export function setLang(code) {
  if (!LOCALES[code]) return;
  try { localStorage.setItem('davylenLang', code); } catch { /* ignore */ }
  try { location.reload(); } catch { /* tests */ }
}

try { document.documentElement.lang = LANG; } catch { /* no DOM */ }
