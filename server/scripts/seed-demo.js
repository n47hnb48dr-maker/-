'use strict';
// Fills the DEMO environment with two companies, a crew and a few published jobs, so the platform can be
// shown without real data. Refuses to run outside APP_ENV=demo. All data goes through the normal API.
// Usage: APP_ENV=demo npm run seed:demo
const config = require('../config');
if (config.env !== 'demo') { console.error('seed-demo only runs with APP_ENV=demo'); process.exit(1); }
const db = require('../db');
const { hashPassword } = require('../lib/crypto');
const { build } = require('../app');
const { TERMS_VERSION } = require('../routes/auth');

const PASSWORD = process.env.DEMO_PASSWORD || 'Demo-Davylen-2026';
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

function client(app) {
  const c = { cookie: '', csrf: null, company: null };
  c.req = async (method, url, payload) => {
    const headers = { 'x-requested-with': 'davylen' };
    if (c.cookie) headers.cookie = c.cookie;
    if (c.csrf) headers['x-csrf-token'] = c.csrf;
    if (c.company) headers['x-company-id'] = c.company;
    const res = await app.inject({ method, url: `/api${url}`, headers, payload });
    const set = [].concat(res.headers['set-cookie'] || []).find((s) => s.startsWith('dv_sid='));
    if (set) c.cookie = set.split(';')[0];
    const body = res.json();
    if (res.statusCode >= 400) throw new Error(`${method} ${url}: ${res.statusCode} ${JSON.stringify(body)}`);
    return body;
  };
  c.login = async (email) => { await c.req('POST', '/auth/login', { email, password: PASSWORD }); c.csrf = (await c.req('GET', '/auth/me')).csrf; };
  return c;
}

async function demoUser(email, name) {
  const u = await db.one(db.pool, `SELECT id FROM users WHERE lower(email) = $1`, [email]);
  if (u) return false;
  await db.query(`INSERT INTO users(email, password_hash, name, locale, email_verified_at, terms_version, terms_accepted_at) VALUES ($1,$2,$3,'nl', now(), $4, now())`,
    [email, hashPassword(PASSWORD), name, TERMS_VERSION]);
  return true;
}

async function main() {
  await db.migrate(() => {});
  const app = await build(); await app.ready();
  const fresh = await demoUser('opdrachtgever@demo.davylen.nl', 'Demo Opdrachtgever');
  await demoUser('schilder@demo.davylen.nl', 'Demo Schilder');
  if (!fresh) { console.log('demo data already present'); await app.close(); return; }

  const a = client(app); await a.login('opdrachtgever@demo.davylen.nl');
  const ca = await a.req('POST', '/companies', { tradeName: 'Demo Bouw & Onderhoud', legalForm: 'BV', kvk: '90000001', street: 'Demostraat 1', postcode: '3511 AA', city: 'Utrecht', mode: 'both', isRepresentative: true, crewSize: 3, specialties: ['interior', 'exterior'] });
  a.company = ca.id;
  const b = client(app); await b.login('schilder@demo.davylen.nl');
  const cb = await b.req('POST', '/companies', { tradeName: 'Demo Schildersbedrijf', legalForm: 'Eenmanszaak', kvk: '90000002', street: 'Demoweg 2', postcode: '3811 AA', city: 'Amersfoort', mode: 'contractor', isRepresentative: true, crewSize: 4, specialties: ['interior', 'exterior'], bio: 'Demo-profiel: binnen- en buitenschilderwerk.' });
  b.company = cb.id;
  // Demo only: mark both companies verified so the full flow can be shown. In test/production a moderator verifies.
  await db.query(`UPDATE verification_checks SET status = 'verified', details = details || '{"demo":true}' WHERE company_id = ANY($1) AND kind <> 'bank'`, [[ca.id, cb.id]]);
  await db.query(`UPDATE companies SET verification_status = 'verified' WHERE id = ANY($1)`, [[ca.id, cb.id]]);

  const jobs = [
    { title: 'Kantoor schilderen', city: 'Utrecht', street: 'Oudegracht 100', postcode: '3511 AB', sector: 'commercial', buildingType: 'office', locationType: 'interior', wallAreaM2: 240, ceilingAreaM2: 80 },
    { title: 'Gevel en kozijnen', city: 'Amersfoort', street: 'Langestraat 10', postcode: '3811 AA', sector: 'residential', buildingType: 'house', locationType: 'exterior', wallAreaM2: 120, ceilingAreaM2: 0 },
    { title: 'Trappenhuis appartementencomplex', city: 'Amsterdam', street: 'Damrak 1', postcode: '1012 LG', sector: 'residential', buildingType: 'apartment', locationType: 'interior', wallAreaM2: 300, ceilingAreaM2: 60 },
  ];
  for (const [i, j] of jobs.entries()) {
    const job = await a.req('POST', '/jobs', { ...j, description: 'Demo-opdracht. Ondergrond in goede staat, twee lagen latex.', startDate: day(14 + i * 7), endDate: day(16 + i * 7),
      surfaces: ['plaster'], coats: 2, materialsBy: 'contractor', equipmentBy: 'contractor', budgetCents: 250000 + i * 100000, budgetVat: 'excl', peopleNeeded: 2, hideAddress: true });
    await a.req('POST', `/jobs/${job.id}/publish`);
  }
  await app.close();
  console.log(`Demo ready. Log in with opdrachtgever@demo.davylen.nl or schilder@demo.davylen.nl, password: ${PASSWORD}`);
}
main().then(() => db.pool.end()).catch(async (e) => { console.error(e); await db.pool.end(); process.exit(1); });
