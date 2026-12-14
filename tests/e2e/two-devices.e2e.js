'use strict';
// End-to-end scenario in a real browser: two accounts on two devices.
//  - Device A: desktop browser, client company "Opdrachtgever BV"
//  - Device B: phone (iPhone 13 viewport, touch), contractor "Schilder B"
// Covers: registration + e-mail confirmation, company onboarding, Mollie Connect, job form, publishing,
// quote, negotiation/agreement, contract signing by both parties, booking, payment through the provider's
// checkout, live chat between the devices, execution with photos, digital acceptance, final payment,
// reviews from both sides and the language switch.
//
// The payment provider is the local TEST DOUBLE (tests/fake-mollie.js). The provider-hosted checkout and the
// OAuth consent screen are simulated by intercepting the browser's navigation to Mollie: the simulated
// customer "pays" and is sent back to Davylen's redirect URL. The payment status still only changes after
// Davylen asks the (fake) provider API. A moderator's verification is simulated in the database.
//
// Run: npm run test:e2e   (needs PostgreSQL with the davylen_test database; uses Playwright's Chromium)
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const PORT = Number(process.env.E2E_PORT || 8093);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = process.env.E2E_SHOTS || path.join(os.tmpdir(), 'davylen-e2e');
const PASSWORD = 'E2e-Sterk-Wachtwoord-2027';
const TINY_JPEG = path.join(__dirname, 'fixtures', 'photo.jpg');

process.env.APP_ENV = 'test';
process.env.STORAGE_DIR ||= path.join(os.tmpdir(), `davylen-e2e-storage-${process.pid}`);

