'use strict';
// KVK Handelsregister — Basisprofiel API (paid API key required: https://developers.kvk.nl).
const config = require('../config');
const { call } = require('./http');
const enabled = () => !!config.kvk.apiKey;

async function basisprofiel(kvk) {
  const p = await call(`${config.kvk.apiUrl}/basisprofielen/${encodeURIComponent(kvk)}`, { headers: { apikey: config.kvk.apiKey } }, { code: 'kvk.unavailable' });
  const hv = p?._embedded?.hoofdvestiging;
  const addr = (hv?.adressen || []).find((a) => a.type === 'bezoekadres') || hv?.adressen?.[0] || {};
  return {
    kvk: p.kvkNummer,
    name: p.naam,
    statutoryName: p.statutaireNaam || p.naam,
    tradeNames: (p.handelsnamen || []).map((h) => h.naam),
    legalForm: p?._embedded?.eigenaar?.rechtsvorm || null,
    address: { street: [addr.straatnaam, addr.huisnummer].filter(Boolean).join(' '), postcode: addr.postcode, city: addr.plaats },
    registeredSince: p.formeleRegistratiedatum || null,
  };
}
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** Compares registry data with what the company entered. Returns per-check results. */
function compare(company, reg) {
  const nameOk = [reg.name, reg.statutoryName, ...reg.tradeNames].some((n) => norm(n) && (norm(n) === norm(company.legal_name) || norm(n) === norm(company.trade_name)));
  const formOk = norm(reg.legalForm).includes(norm(company.legal_form)) || norm(company.legal_form).includes(norm(reg.legalForm));
  const addrOk = norm(reg.address.postcode) === norm(company.postcode);
  return { kvk: true, legal_name: nameOk, legal_form: !!reg.legalForm && formOk, address: addrOk };
}
module.exports = { enabled, basisprofiel, compare };
