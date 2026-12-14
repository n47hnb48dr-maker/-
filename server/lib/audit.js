'use strict';
const { sha256 } = require('./crypto');

// Canonical JSON (sorted keys) so the hash is stable after a jsonb round-trip.
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`
    : JSON.stringify(v ?? null));
const entryHash = (e) => sha256(canon(e));

/**
 * Appends a tamper-evident entry to the audit log (hash chain, append-only table).
 * Must be called with a client inside a transaction so the entry commits atomically with the change.
 */
async function audit(c, { user, company, staff = false, action, entity, id, data = {}, ip }) {
  await c.query('SELECT pg_advisory_xact_lock(424242)');
  const prev = (await c.query('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1')).rows[0]?.hash || null;
  const at = new Date().toISOString();
  const e = { at, user: user || null, company: company || null, staff, action, entity: entity || null, id: id == null ? null : String(id), data, prev };
  await c.query(
    `INSERT INTO audit_log(at, actor_user, actor_company, staff, action, entity_type, entity_id, ip_hash, data, prev_hash, hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [at, e.user, e.company, staff, action, e.entity, e.id, ip || null, data, prev, entryHash(e)],
  );
}

/** Verifies the whole hash chain; returns the id of the first broken entry or null. */
async function verifyChain(c) {
  const rows = (await c.query('SELECT * FROM audit_log ORDER BY id')).rows;
  let prev = null;
  for (const r of rows) {
    const e = { at: new Date(r.at).toISOString(), user: r.actor_user, company: r.actor_company, staff: r.staff, action: r.action, entity: r.entity_type, id: r.entity_id, data: r.data, prev };
    if (r.prev_hash !== prev || entryHash(e) !== r.hash) return r.id;
    prev = r.hash;
  }
  return null;
}
module.exports = { audit, verifyChain, canon };