const step = (s) => console.log(`  • ${s}`);
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const { startFakeMollie } = require('../fake-mollie');
  const mollie = await startFakeMollie();
  Object.assign(process.env, {
    PUBLIC_URL: BASE, MOLLIE_CLIENT_ID: 'app_e2e', MOLLIE_CLIENT_SECRET: 'secret_e2e', MOLLIE_API_URL: mollie.url,
    MOLLIE_OAUTH_URL: `${mollie.url}/oauth2/authorize`, MOLLIE_TESTMODE: 'true', MAP_TILE_URL: `${BASE}/tiles/{z}/{x}/{y}.png`,
  });
  const db = require('../../server/db');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate(() => {});
  const { build } = require('../../server/app');
  const realtime = require('../../server/lib/realtime');
  const app = await build();
  await realtime.start(app.log);
  await app.listen({ port: PORT, host: '127.0.0.1' });

  const { chromium, devices } = require('playwright');
  const browser = await chromium.launch();
  const problems = [];
  async function device(name, opts) {
    const ctx = await browser.newContext({ ...opts, locale: 'nl-NL', serviceWorkers: 'block' });
    // Map tiles are not needed for the scenario (and external hosts may be unreachable).
    await ctx.route('**/tiles/**', (r) => r.fulfill({ status: 204, body: '' }));
    // Simulated Mollie pages: OAuth consent and hosted checkout.
    await ctx.route(`${mollie.url}/oauth2/authorize**`, (r) => {
      const u = new URL(r.request().url());
      const back = `${u.searchParams.get('redirect_uri')}?code=e2e_code&state=${encodeURIComponent(u.searchParams.get('state'))}`;
      return r.fulfill({ status: 302, headers: { location: back } });
    });
    await ctx.route('https://www.mollie.com/checkout/**', (r) => {
      const id = new URL(r.request().url()).searchParams.get('id');
      const pay = mollie.payments.get(id);
      mollie.settle(id, 'paid', { method: 'ideal' }); // the simulated customer completes iDEAL
      return r.fulfill({ status: 302, headers: { location: pay.redirectUrl } });
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_TUNNEL|net::|Failed to load resource: the server responded with a status of 4/.test(m.text())) problems.push(`${name}: ${m.text()}`); });
    page.on('response', (r) => { if (r.status() >= 500) problems.push(`${name}: HTTP ${r.status()} ${r.url()}`); });
    page.name = name;
    return page;
  }
  const A = await device('A-desktop', { viewport: { width: 1280, height: 900 } });
  const B = await device('B-phone', { ...devices['iPhone 13'] });
  const shot = (p, n) => p.screenshot({ path: path.join(SHOTS, `${p.name}-${n}.png`), fullPage: false });
  const toastSays = async (p, re) => { await p.waitForFunction(([src, fl]) => new RegExp(src, fl).test(document.querySelector('#toast')?.textContent || ''), [re.source, re.flags], { timeout: 10000 }); };
  const go = async (p, hash) => {
    const url = `${BASE}/#/${hash}`;
    if (p.url() === url) await p.reload(); else await p.goto(url); // same hash: goto would not navigate
    await p.waitForLoadState('networkidle');
  };
  const submit = (p, formSel) => p.locator(`${formSel} button[type=submit]`).last().click();

  async function register(p, email, name) {
    await go(p, 'register');
    await p.click('[data-act=cookie-ok]'); // only necessary cookies: acknowledge the notice like a user
    await p.fill('form[data-form=register] [name=name]', name);
    await p.fill('form[data-form=register] [name=email]', email);
    await p.fill('form[data-form=register] [name=password]', PASSWORD);
    await p.check('form[data-form=register] [name=acceptTerms]');
    await p.waitForTimeout(2700); // the form rejects submissions faster than a human (bot protection)
    await submit(p, 'form[data-form=register]');
    await p.waitForSelector('text=Controleer uw e-mail');
    const mail = (await db.query(`SELECT body FROM email_outbox WHERE to_email = $1 AND template = 'verify' ORDER BY id DESC LIMIT 1`, [email])).rows[0];
    const token = /#\/?verify\/([A-Za-z0-9_-]+)/.exec(mail.body)[1];
    await go(p, `verify/${token}`);
    await p.waitForSelector('text=E-mailadres bevestigd');
    await go(p, 'login');
    await p.fill('form[data-form=login] [name=email]', email);
    await p.fill('form[data-form=login] [name=password]', PASSWORD);
    await submit(p, 'form[data-form=login]');
    await p.waitForURL(/company-new/);
  }
  async function onboard(p, { tradeName, kvk, street, postcode, city, mode, crewSize }) {
    await p.fill('[name=tradeName]', tradeName);
    await p.fill('[name=kvk]', kvk);
    await p.selectOption('[name=legalForm]', 'BV');
    await submit(p, 'form[data-form=company-step]');
    await p.fill('[name=street]', street); await p.fill('[name=postcode]', postcode); await p.fill('[name=city]', city);
    await submit(p, 'form[data-form=company-step]');
    await p.check(`[name=mode][value=${mode}]`);
    await p.check('[name=specialties][value=interior]');
    await p.fill('[name=crewSize]', String(crewSize));
    await submit(p, 'form[data-form=company-step]');
    await p.waitForURL(/#\/company/);
    await p.waitForSelector('.pagetabs');
  }

  try {
    step('A (desktop) and B (phone) register, confirm e-mail and log in');
    await register(A, 'opdrachtgever@e2e.example', 'Anna Opdrachtgever');
    await register(B, 'schilder@e2e.example', 'Bram Schilder');

    step('both create their company profile');
    await onboard(A, { tradeName: 'Opdrachtgever BV', kvk: '71000001', street: 'Oudegracht 1', postcode: '3511 AA', city: 'Utrecht', mode: 'client', crewSize: 1 });
    await onboard(B, { tradeName: 'Schilder B', kvk: '71000002', street: 'Langestraat 2', postcode: '3811 AA', city: 'Amersfoort', mode: 'contractor', crewSize: 3 });
    await shot(B, '01-company');

    step('a moderator verifies both companies (simulated in the database)');
    await db.query(`UPDATE verification_checks SET status = 'verified' WHERE kind <> 'bank'`);
    await db.query(`UPDATE companies SET verification_status = 'verified'`);

    step('B connects its own Mollie account (OAuth, simulated consent screen)');
    await go(B, 'company/payments');
    await B.click('[data-act=mollie-connect]');
    await B.waitForURL(/connected|payments/);
    await B.waitForSelector('text=Mollie-account gekoppeld');

    step('A creates a job with the extended form and publishes it');
    await go(A, 'job-new');
    const f = 'form[data-form=job-save]';
    await A.fill(`${f} [name=title]`, 'Kantoor Oudegracht schilderen');
    await A.fill(`${f} [name=description]`, 'Wanden en plafonds van een kantoor, twee lagen latex. Toegang via de achteringang.');
    await A.selectOption(`${f} [name=buildingType]`, 'office');
    await A.selectOption(`${f} [name=locationType]`, 'interior');
    await A.selectOption(`${f} [name=sector]`, 'commercial');
    await A.selectOption(`${f} [name=materialsBy]`, 'contractor');
    await A.selectOption(`${f} [name=equipmentBy]`, 'contractor');
    await A.fill(`${f} [name=street]`, 'Oudegracht 100'); await A.fill(`${f} [name=postcode]`, '3511 AB'); await A.fill(`${f} [name=city]`, 'Utrecht');
    await A.fill(`${f} [name=startDate]`, day(10)); await A.fill(`${f} [name=endDate]`, day(12));
    await A.fill(`${f} [name=peopleNeeded]`, '2'); await A.fill(`${f} [name=wallAreaM2]`, '240'); await A.fill(`${f} [name=coats]`, '2');
    await A.fill(`${f} [name=budget]`, '3000');
    await submit(A, f);
    await A.waitForURL(/#\/job\/[0-9a-f-]{36}$/);
    const jobId = /job\/([0-9a-f-]{36})/.exec(A.url())[1];
    await A.click('[data-act=job-publish]');
    await toastSays(A, /gepubliceerd/i);
    await shot(A, '02-job-published');

    step('B finds the job on the map on the phone and sends a quote');
    await go(B, 'map');
    await B.waitForSelector('text=Kantoor Oudegracht schilderen');
    const addressOnMap = await B.textContent('#app');
    assert.ok(!addressOnMap.includes('Oudegracht 100'), 'exact address must stay hidden before the contract');
    await go(B, `job/${jobId}`);
    await B.click('[data-act=offer-new]');
    const q = 'form[data-form=quote]';
    await B.fill(`${q} [name=labour]`, '1800'); await B.fill(`${q} [name=materials]`, '400');
    await B.selectOption(`${q} [name=schedule]`, 'd30');
    await B.waitForSelector('#quotecalc >> text=Platformcommissie 10%');
    await shot(B, '03-quote');
    await submit(B, q);
    await toastSays(B, /Offerte verstuurd/);

    step('A compares the quotes and agrees; the contract is generated');
    await go(A, `job/${jobId}`);
    await A.waitForSelector('text=Offertes vergelijken');
    await A.click('[data-act=offer-open]');
    await A.click('[data-act=offer-agree]'); // the contractor's submitted version already carries its agreement
    await toastSays(A, /beide partijen goedgekeurd/);
    await go(B, `job/${jobId}`);
    await B.waitForSelector('form[data-form=sign]');

    step('both sign the subcontracting agreement; the crew is booked');
    for (const p of [B, A]) {
      await go(p, `job/${jobId}`);
      await p.check('form[data-form=sign] [name=agree]');
      await submit(p, 'form[data-form=sign]');
      await toastSays(p, /ondertekend|opgeslagen/i);
    }
    await go(A, `job/${jobId}`);
    await A.waitForSelector('text=Oudegracht 100'); // participants now see the exact address
    await shot(A, '04-contract-signed');
    const booking = (await db.query('SELECT count(*)::int AS n FROM bookings WHERE job_id = $1', [jobId])).rows[0];
    assert.strictEqual(booking.n, 1, 'one booking after both signatures');

    step('A pays the 30% down payment through the provider checkout (iDEAL, test mode)');
    await A.click('[data-act=pay]');
    await toastSays(A, /bevestigd door de provider/);
    const paid = (await db.query(`SELECT status, amount_cents, fee_cents FROM payments WHERE job_id = $1 ORDER BY seq`, [jobId])).rows;
    assert.strictEqual(paid[0].status, 'paid');
    assert.strictEqual(paid[1].status !== 'paid', true);

    step('live chat between the devices (no reload on the receiving side)');
    await go(B, 'chat');
    await A.click('[data-act=chat-open]');
    await A.waitForURL(/#\/chat\//);
    const convo = /chat\/([0-9a-f-]{36})/.exec(A.url())[1];
    await go(B, `chat/${convo}`);
    await A.fill('form[data-form=chat-send] [name=body]', 'Goedemorgen, de sleutel ligt bij de receptie.');
    await submit(A, 'form[data-form=chat-send]');
    await B.waitForSelector('text=de sleutel ligt bij de receptie', { timeout: 10000 });
    await shot(B, '05-chat');

    step('B starts the work, reports and submits with photos');
    await go(B, `job/${jobId}`);
    await B.click('[data-act=job-start]');
    await toastSays(B, /Werk gestart/);
    await go(B, `job/${jobId}`);
    await B.setInputFiles('form[data-form=submit-work] [name=photos]', TINY_JPEG);
    await submit(B, 'form[data-form=submit-work]');
    await toastSays(B, /ter oplevering/);

    step('A accepts with the quality checklist and signs the acceptance certificate');
    await go(A, `job/${jobId}`);
    await A.locator('form[data-form=acceptance] [data-decision=accepted]').click();
    await toastSays(A, /Werk geaccepteerd/);

    step('A pays the final 70%');
    await go(A, `job/${jobId}`);
    await A.click('[data-act=pay]');
    await toastSays(A, /bevestigd door de provider/);
    const all = (await db.query(`SELECT status FROM payments WHERE job_id = $1`, [jobId])).rows;
    assert.ok(all.every((p) => p.status === 'paid'), 'all payments confirmed by the provider');

    step('both leave a review');
    await go(A, `job/${jobId}`);
    for (const n of ['quality', 'timeliness', 'communication']) await A.locator(`form[data-form=review] [name=${n}][value="5"]`).check({ force: true });
    await A.fill('form[data-form=review] [name=text]', 'Strak werk, netjes opgeleverd en goede communicatie.');
    await submit(A, 'form[data-form=review]');
    await toastSays(A, /gepubliceerd|geplaatst/i);
    await go(B, `job/${jobId}`);
    for (const n of ['paymentReliability', 'communication']) await B.locator(`form[data-form=review] [name=${n}][value="4"]`).check({ force: true });
    await B.fill('form[data-form=review] [name=text]', 'Duidelijke opdracht en snelle betaling via het platform.');
    await submit(B, 'form[data-form=review]');
    await toastSays(B, /gepubliceerd|geplaatst/i);
    await shot(B, '06-done');

    step('B switches the interface to Ukrainian; texts follow');
    await go(B, 'orders');
    await B.click('[data-act=lang-menu]');
    await B.click('[data-act=set-lang][data-lang=uk]');
    await B.waitForSelector('text=Мої роботи (я виконавець)');
    const saved = (await db.query(`SELECT locale FROM users WHERE email = 'schilder@e2e.example'`)).rows[0];
    assert.strictEqual(saved.locale, 'uk', 'language choice is stored on the account (used for e-mails too)');
    await shot(B, '07-ukrainian');

    step('the admin panel is separate: a normal user gets no access');
    await A.goto(`${BASE}/admin/`);
    await A.waitForSelector('text=Geen toegang');

    step('the owner signs in to the admin panel with password and 2FA and reviews every section');
    const { hashPassword, encrypt, newTotpSecret, totp } = require('../../server/lib/crypto');
    const { DEFAULT_STAFF } = require('../../server/lib/permissions');
    const secret = newTotpSecret();
    await db.query(`INSERT INTO users(email, password_hash, name, platform_role, staff_permissions, email_verified_at, locale, totp_enabled, totp_secret_enc)
      VALUES ('eigenaar@e2e.example', $1, 'Eigenaar', 'admin', $2, now(), 'nl', true, $3)`, [hashPassword(PASSWORD), DEFAULT_STAFF.admin, encrypt(secret)]);
    const O = await device('O-admin', { viewport: { width: 1360, height: 900 } });
    await O.goto(`${BASE}/admin/`);
    await O.fill('form[data-form=admin-login] [name=email]', 'eigenaar@e2e.example');
    await O.fill('form[data-form=admin-login] [name=password]', PASSWORD);
    await submit(O, 'form[data-form=admin-login]');
    await O.fill('form[data-form=admin-mfa] [name=code]', totp(secret));
    await submit(O, 'form[data-form=admin-mfa]');
    await O.waitForSelector('.adminnav');
    await O.waitForSelector('text=Wachtrijen');
    await shot(O, '08-admin-overview');
    for (const tab of ['stats', 'verify', 'companies', 'users', 'payments', 'tariffs', 'settings', 'disputes', 'moderation', 'gdpr', 'audit', 'staff', 'exports']) {
      await O.goto(`${BASE}/admin/#/${tab}`);
      await O.waitForSelector(`.adminnav a.on[href="#/${tab}"]`);
      await O.waitForSelector('.admincontent h1');
    }
    await O.goto(`${BASE}/admin/#/payments`);
    await O.waitForSelector('text=Alleen inzien');
    assert.ok(await O.locator('.admincontent tbody tr').count() >= 2, 'both provider-confirmed payments are listed');
    await shot(O, '09-admin-payments');

    step('the owner raises the base fee for new deals; the change is in the hash-chained audit log');
    await O.goto(`${BASE}/admin/#/tariffs`);
    await O.click('[data-act=setting-edit][data-key=default_fee_pct]');
    await O.fill('form[data-form=setting-save] [name=value]', '12');
    await submit(O, 'form[data-form=setting-save]');
    await toastSays(O, /Opgeslagen/);
    const fee = (await db.query(`SELECT value FROM platform_settings WHERE key = 'default_fee_pct'`)).rows[0];
    assert.strictEqual(Number(fee.value), 12);
    const signedFee = (await db.query('SELECT v.fee_pct FROM contracts k JOIN offer_versions v ON v.offer_id = k.offer_id ORDER BY v.version DESC LIMIT 1')).rows[0];
    assert.strictEqual(Number(signedFee.fee_pct), 10, 'the signed deal keeps its fixed 10% fee');
    await O.goto(`${BASE}/admin/#/audit`);
    await O.waitForSelector('text=settings.changed');
    await O.click('[data-act=audit-verify]');
    await toastSays(O, /intact/);
    await shot(O, '10-admin-audit');

    assert.deepStrictEqual(problems, [], 'no page errors, console errors or server errors');
    console.log(`\nE2E two-device scenario passed. Screenshots: ${SHOTS}`);
  } catch (e) {
    await shot(A, 'failure').catch(() => {}); await shot(B, 'failure').catch(() => {});
    for (const p of [A, B]) console.error(`${p.name} at ${p.url()} toast: ${await p.textContent('#toast').catch(() => '?')}`);
    console.error(`\nE2E failed: ${e.message}\nProblems seen: ${JSON.stringify(problems, null, 1)}\nScreenshots: ${SHOTS}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
    await app.close(); await realtime.stop(); await mollie.close(); await db.pool.end();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
