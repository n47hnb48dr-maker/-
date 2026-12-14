'use strict';
// DeepL machine translation for chat messages (API key required).
const config = require('../config');
const { call } = require('./http');
const enabled = () => !!config.deepl.apiKey;
const TARGET = { nl: 'NL', en: 'EN-GB', es: 'ES', de: 'DE', fr: 'FR', ro: 'RO', ru: 'RU', uk: 'UK', pl: 'PL' };
async function translate(text, lang) {
  const r = await call(`${config.deepl.apiUrl}/translate`, {
    method: 'POST', headers: { Authorization: `DeepL-Auth-Key ${config.deepl.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: [text], target_lang: TARGET[lang] }),
  }, { code: 'translation.unavailable' });
  return { text: r.translations[0].text, source: String(r.translations[0].detected_source_language || '').toLowerCase() };
}
module.exports = { enabled, translate };
