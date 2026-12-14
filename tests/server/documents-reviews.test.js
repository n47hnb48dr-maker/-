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

test('uploads: type checked by content, not by name; files are encrypted at rest', async () => {
  const u = await H.user(app, db); await H.company(u, db, { mode: 'contractor' });
  const fake = await u.upload('/api/verification/documents', { filename: 'polis.pdf', content: Buffer.from('<script>alert(1)</script> not really a pdf'), fields: { kinds: 'avb', validUntil: H.day(300) } });
  assert.equal(fake.body.error, 'upload.type_not_allowed');
  const exe = await u.upload('/api/verification/documents', { filename: 'polis.pdf', content: Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]), fields: { kinds: 'avb', validUntil: H.day(300) } });
  assert.equal(exe.status, 415);
  assert.equal((await u.upload('/api/verification/documents', { filename: 'polis.pdf', content: H.PDF, fields: { kinds: 'avb' } })).body.error, 'verification.valid_until_required');
  assert.equal((await u.upload('/api/verification/documents', { filename: 'polis.pdf', content: H.PDF, fields: { kinds: 'avb', validUntil: H.day(-1) } })).body.error, 'verification.document_expired');
  const ok = await u.upload('/api/verification/documents', { filename: '../../etc/passwd.pdf', content: H.PDF, fields: { kinds: 'avb', validUntil: H.day(300) } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const row = (await db.query('SELECT * FROM documents WHERE id = $1', [ok.body.documentId])).rows[0];
  assert.ok(!row.filename.includes('/'));
  const onDisk = fs.readFileSync(path.join(require('../../server/config').storageDir, row.storage_key));
  assert.ok(!onDisk.includes(Buffer.from('%PDF')), 'stored encrypted');
  assert.equal((await db.query(`SELECT status FROM verification_checks WHERE company_id = $1 AND kind = 'avb'`, [u.company])).rows[0].status, 'pending');
});

test('confidential verification documents: owner and 2FA staff only; staff access is logged', async () => {
  const owner = await H.user(app, db); await H.company(owner, db, { mode: 'contractor' });
  const up = await owner.upload('/api/verification/documents', { filename: 'vca.pdf', content: H.PDF, fields: { kinds: 'vca', validUntil: H.day(200) } });
  const url = `/api/documents/${up.body.documentId}`;
  assert.equal((await owner.get(url, { raw: true })).statusCode, 200);
  const other = await H.user(app, db); await H.company(other, db);
  assert.equal((await other.get(url, { raw: true })).statusCode, 404);
  assert.equal((await new H.Client(app).get(url, { raw: true })).statusCode, 404);
  const mod = await H.user(app, db);
  await db.query(`UPDATE users SET platform_role = 'moderator' WHERE id = $1`, [mod.me.user.id]);
  assert.equal((await mod.get(url, { raw: true })).statusCode, 404, 'staff without 2FA');
  await H.makeStaff(mod, db, 'moderator');
  const fresh = new H.Client(app);
  fresh.csrf = (await fresh.post('/api/auth/login', { email: mod.email, password: mod.password })).body.csrf;
  await fresh.post('/api/auth/2fa/login', { code: totp(mod.totpSecret) });
  const r = await fresh.get(url, { raw: true });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-security-policy'], /sandbox/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  const log = await db.query(`SELECT 1 FROM audit_log WHERE action = 'document.viewed' AND entity_id = $1`, [up.body.documentId]);
  assert.equal(log.rows.length, 1);
  // Moderator approves; public profile shows only the badge, never the document or KVK number.
  const checks = (await fresh.get('/api/admin/verifications')).body;
  const vca = (Array.isArray(checks) ? checks : checks.items).find((x) => x.company_id === owner.company && x.kind === 'vca');
  assert.equal((await fresh.post(`/api/admin/verifications/${vca.id}/decide`, { status: 'verified', publicSummary: 'VCA* geldig' })).status, 200);
  const pub = await other.get(`/api/companies/${owner.company}/public`);
  assert.ok(pub.body.badges.some((b) => b.kind === 'vca'));
  const text = JSON.stringify(pub.body);
  const kvkNumber = (await db.query('SELECT kvk FROM companies WHERE id = $1', [owner.company])).rows[0].kvk;
  assert.ok(!text.includes(up.body.documentId) && !text.includes(kvkNumber) && !text.includes('Teststraat'));
});

test('chat: only deal parties; attachments private to the conversation; reports', async () => {
  const client = await H.user(app, db); await H.company(client, db, { mode: 'client' });
  const k = await H.user(app, db); await H.company(k, db, { mode: 'contractor' });
  const outsider = await H.user(app, db); await H.company(outsider, db, { mode: 'client' });
  const job = await H.publishedJob(client);
  const conv = await k.post(`/api/jobs/${job.id}/conversations`, {});
  assert.equal(conv.status, 200);
  const m = await k.post(`/api/conversations/${conv.body.id}/messages`, { body: 'Goedemiddag, wanneer kan ik komen kijken?' });
  assert.equal(m.status, 200);
  const att = await k.upload(`/api/conversations/${conv.body.id}/attachments`, { filename: 'foto.jpg' });
  assert.equal(att.status, 200, JSON.stringify(att.body));
  const msgs = await client.get(`/api/conversations/${conv.body.id}/messages`);
  assert.equal(msgs.status, 200);
  const list = Array.isArray(msgs.body) ? msgs.body : msgs.body.messages;
  const doc = list.find((x) => x.document_id).document_id;
  assert.equal((await client.get(`/api/documents/${doc}`, { raw: true })).statusCode, 200);
  assert.equal((await outsider.get(`/api/documents/${doc}`, { raw: true })).statusCode, 404);
  assert.equal((await outsider.get(`/api/conversations/${conv.body.id}/messages`)).status, 404);
  assert.equal((await outsider.post(`/api/conversations/${conv.body.id}/messages`, { body: 'spam' })).status, 404);
  assert.equal((await client.post(`/api/conversations/${conv.body.id}/read`)).body.marked, 2);
  // XSS payloads are stored as text, never interpreted by the API.
  const x = await client.post(`/api/conversations/${conv.body.id}/messages`, { body: '<img src=x onerror=alert(1)>' });
  assert.equal(x.body.body, '<img src=x onerror=alert(1)>');
  // Translation is reported as unavailable (no DeepL key) instead of faking a translation.
  assert.equal((await client.post(`/api/messages/${m.body.id}/translate`, { lang: 'en' })).body.error, 'translation.unavailable');
  assert.equal((await client.post('/api/reports', { targetType: 'message', targetId: m.body.id, reason: 'spam' })).status, 200);
});

