'use strict';
// Creates (or promotes) a platform staff account. The prototype's demo owner code is gone:
// staff access is a server-side role on a normal account with a strong password and mandatory 2FA.
// Usage: npm run create-admin -- --email owner@example.nl --name "Naam" [--role admin|moderator]
// The password is read from the ADMIN_PASSWORD environment variable or asked on the terminal.
const readline = require('node:readline');
const db = require('../db');
const { hashPassword } = require('../lib/crypto');
const { audit } = require('../lib/audit');
const { DEFAULT_STAFF } = require('../lib/permissions');

function arg(name, def) { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; }
async function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((r) => rl.question(q, (a) => { rl.close(); r(a); }));
}

async function main() {
  const email = String(arg('email', '')).trim().toLowerCase();
  const name = arg('name', 'Platform admin');
  const role = arg('role', 'admin');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('--email is required');
  if (!DEFAULT_STAFF[role]) throw new Error('--role must be admin or moderator');
  await db.migrate(() => {});
  const existing = await db.one(db.pool, 'SELECT id FROM users WHERE lower(email) = $1 AND status <> \'deleted\'', [email]);
  await db.tx(async (c) => {
    let id = existing?.id;
    if (id) {
      await c.query('UPDATE users SET platform_role = $2, staff_permissions = $3 WHERE id = $1', [id, role, DEFAULT_STAFF[role]]);
    } else {
      const pw = process.env.ADMIN_PASSWORD || await ask('Password (min. 12 characters): ');
      if (pw.length < 12) throw new Error('password too short (min. 12)');
      id = (await c.query(`INSERT INTO users(email, password_hash, name, platform_role, staff_permissions, email_verified_at, locale)
        VALUES ($1,$2,$3,$4,$5, now(), 'nl') RETURNING id`, [email, hashPassword(pw), name, role, DEFAULT_STAFF[role]])).rows[0].id;
    }
    await audit(c, { user: id, staff: true, action: 'staff.created_cli', entity: 'user', id, data: { role } });
  });
  console.log(`${existing ? 'Promoted' : 'Created'} ${role}: ${email}. Log in and enable 2FA (required for staff) before using /admin/.`);
}
main().then(() => db.pool.end()).catch(async (e) => { console.error(e.message); await db.pool.end(); process.exit(1); });
