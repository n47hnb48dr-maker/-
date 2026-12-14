'use strict';
// Drop-in replacement for server/db.js backed by PGlite (PostgreSQL compiled to WebAssembly).
// One connection: requests are serialised by the caller, so BEGIN/COMMIT on it is safe.
let pg = null;
let ended; const endedP = new Promise((r) => { ended = r; });
function init(instance) { pg = instance; }
function norm(e) { if (e && !e.code && e.cause?.code) e.code = e.cause.code; return e; }
async function rawQuery(text, params) {
  try {
    if ((!params || !params.length) && /;\s*\S/.test(String(text).replace(/'(?:[^']|'')*'/g, "''"))) {
      const rs = await pg.exec(text);
      const last = rs[rs.length - 1] || { rows: [] };
      return { rows: last.rows || [], rowCount: last.affectedRows ?? (last.rows || []).length };
    }
    const r = await pg.query(text, params || []);
    return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length, fields: r.fields };
  } catch (e) { throw norm(e); }
}
const client = { query: rawQuery, release() {} };
const pool = { query: rawQuery, connect: async () => client, end: async () => { ended(); }, on() {} };
const query = (text, params) => rawQuery(text, params);
const one = async (q, text, params) => (await q.query(text, params)).rows[0] || null;
const many = async (q, text, params) => (await q.query(text, params)).rows;
async function tx(fn) {
  await rawQuery('BEGIN');
  try { const out = await fn(client); await rawQuery('COMMIT'); return out; }
  catch (err) { await rawQuery('ROLLBACK').catch(() => {}); throw err; }
}
async function migrate(log = () => {}, files) {
  await rawQuery('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const [name, sql] of files) {
    await tx(async (c) => { await pg.exec(sql); await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [name]); });
    log(`migration applied: ${name}`);
  }
}
module.exports = { pool, query, one, many, tx, migrate, init, endedP, get pg() { return pg; } };
