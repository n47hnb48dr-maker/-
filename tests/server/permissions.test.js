'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../helpers');

let app, db;
test.before(async () => { ({ app, db } = await H.setup()); });
test.after(H.teardown);
const totp = (s) => require('../../server/lib/crypto').totp(s);

test('the demo owner code 2468 is gone from the commercial code base', () => {
  const roots = ['server', 'web', 'shared'].map((d) => path.join(__dirname, '..', '..', d));
  const hits = [];
  const walk = (p) => {
    if (!fs.existsSync(p)) return;
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const f = path.join(p, e.name);
      if (e.isDirectory()) { if (!['fonts', 'node_modules'].includes(e.name)) walk(f); } else if (/\.(js|html|json|sql)$/.test(e.name) && fs.readFileSync(f, 'utf8').includes('2468')) hits.push(f);
    }
  };
  roots.forEach(walk);
  assert.deepEqual(hits, []);
});

test('company staff: owner, manager and member get only the rights granted to them', async () => {
  const owner = await H.user(app, db);
  const co = await H.company(owner, db, { mode: 'both' });
  // The free plan allows 2 members; this company is on the Business plan.
  await db.query(`UPDATE companies SET plan_id = (SELECT id FROM plans WHERE code = 'business') WHERE id = $1`, [co.id]);
  const mgr = await H.user(app, db);
  const mem = await H.user(app, db);
  for (const [u, role] of [[mgr, 'manager'], [mem, 'member']]) {
    await owner.post(`/api/companies/${co.id}/invites`, { email: u.email, role });
    const token = await H.lastToken(db, u.email, 'invite');
    assert.equal((await u.post('/api/invites/accept', { token })).status, 200);
    await u.refreshMe();
    u.company = co.id;
  }
  // A member may chat but not publish jobs, manage crews, sign or see finance.
  assert.equal((await mem.post('/api/jobs', H.jobBody())).status, 403);
  assert.equal((await mem.post('/api/crews', { name: 'B', size: 2 })).status, 403);
  assert.equal((await mem.get('/api/invoices')).status, 403);
  // A manager may create jobs and crews, but cannot sign contracts or manage members by default.
  assert.equal((await mgr.post('/api/jobs', H.jobBody())).status, 200);
  assert.equal((await mgr.post('/api/crews', { name: 'Ploeg 2', size: 3 })).status, 200);
  assert.equal((await mgr.post(`/api/companies/${co.id}/invites`, { email: 'x@example.nl', role: 'member' })).status, 403);
  // The owner can extend a member's rights; a manager cannot remove the owner.
  assert.equal((await owner.patch(`/api/companies/${co.id}/members/${mem.me.user.id}`, { permissions: ['chat', 'jobs'] })).status, 200);
  assert.equal((await mem.post('/api/jobs', H.jobBody())).status, 200);
  assert.equal((await mgr.del(`/api/companies/${co.id}/members/${owner.me.user.id}`)).status, 403);
  // An invite for one address cannot be used by another account.
  await owner.post(`/api/companies/${co.id}/invites`, { email: 'iemand@example.nl', role: 'member' });
  const stray = await H.user(app, db);
  assert.equal((await stray.post('/api/invites/accept', { token: await H.lastToken(db, 'iemand@example.nl', 'invite') })).body.error, 'invite.wrong_account');
});

test('no access to another company\'s data by switching the company header or ids', async () => {
  const a = await H.user(app, db); await H.company(a, db, { mode: 'client' });
  const b = await H.user(app, db); const cb = await H.company(b, db, { mode: 'contractor' });
  assert.equal((await a.get('/api/crews', { company: cb.id })).body.error, 'company.required');
  const crewB = await H.crewOf(b);
  assert.equal((await a.patch(`/api/crews/${crewB}`, { size: 1 })).status, 404);
  assert.equal((await a.get(`/api/companies/${cb.id}/members`)).status, 403);
  const job = await H.publishedJob(a);
  assert.ok([403, 404].includes((await b.patch(`/api/jobs/${job.id}`, { title: 'Overgenomen' })).status));
  assert.ok([403, 404].includes((await b.post(`/api/jobs/${job.id}/cancel`, {})).status));
  assert.equal((await a.get(`/api/jobs/${job.id}`)).body.title, H.jobBody().title);
  // Anonymous users cannot use private endpoints.
  const anon = new H.Client(app);
  for (const url of ['/api/crews', '/api/notifications', '/api/conversations', '/api/invoices', '/api/admin/overview']) {
    assert.equal((await anon.get(url)).status, 401, url);
  }
});

test('platform staff: role permissions on the server and mandatory 2FA', async () => {
  const plain = await H.user(app, db);
  assert.equal((await plain.get('/api/admin/overview')).status, 403);
  const mod = await H.user(app, db);
  await db.query(`UPDATE users SET platform_role = 'moderator' WHERE id = $1`, [mod.me.user.id]);
  assert.equal((await mod.get('/api/admin/verifications')).body.error, 'auth.staff_2fa_required');
  await H.makeStaff(mod, db, 'moderator');
  // Session that did not pass 2FA (created before enabling) is still refused.
  const fresh = new H.Client(app);
  fresh.csrf = (await fresh.post('/api/auth/login', { email: mod.email, password: mod.password })).body.csrf;
  assert.equal((await fresh.get('/api/admin/verifications')).status, 401);
  await fresh.post('/api/auth/2fa/login', { code: totp(mod.totpSecret) });
  assert.equal((await fresh.get('/api/admin/verifications')).status, 200);
  // A moderator cannot see money, change settings or manage staff.
  assert.equal((await fresh.get('/api/admin/payments')).status, 403);
  assert.equal((await fresh.put('/api/admin/settings/default_fee_pct', { value: 1 })).status, 403);
  assert.equal((await fresh.post('/api/admin/staff', { email: plain.email, role: 'admin' })).status, 403);
  const admin = await H.makeStaff(await H.user(app, db), db, 'admin');
  assert.equal((await admin.get('/api/admin/payments')).status, 200);
  // There is no admin endpoint that moves money.
  const routes = app.printRoutes({ commonPrefix: false });
  assert.ok(!/admin\/(payouts|transfers|payments\/[^ ]*\/(pay|refund|transfer))/.test(routes));
  // Staff actions are in the audit log.
  await admin.put('/api/admin/settings/offer_min_valid_days', { value: 4 });
  const log = await admin.get('/api/admin/audit?entity=setting');
  assert.ok(log.body.some((e) => e.action === 'settings.changed'));
});

test('blocked companies and users lose access', async () => {
  const admin = await H.makeStaff(await H.user(app, db), db, 'admin');
  const u = await H.user(app, db); const co = await H.company(u, db);
  assert.equal((await admin.post(`/api/admin/companies/${co.id}/block`, { blocked: true, reason: 'Fraude' })).status, 200);
  await u.refreshMe();
  assert.equal((await u.get('/api/crews')).body.error, 'company.blocked');
  assert.equal((await admin.post(`/api/admin/users/${u.me.user.id}/status`, { status: 'blocked', reason: 'Spam' })).status, 200);
  assert.equal((await u.get('/api/auth/me')).body.user, null, 'sessions revoked');
  assert.equal((await new H.Client(app).post('/api/auth/login', { email: u.email, password: u.password })).body.error, 'auth.blocked');
});
