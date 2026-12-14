'use strict';
// EU VIES VAT number validation (public REST API of the European Commission).
const config = require('../config');
const { call } = require('./http');
const enabled = () => config.vies.enabled;
async function check(btwId) {
  const m = /^NL(\d{9}B\d{2})$/.exec(String(btwId || '').toUpperCase().replace(/\s/g, ''));
  if (!m) return { valid: false, format: false };
  const r = await call(`${config.vies.apiUrl}/ms/NL/vat/${m[1]}`, {}, { code: 'vies.unavailable' });
  return { valid: !!(r?.isValid ?? r?.valid), name: r?.name || null, format: true };
}
module.exports = { enabled, check };
