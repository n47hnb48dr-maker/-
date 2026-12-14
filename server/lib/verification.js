'use strict';
// Company verification. A company becomes "verified" only when every required check has been
// confirmed by a moderator or an official source (KVK API, VIES, payment provider).
// A KVK number alone is never treated as proof of independence or of anything else.
const { notify } = require('./notify');

const KINDS = ['kvk', 'legal_name', 'legal_form', 'btw', 'address', 'representative', 'bank', 'avb', 'vca', 'certificate', 'permit'];
const DOC_KINDS = ['avb', 'vca', 'certificate', 'permit', 'representative', 'kvk', 'address'];
const PUBLIC_LABEL = {
  kvk: 'KVK', legal_name: 'legal_name', legal_form: 'legal_form', btw: 'BTW', address: 'address', representative: 'representative',
  bank: 'bank', avb: 'AVB', vca: 'VCA', certificate: 'certificate', permit: 'permit',
};

function required(company) {
  const r = ['kvk', 'legal_name', 'legal_form', 'address', 'representative'];
  if (company.btw_id) r.push('btw');
  return r;
}

function aggregate(company, checks) {
  const latest = new Map();
  for (const ch of checks) if (!ch.label) latest.set(ch.kind, ch); // certificates with labels are extras
  if (checks.some((c) => c.status === 'blocked')) return 'blocked';
  const req = required(company).map((k) => latest.get(k));
  if (req.some((c) => c?.status === 'rejected')) return 'rejected';
  if (req.some((c) => c?.status === 'update_required') || checks.some((c) => c.status === 'update_required' && ['avb', 'vca'].includes(c.kind))) return 'update_required';
  if (req.every((c) => c?.status === 'verified')) return 'verified';
  if (req.some((c) => c?.status === 'pending')) return 'pending';
  return 'unverified';
}

async function recompute(c, companyId) {
  const company = (await c.query('SELECT id, btw_id, verification_status FROM companies WHERE id = $1', [companyId])).rows[0];
  const checks = (await c.query('SELECT kind, status, label FROM verification_checks WHERE company_id = $1', [companyId])).rows;
  const status = aggregate(company, checks);
  if (status !== company.verification_status) {
    await c.query('UPDATE companies SET verification_status = $2 WHERE id = $1', [companyId, status]);
    await notify(c, { company: companyId, perm: 'company' }, 'verification_update', { status });
  }
  return status;
}

async function initChecks(c, company) {
  for (const kind of required(company)) {
    await c.query(`INSERT INTO verification_checks(company_id, kind, status) VALUES ($1,$2,'unverified')`, [company.id, kind]);
  }
  await c.query(`INSERT INTO verification_checks(company_id, kind, status, source) VALUES ($1,'bank','unverified','payment_provider')`, [company.id]);
}

module.exports = { KINDS, DOC_KINDS, PUBLIC_LABEL, required, aggregate, recompute, initChecks };