test('reviews: only parties of a provider-paid deal, once, with reply, appeal and moderation', async () => {
  const client = await H.user(app, db); await H.company(client, db, { mode: 'client' });
  const k = await H.user(app, db); await H.company(k, db, { mode: 'contractor', connectPayments: true });
  const job = await H.publishedJob(client);
  const booked = await H.publishedJob(client);
  await H.bookedDeal(client, k, booked);
  assert.equal((await client.post(`/api/jobs/${booked.id}/reviews`, { quality: 5, timeliness: 5, communication: 5, text: 'Nog niet klaar maar top' })).body.error, 'review.deal_not_completed');
  await H.completedDeal(client, k, job);
  assert.equal((await client.get(`/api/jobs/${job.id}`)).body.status, 'warranty');
  const outsider = await H.user(app, db); await H.company(outsider, db);
  assert.equal((await outsider.post(`/api/jobs/${job.id}/reviews`, { quality: 1, timeliness: 1, communication: 1, text: 'Slecht bedrijf, nooit doen' })).body.error, 'review.not_party');
  assert.equal((await client.post(`/api/jobs/${job.id}/reviews`, { communication: 5, text: 'Zonder kwaliteit en tijd' })).body.error, 'validation');
  const r = await client.post(`/api/jobs/${job.id}/reviews`, { quality: 5, timeliness: 4, communication: 5, text: 'Strak geschilderd en netjes opgeleverd.' });
  assert.equal(r.status, 200);
  assert.equal(r.body.overall, 4.67);
  assert.equal((await client.post(`/api/jobs/${job.id}/reviews`, { quality: 1, timeliness: 1, communication: 1, text: 'Tweede review proberen' })).status, 409);
  const back = await k.post(`/api/jobs/${job.id}/reviews`, { communication: 5, paymentReliability: 5, text: 'Betaling via platform direct in orde.' });
  assert.equal(back.status, 200);
  assert.equal((await k.post(`/api/reviews/${r.body.id}/reply`, { text: 'Dank voor de prettige samenwerking!' })).status, 200);
  assert.equal((await k.post(`/api/reviews/${r.body.id}/reply`, { text: 'Nog een keer' })).body.error, 'review.already_replied');
  assert.equal((await client.post(`/api/reviews/${r.body.id}/reply`, { text: 'Niet mijn review' })).status, 404);
  assert.equal((await k.post(`/api/reviews/${r.body.id}/appeal`, { reason: 'Score voor tijd klopt niet, extra dag was afgesproken.' })).status, 200);
  const admin = await H.makeStaff(await H.user(app, db), db, 'admin');
  const appeal = (await admin.get('/api/admin/review-appeals')).body.find((a) => a.review_id === r.body.id);
  assert.equal((await admin.post(`/api/admin/review-appeals/${appeal.id}/decide`, { upheld: false, note: 'Review voldoet aan de regels.' })).status, 200);
  const pub = await outsider.get(`/api/companies/${k.company}/public`);
  assert.equal(pub.body.reviews.length, 1);
  assert.equal(pub.body.reviews[0].reply_text, 'Dank voor de prettige samenwerking!');
  assert.equal(Number(pub.body.stats.completed_as_contractor), 1);
  assert.ok(pub.body.experience.some((e) => e.job_id === job.id && e.status === 'verified'), 'verified experience from the deal');
  await admin.post(`/api/admin/reviews/${r.body.id}/status`, { status: 'hidden', note: 'Persoonsgegevens in tekst' });
  assert.equal((await outsider.get(`/api/companies/${k.company}/public`)).body.reviews.length, 0);
});

test('related companies (shared member) cannot review each other', async () => {
  const client = await H.user(app, db); const cc = await H.company(client, db, { mode: 'client' });
  await db.query(`UPDATE companies SET plan_id = (SELECT id FROM plans WHERE code = 'business') WHERE id = $1`, [cc.id]);
  const k = await H.user(app, db); await H.company(k, db, { mode: 'contractor', connectPayments: true });
  const job = await H.publishedJob(client);
  await H.completedDeal(client, k, job);
  // The contractor's owner joins the client company afterwards.
  await client.post(`/api/companies/${cc.id}/invites`, { email: k.email, role: 'member' });
  await k.post('/api/invites/accept', { token: await H.lastToken(db, k.email, 'invite') });
  const r = await client.post(`/api/jobs/${job.id}/reviews`, { quality: 5, timeliness: 5, communication: 5, text: 'Eigen bedrijf, vijf sterren' });
  assert.equal(r.body.error, 'review.related_parties');
});
