'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../helpers');
const totp = (s) => require('../../server/lib/crypto').totp(s); // loaded after setup() sets env

let app, db;
test.before(async () => { ({ app, db } = await H.setup()); });
test.after(H.teardown);

const anon = () => new H.Client(app);

test('registration: validation, bot protection and no account enumeration', async () => {
  const c = anon();
  assert.equal((await c.post('/api/auth/register', { email: 'a@example.nl', password: 'kort', name: 'A', acceptTerms: true })).status, 400);
  assert.equal((await c.post('/api/auth/register', { email: 'a@example.nl', password: 'Sterk-Wachtwoord-1', name: 'Anna', acceptTerms: true, website: 'http://spam' })).body.error, 'auth.bot_suspected');
  assert.equal((await c.post('/api/auth/register', { email: 'a@example.nl', password: 'Sterk-Wachtwoord-1', name: 'Anna', acceptTerms: true, startedAt: Date.now() })).body.error, 'auth.bot_suspected');
  assert.equal((await c.post('/api/auth/register', { email: 'a@mailinator.com', password: 'Sterk-Wachtwoord-1', name: 'Anna', acceptTerms: true })).body.error, 'auth.email_disposable');
  assert.equal((await c.post('/api/auth/register', { email: 'a@example.nl', password: 'password123', name: 'Anna', acceptTerms: true })).body.error, 'auth.password_weak');
  assert.equal((await c.post('/api/auth/register', { email: 'a@example.nl', password: 'Sterk-Wachtwoord-1', name: 'Anna', acceptTerms: false })).body.error, 'auth.terms_required');
  const ok = await c.post('/api/auth/register', { email: 'anna@example.nl', password: 'Sterk-Wachtwoord-1', name: 'Anna', acceptTerms: true });
  const again = await c.post('/api/auth/register', { email: 'ANNA@example.nl', password: 'Ander-Wachtwoord-2', name: 'Xander', acceptTerms: true });
  assert.deepEqual(ok.body, again.body, 'same answer for an existing address');
  assert.equal(Number((await db.query(`SELECT count(*) FROM users WHERE lower(email) = 'anna@example.nl'`)).rows[0].count), 1);
  const stored = (await db.query(`SELECT password_hash FROM users WHERE email = 'anna@example.nl'`)).rows[0].password_hash;
  assert.ok(stored.startsWith('scrypt$') && !stored.includes('Sterk'), 'password is hashed with scrypt');
});

test('e-mail confirmation is required before login; tokens are single-use', async () => {
  const c = anon();
  await c.post('/api/auth/register', { email: 'bob@example.nl', password: 'Sterk-Wachtwoord-1', name: 'Bob', acceptTerms: true });
  assert.equal((await c.post('/api/auth/login', { email: 'bob@example.nl', password: 'Sterk-Wachtwoord-1' })).body.error, 'auth.email_not_verified');
  const token = await H.lastToken(db, 'bob@example.nl', 'verify');
  assert.equal((await c.post('/api/auth/verify-email', { token })).status, 200);
  assert.equal((await c.post('/api/auth/verify-email', { token })).body.error, 'auth.token_invalid');
  assert.equal((await c.post('/api/auth/login', { email: 'bob@example.nl', password: 'Sterk-Wachtwoord-1' })).status, 200);
  const me = await c.refreshMe();
  assert.equal(me.user.email, 'bob@example.nl');
});

test('CSRF: mutating requests need the custom header and the session token', async () => {
  const u = await H.user(app, db);
  const noHeader = await app.inject({ method: 'PATCH', url: '/api/account', payload: { name: 'X' }, headers: { cookie: u.cookie, 'x-csrf-token': u.csrf } });
  assert.equal(noHeader.json().error, 'csrf.failed');
  const noToken = await app.inject({ method: 'PATCH', url: '/api/account', payload: { name: 'X' }, headers: { cookie: u.cookie, 'x-requested-with': 'davylen' } });
  assert.equal(noToken.json().error, 'csrf.failed');
  assert.equal((await u.patch('/api/account', { name: 'Nieuwe Naam' })).status, 200);
});

test('wrong passwords lock the account temporarily', async () => {
  const u = await H.user(app, db);
  const c = anon();
  for (let i = 0; i < 5; i++) assert.equal((await c.post('/api/auth/login', { email: u.email, password: 'fout-wachtwoord' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: u.email, password: u.password })).body.error, 'auth.locked');
});

