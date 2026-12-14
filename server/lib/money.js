'use strict';
const { getSetting } = require('./settings');
const { fail } = require('./errors');

const pct = (cents, p) => Math.round((cents * Number(p)) / 100);

/** Effective commission % for a contractor company on a NEW deal (fixed into the offer and contract). */
async function feePctFor(c, companyId) {
  const r = (await c.query(
    `SELECT c.custom_fee_pct, p.fee_pct AS plan_fee, c.fee_promo_code, c.fee_promo_until, pc.value AS promo_value, pc.active AS promo_active, pc.valid_until AS promo_valid
       FROM companies c LEFT JOIN plans p ON p.id = c.plan_id LEFT JOIN promo_codes pc ON pc.code = c.fee_promo_code
      WHERE c.id = $1`, [companyId])).rows[0];
  let fee = r?.custom_fee_pct ?? r?.plan_fee ?? Number(await getSetting(c, 'default_fee_pct', 10));
  const today = new Date().toISOString().slice(0, 10);
  if (r?.promo_value && r.promo_active && (!r.fee_promo_until || r.fee_promo_until >= today) && (!r.promo_valid || r.promo_valid >= today)) {
    fee = Math.round(fee * (100 - Number(r.promo_value))) / 100;
  }
  return Number(fee);
}

async function taxRule(c, code) {
  const r = (await c.query('SELECT * FROM tax_rules WHERE code = $1 AND active', [code])).rows[0];
  if (!r) fail('tax.unknown_code', 400, { code });
  return r;
}

/** Quote arithmetic. Commission is charged on the net (excl. VAT) amount and paid by the contractor. */
function computeQuote(parts, rule, feePct) {
  const net = ['labour', 'materials', 'transport', 'equipment', 'extras'].reduce((a, k) => a + (Number(parts[k]) || 0), 0);
  if (!Number.isInteger(net) || net <= 0) fail('offer.amount_invalid');
  const vat = rule.reverse_charge ? 0 : pct(net, rule.rate_pct);
  return { net, vat, total: net + vat, fee: pct(net, feePct), feePct, rate: Number(rule.rate_pct), reverse: rule.reverse_charge };
}

/** VAT on the platform fee (Davylen → contractor). */
async function feeWithVat(c, feeCents) {
  const rule = await taxRule(c, await getSetting(c, 'platform_fee_tax_code', 'NL21'));
  const vat = rule.reverse_charge ? 0 : pct(feeCents, rule.rate_pct);
  return { net: feeCents, vat, gross: feeCents + vat, rule };
}

/** Splits a total into scheduled payments; the last item absorbs rounding. */
function splitSchedule(total, schedule) {
  const items = schedule?.length ? schedule : [{ kind: 'final', pct: 100 }];
  const sum = items.reduce((a, s) => a + Number(s.pct), 0);
  if (Math.abs(sum - 100) > 0.001) fail('offer.schedule_must_total_100');
  let left = total;
  return items.map((s, i) => {
    const amount = i === items.length - 1 ? left : pct(total, s.pct);
    left -= amount;
    return { ...s, amount };
  });
}

const euro = (cents) => `€ ${(cents / 100).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

module.exports = { pct, feePctFor, taxRule, computeQuote, feeWithVat, splitSchedule, euro };
