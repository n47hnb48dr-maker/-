'use strict';
// PDOK Locatieserver — free geocoder of the Dutch government (BAG addresses and postcodes).
const config = require('../config');
const { call } = require('./http');
const { cityPoint, CITIES } = require('../lib/geo');

function parse(doc) {
  const m = /POINT\(([-\d.]+) ([-\d.]+)\)/.exec(doc.centroide_ll || '');
  return { label: doc.weergavenaam, lat: m ? Number(m[2]) : null, lng: m ? Number(m[1]) : null, postcode: doc.postcode || null, city: doc.woonplaatsnaam || null, street: doc.straatnaam || null, number: doc.huisnummer || null, type: doc.type };
}
async function search(q) {
  const text = String(q || '').trim().slice(0, 120);
  if (!text) return [];
  if (config.pdok.enabled) {
    try {
      const r = await call(`${config.pdok.url}/free?rows=6&fq=type:(adres OR postcode OR woonplaats)&q=${encodeURIComponent(text)}`, {}, { code: 'geo.unavailable', timeout: 5000 });
      return (r?.response?.docs || []).map(parse).filter((d) => d.lat);
    } catch { /* fall back to the built-in city list */ }
  }
  const lower = text.toLowerCase();
  return Object.keys(CITIES).filter((c) => c.toLowerCase().includes(lower) || lower.includes(c.toLowerCase()))
    .slice(0, 6).map((c) => ({ ...cityPoint(c), label: c, postcode: null, type: 'woonplaats', approximate: true }));
}
/** Geocodes a full address; falls back to the city centre (marked approximate). */
async function geocode({ street, postcode, city }) {
  const hits = await search([street, postcode, city].filter(Boolean).join(' '));
  const hit = hits.find((h) => h.type === 'adres') || hits[0];
  if (hit && !hit.approximate) return hit;
  const c = cityPoint(city);
  return c ? { ...c, approximate: true } : hit || null;
}
module.exports = { search, geocode };
