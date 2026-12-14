'use strict';
// Test helpers. Tests run against a real PostgreSQL test database (davylen_test).
// The payment provider is replaced by a local TEST DOUBLE of the Mollie API (fake-mollie.js):
// automated tests never talk to Mollie and nothing here is used outside tests.
const http = require('node:http');
const { startFakeMollie } = require('./fake-mollie');

process.env.APP_ENV = 'test';
process.env.STORAGE_DIR ||= require('node:path').join(require('node:os').tmpdir(), `davylen-test-storage-${process.pid}`);

let ctx;
async function setup(extraEnv = {}) {
  if (ctx) return ctx;
  const mollie = await startFakeMollie();
  Object.assign(process.env, {
    MOLLIE_CLIENT_ID: 'app_test', MOLLIE_CLIENT_SECRET: 'secret_test', MOLLIE_API_URL: mollie.url, MOLLIE_OAUTH_URL: `${mollie.url}/oauth2/authorize`,
    MOLLIE_TESTMODE: 'true', PUBLIC_URL: 'http://localhost:8080', ...extraEnv,
  });
  const db = require('../server/db');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate(() => {});
  const { build } = require('../server/app');
  const app = await build();
  await app.ready();
  ctx = { app, db, mollie };
  return ctx;
}

async function teardown() {
  if (!ctx) return;
  await ctx.app.close();
  await ctx.mollie.close();
  await ctx.db.pool.end();
  ctx = null;
}

/** A browser-like client: keeps the session cookie and CSRF token. */
class Client {
  constructor(app, name) { this.app = app; this.name = name; this.cookie = ''; this.csrf = null; this.company = null; }
  async req(method, url, body, { company, headers = {}, raw = false } = {}) {
    const h = { 'x-requested-with': 'davylen', ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.csrf) h['x-csrf-token'] = this.csrf;
    const co = company === undefined ? this.company : company;
    if (co) h['x-company-id'] = co;
    const opts = { method, url, headers: h };
    if (body instanceof Buffer || typeof body === 'string') { opts.payload = body; } else if (body !== undefined) opts.payload = body;
    const res = await this.app.inject(opts);
    const set = res.headers['set-cookie'];
    if (set) {
      const s = (Array.isArray(set) ? set : [set]).find((x) => x.startsWith('dv_sid='));
      if (s) this.cookie = s.split(';')[0].endsWith('=') ? '' : s.split(';')[0];
    }
    if (raw) return res;
    let json = null; try { json = res.json(); } catch { /* not json */ }
    return { status: res.statusCode, body: json, res };
  }
  get(u, o) { return this.req('GET', u, undefined, o); }
  post(u, b, o) { return this.req('POST', u, b ?? {}, o); }
  patch(u, b, o) { return this.req('PATCH', u, b, o); }
  put(u, b, o) { return this.req('PUT', u, b, o); }
  del(u, o) { return this.req('DELETE', u, undefined, o); }
  async upload(url, { filename = 'photo.jpg', content = JPEG, fields = {} } = {}, o) {
    const boundary = `----dv${Math.random().toString(16).slice(2)}`;
    const parts = [];
    for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), content, Buffer.from(`\r\n--${boundary}--\r\n`));
    return this.req('POST', url, Buffer.concat(parts), { ...o, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } });
  }
  async refreshMe() { const r = await this.get('/api/auth/me'); this.csrf = r.body.csrf; this.me = r.body; return r.body; }
}

// Minimal valid file signatures for upload tests.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.alloc(200, 1), Buffer.from([0xff, 0xd9])]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

let seq = 0;
async function lastToken(db, email, kind) {
  const m = (await db.query(`SELECT body FROM email_outbox WHERE to_email = $1 AND template = $2 ORDER BY id DESC LIMIT 1`, [email, kind])).rows[0];
  const match = /#(?:verify|reset|invite)\/([A-Za-z0-9_-]+)/.exec(m?.body || '');
  return match && match[1];
}

/** Registers, verifies and logs in a user. */
async function user(app, db, { email, password = 'Sterk-Wachtwoord-2027', name } = {}) {
  const c = new Client(app, email);
  email ||= `user${++seq}.${Date.now()}@example.nl`;
  c.email = email; c.password = password;
  const r = await c.post('/api/auth/register', { email, password, name: name || `Test ${seq}`, acceptTerms: true, locale: 'nl' });
  if (r.status !== 200) throw new Error(`register failed ${JSON.stringify(r.body)}`);
  await c.post('/api/auth/verify-email', { token: await lastToken(db, email, 'verify') });
  const l = await c.post('/api/auth/login', { email, password });
  if (l.status !== 200) throw new Error(`login failed ${JSON.stringify(l.body)}`);
  await c.refreshMe();
  return c;
}

let kvkSeq = 10000000;
async function company(c, db, { mode = 'both', tradeName, verified = true, city = 'Utrecht', crewSize = 4, connectPayments = false, ...rest } = {}) {
  const r = await c.post('/api/companies', {
    tradeName: tradeName || `Schildersbedrijf ${kvkSeq}`, legalForm: 'BV', kvk: String(++kvkSeq), street: 'Teststraat 1', postcode: '3511 AA', city,
    mode, isRepresentative: true, crewSize, specialties: ['interior'], ...rest,
  });
  if (r.status !== 200) throw new Error(`company failed ${JSON.stringify(r.body)}`);
  c.company = r.body.id;
  await c.refreshMe();
  if (verified) {
    await db.query(`UPDATE verification_checks SET status = 'verified' WHERE company_id = $1 AND kind <> 'bank'`, [r.body.id]);
    await db.query(`UPDATE companies SET verification_status = 'verified' WHERE id = $1`, [r.body.id]);
  }
  if (connectPayments) await connect(c, db);
  return r.body;
}

