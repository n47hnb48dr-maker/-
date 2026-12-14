'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Pool, types } = require('pg');
const config = require('./config');

types.setTypeParser(20, (v) => Number(v));        // bigint → number (cents fit safely)
types.setTypeParser(1700, (v) => Number(v));      // numeric → number
types.setTypeParser(1082, (v) => v);              // date → 'YYYY-MM-DD'

const pool = new Pool({ connectionString: config.databaseUrl, max: config.dbPoolMax });

const query = (text, params) => pool.query(text, params);
const one = async (q, text, params) => (await q.query(text, params)).rows[0] || null;
const many = async (q, text, params) => (await q.query(text, params)).rows;

/** Runs fn(client) inside a transaction; retries on serialization failures/deadlocks. */
async function tx(fn, { retries = 3, isolation } = {}) {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query(isolation ? `BEGIN ISOLATION LEVEL ${isolation}` : 'BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (['40001', '40P01'].includes(err.code) && attempt < retries) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}

async function migrate(log = console.log) {
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const dir = path.join(__dirname, 'migrations');
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    await tx(async (c) => {
      await c.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
    });
    log(`migration applied: ${file}`);
  }
}

module.exports = { pool, query, one, many, tx, migrate };
