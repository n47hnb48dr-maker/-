'use strict';
// Invoices. Two invoices per confirmed payment:
//  1. work invoice — issued in the name of the contractor to the client (requires a
//     self-billing agreement "factureren namens de leverancier"; see LEGAL_REVIEW.md);
//  2. platform invoice — Davylen → contractor for the commission.
// Tax treatment comes from the configurable tax_rules table, never from a hard-coded 9%.
const { getSetting } = require('./settings');
const { taxRule } = require('./money');

async function nextNumber(c, series) {
  const year = new Date().getFullYear();
  const r = (await c.query(`INSERT INTO invoice_counters(series, year, last) VALUES ($1,$2,1)
    ON CONFLICT (series) DO UPDATE SET last = CASE WHEN invoice_counters.year = $2 THEN invoice_counters.last + 1 ELSE 1 END, year = $2 RETURNING last`, [series, year])).rows[0];
  return `${series}-${year}-${String(r.last).padStart(6, '0')}`;
}

async function snapshot(c, companyId) {
  if (!companyId) {
    const e = await getSetting(c, 'legal_entity', {});
    return { name: e.name, kvk: e.kvk, btw: e.btw, address: e.address };
  }
  const co = (await c.query('SELECT trade_name, legal_name, legal_form, kvk, btw_id, street, postcode, city FROM companies WHERE id = $1', [companyId])).rows[0];
  return { name: co.legal_name || co.trade_name, tradeName: co.trade_name, legalForm: co.legal_form, kvk: co.kvk, btw: co.btw_id, address: `${co.street}, ${co.postcode} ${co.city}` };
}

/** Splits a gross amount into net + VAT for a tax rule. */
function fromGross(gross, rule) {
  if (rule.reverse_charge || Number(rule.rate_pct) === 0) return { net: gross, vat: 0 };
  const net = Math.round(gross / (1 + Number(rule.rate_pct) / 100));
  return { net, vat: gross - net };
}

async function insert(c, inv) {
  const number = await nextNumber(c, inv.series);
  return (await c.query(`INSERT INTO invoices(number, kind, issuer_company_id, recipient_company_id, job_id, payment_id, refund_id, lines, net_cents, vat_cents, gross_cents, tax_code, reverse_charge, issuer_snapshot, recipient_snapshot)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
  [number, inv.kind, inv.issuer || null, inv.recipient || null, inv.jobId || null, inv.paymentId || null, inv.refundId || null, JSON.stringify(inv.lines),
    inv.net, inv.vat, inv.net + inv.vat, inv.taxCode, inv.reverse, await snapshot(c, inv.issuer), await snapshot(c, inv.recipient)])).rows[0];
}

async function issueForPayment(c, payment) {
  const exists = (await c.query(`SELECT 1 FROM invoices WHERE payment_id = $1 AND kind IN ('work','platform_fee')`, [payment.id])).rows.length;
  if (exists) return;
  const k = (await c.query(`SELECT k.client_company_id, k.contractor_company_id, v.content FROM contracts k JOIN contract_versions v ON v.contract_id = k.id AND v.version = k.current_version WHERE k.id = $1`, [payment.contract_id])).rows[0];
  const job = (await c.query('SELECT number, title FROM jobs WHERE id = $1', [payment.job_id])).rows[0];
  let taxCode = k.content.price.taxCode;
  if (payment.change_order_id) taxCode = (await c.query('SELECT tax_code FROM change_orders WHERE id = $1', [payment.change_order_id])).rows[0].tax_code;
  const rule = await taxRule(c, taxCode);
  const work = fromGross(payment.amount_cents, rule);
  await insert(c, {
    series: `W${k.content.contractor.kvk}`, kind: 'work', issuer: k.contractor_company_id, recipient: k.client_company_id, jobId: payment.job_id, paymentId: payment.id,
    lines: [{ description: `${job.number} · ${job.title} · ${payment.label || payment.kind}`, net: work.net, vat: work.vat, rate: Number(rule.rate_pct) }],
    net: work.net, vat: work.vat, taxCode, reverse: rule.reverse_charge,
  });
  if (payment.fee_cents > 0) {
    const feeRule = await taxRule(c, await getSetting(c, 'platform_fee_tax_code', 'NL21'));
    const fee = fromGross(payment.fee_cents, feeRule);
    await insert(c, {
      series: 'DV', kind: 'platform_fee', issuer: null, recipient: k.contractor_company_id, jobId: payment.job_id, paymentId: payment.id,
      lines: [{ description: `Platformcommissie ${k.content.platformFee.pct}% · ${job.number}`, net: fee.net, vat: fee.vat, rate: Number(feeRule.rate_pct) }],
      net: fee.net, vat: fee.vat, taxCode: feeRule.code, reverse: feeRule.reverse_charge,
    });
  }
}

async function creditNoteForRefund(c, refund, payment) {
  const exists = (await c.query(`SELECT 1 FROM invoices WHERE refund_id = $1`, [refund.id])).rows.length;
  if (exists) return;
  const work = (await c.query(`SELECT * FROM invoices WHERE payment_id = $1 AND kind = 'work'`, [payment.id])).rows[0];
  if (!work) return;
  const rule = await taxRule(c, work.tax_code);
  const part = fromGross(refund.amount_cents, rule);
  await insert(c, {
    series: `W${work.issuer_snapshot.kvk}C`, kind: 'credit_note', issuer: work.issuer_company_id, recipient: work.recipient_company_id, jobId: work.job_id, paymentId: payment.id, refundId: refund.id,
    lines: [{ description: `Creditnota bij ${work.number}: ${refund.reason}`, net: -part.net, vat: -part.vat, rate: Number(rule.rate_pct) }],
    net: -part.net, vat: -part.vat, taxCode: work.tax_code, reverse: work.reverse_charge,
  });
}

async function issueSubscription(c, sub, plan) {
  const rule = await taxRule(c, await getSetting(c, 'platform_fee_tax_code', 'NL21'));
  const part = fromGross(sub.amount_cents, rule);
  return insert(c, { series: 'DVS', kind: 'subscription', issuer: null, recipient: sub.company_id, lines: [{ description: `Abonnement ${plan.name} (1 maand)`, net: part.net, vat: part.vat, rate: Number(rule.rate_pct) }],
    net: part.net, vat: part.vat, taxCode: rule.code, reverse: rule.reverse_charge });
}

module.exports = { nextNumber, issueForPayment, creditNoteForRefund, issueSubscription, fromGross };