/** Runs the Mollie Connect OAuth flow against the test double. */
async function connect(c) {
  const r = await c.post('/api/payments/connect');
  if (!r.body.url) throw new Error(`connect start failed ${r.status} ${JSON.stringify(r.body)}`);
  const state = new URL(r.body.url).searchParams.get('state');
  const cb = await c.get(`/api/payments/connect/callback?code=auth_code_test&state=${encodeURIComponent(state)}`, { raw: true });
  if (!String(cb.headers.location).includes('connected')) throw new Error(`connect failed: ${cb.headers.location}`);
}

const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

const jobBody = (over = {}) => ({
  title: 'Kantoor schilderen', description: 'Wanden en plafonds van een kantoor schilderen, twee lagen.', sector: 'commercial', buildingType: 'office',
  street: 'Oudegracht 100', postcode: '3511 AB', city: 'Utrecht', startDate: day(10), endDate: day(12), wallAreaM2: 240, ceilingAreaM2: 80,
  surfaces: ['plaster'], locationType: 'interior', coats: 2, materialsBy: 'contractor', equipmentBy: 'contractor', budgetCents: 300000, budgetVat: 'excl', peopleNeeded: 2, ...over,
});
const offerBody = (crewId, over = {}) => ({
  crewId, labourCents: 150000, materialsCents: 40000, transportCents: 5000, equipmentCents: 5000, extrasCents: 0, taxCode: 'NL21',
  startDate: day(10), endDate: day(12), people: 2, validUntil: day(9), paymentSchedule: [{ kind: 'deposit', pct: 30, due: 'on_booking' }, { kind: 'final', pct: 70, due: 'on_acceptance' }], ...over,
});

/** Publishes a job as `client` and returns it. */
async function publishedJob(client, over) {
  const j = await client.post('/api/jobs', jobBody(over));
  if (j.status !== 200) throw new Error(`job failed ${JSON.stringify(j.body)}`);
  const p = await client.post(`/api/jobs/${j.body.id}/publish`);
  if (p.status !== 200) throw new Error(`publish failed ${JSON.stringify(p.body)}`);
  return j.body;
}

async function crewOf(c) { return (await c.get('/api/crews')).body[0].id; }

/** Takes a job from offer to "booked": both agree, both sign. */
async function bookedDeal(client, contractor, job, over = {}) {
  const crew = over.crewId || await crewOf(contractor);
  const o = await contractor.post(`/api/jobs/${job.id}/offers`, offerBody(crew, over));
  if (o.status !== 200) throw new Error(`offer failed ${JSON.stringify(o.body)}`);
  const a = await client.post(`/api/offers/${o.body.id}/agree`, { version: o.body.version.version });
  if (!a.body?.accepted) throw new Error(`agree failed ${JSON.stringify(a.body)}`);
  const k = (await client.get(`/api/contracts/${a.body.contractId}`)).body;
  const s1 = await client.post(`/api/contracts/${k.id}/sign`, { contentHash: k.current.content_hash, signerName: 'Client Signer', agree: true });
  const s2 = await contractor.post(`/api/contracts/${k.id}/sign`, { contentHash: k.current.content_hash, signerName: 'Contractor Signer', agree: true });
  return { offer: o.body, contract: k, s1, s2 };
}

/** Runs a booked deal to the end: start, submit, acceptance, provider-confirmed payment (test double). */
async function completedDeal(client, contractor, job) {
  const d = await bookedDeal(client, contractor, job, { paymentSchedule: [{ kind: 'final', pct: 100, due: 'on_acceptance' }] });
  await contractor.post(`/api/jobs/${job.id}/start`);
  const ph = await contractor.upload(`/api/jobs/${job.id}/photos`);
  await contractor.post(`/api/jobs/${job.id}/submit`, { text: 'Klaar', documentIds: [ph.body.id] });
  const acc = await client.post(`/api/jobs/${job.id}/review`, { decision: 'accepted', checklist: [{ item: 'even_coverage', ok: true }], signerName: 'Opdrachtgever' });
  if (acc.status !== 200) throw new Error(`acceptance failed ${JSON.stringify(acc.body)}`);
  const pay = (await client.get(`/api/jobs/${job.id}`)).body.payments[0];
  const co = await client.post(`/api/payments/${pay.id}/checkout`, {});
  if (co.status !== 200) throw new Error(`checkout failed ${JSON.stringify(co.body)}`);
  const ref = [...ctx.mollie.payments.keys()].pop();
  ctx.mollie.settle(ref, 'paid');
  await client.post(`/api/payments/${pay.id}/refresh`);
  return { ...d, payment: pay, ref };
}

/** Promotes a user to staff with 2FA (required for staff). */
async function makeStaff(c, db, role = 'admin', permissions = []) {
  const { totp } = require('../server/lib/crypto');
  await db.query('UPDATE users SET platform_role = $2, staff_permissions = $3 WHERE lower(email) = lower($1)', [c.email, role, permissions]);
  const s = await c.post('/api/auth/2fa/setup');
  await c.post('/api/auth/2fa/enable', { code: totp(s.body.secret) });
  c.totpSecret = s.body.secret;
  await c.refreshMe();
  return c;
}

module.exports = { setup, teardown, Client, user, company, connect, publishedJob, bookedDeal, completedDeal, crewOf, makeStaff, jobBody, offerBody, day, lastToken, JPEG, PDF, http };