test('password reset: token by e-mail, all sessions revoked, old password invalid', async () => {
  const u = await H.user(app, db);
  const c = anon();
  assert.equal((await c.post('/api/auth/password/forgot', { email: 'onbekend@example.nl' })).status, 200, 'no enumeration');
  await c.post('/api/auth/password/forgot', { email: u.email });
  const token = await H.lastToken(db, u.email, 'reset');
  assert.ok(token);
  assert.equal((await c.post('/api/auth/password/reset', { token, password: 'Heel-Nieuw-Wachtwoord-9' })).status, 200);
  assert.equal((await u.get('/api/auth/me')).body.user, null, 'old session revoked');
  assert.equal((await c.post('/api/auth/login', { email: u.email, password: u.password })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email: u.email, password: 'Heel-Nieuw-Wachtwoord-9' })).status, 200);
});

test('two-factor authentication with TOTP and recovery codes', async () => {
  const u = await H.user(app, db);
  const s = await u.post('/api/auth/2fa/setup');
  assert.match(s.body.otpauth, /^otpauth:\/\/totp\//);
  assert.equal((await u.post('/api/auth/2fa/enable', { code: '000000' })).body.error, 'auth.2fa_invalid');
  const en = await u.post('/api/auth/2fa/enable', { code: totp(s.body.secret) });
  assert.equal(en.body.recoveryCodes.length, 10);
  const c = anon();
  const l = await c.post('/api/auth/login', { email: u.email, password: u.password });
  assert.equal(l.body.mfaRequired, true);
  c.csrf = l.body.csrf;
  assert.equal((await c.get('/api/auth/me')).body.user, null, 'half-authenticated session has no access');
  assert.equal((await c.get('/api/notifications')).status, 401);
  assert.equal((await c.post('/api/auth/2fa/login', { code: '123456' })).status, 401);
  assert.equal((await c.post('/api/auth/2fa/login', { code: totp(s.body.secret) })).status, 200);
  assert.ok((await c.get('/api/auth/me')).body.user);
  const c2 = anon();
  const l2 = await c2.post('/api/auth/login', { email: u.email, password: u.password });
  c2.csrf = l2.body.csrf;
  assert.equal((await c2.post('/api/auth/2fa/login', { recoveryCode: en.body.recoveryCodes[0] })).status, 200);
  const c3 = anon();
  c3.csrf = (await c3.post('/api/auth/login', { email: u.email, password: u.password })).body.csrf;
  assert.equal((await c3.post('/api/auth/2fa/login', { recoveryCode: en.body.recoveryCodes[0] })).status, 401, 'recovery code is single-use');
});

test('active sessions: list, revoke one, revoke others', async () => {
  const u = await H.user(app, db);
  const phone = anon();
  phone.csrf = (await phone.post('/api/auth/login', { email: u.email, password: u.password }, { headers: { 'user-agent': 'iPhone Safari' } })).body.csrf;
  const list = await u.get('/api/auth/sessions');
  assert.equal(list.body.length, 2);
  const other = list.body.find((s) => !s.current);
  assert.equal(other.device, 'iPhone Safari');
  assert.equal((await u.del(`/api/auth/sessions/${other.id}`)).status, 200);
  assert.equal((await phone.get('/api/auth/me')).body.user, null);
  assert.equal((await u.post('/api/auth/sessions/revoke-others')).body.revoked, 0);
});

test('GDPR: export own data and delete account (refused while a deal is active)', async () => {
  const u = await H.user(app, db);
  await H.company(u, db, { mode: 'client' });
  const exp = await u.get('/api/account/export');
  assert.equal(exp.status, 200);
  assert.equal(exp.body.user.email, u.email);
  assert.ok(exp.body.memberships.length === 1);
  assert.match(exp.res.headers['content-disposition'], /attachment/);
  // Active deal blocks deletion.
  const k = await H.user(app, db);
  await H.company(k, db, { mode: 'contractor', connectPayments: true });
  const job = await H.publishedJob(u);
  await H.bookedDeal(u, k, job);
  assert.equal((await u.post('/api/account/delete', { password: u.password, confirm: true })).body.error, 'account.active_deals');
  // A user without active deals can delete; personal data is anonymised.
  const v = await H.user(app, db);
  await H.company(v, db, { mode: 'client' });
  assert.equal((await v.post('/api/account/delete', { password: 'fout', confirm: true })).status, 401);
  assert.equal((await v.post('/api/account/delete', { password: v.password, confirm: true })).status, 200);
  const row = (await db.query('SELECT email, name, status FROM users WHERE id = $1', [v.me.user.id])).rows[0];
  assert.equal(row.status, 'deleted');
  assert.match(row.email, /@invalid\.davylen$/);
  assert.equal((await anon().post('/api/auth/login', { email: v.email, password: v.password })).status, 401);
});
