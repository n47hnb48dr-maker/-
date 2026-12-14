'use strict';
// Payments, refunds, commissions and VAT. The payment provider is the local TEST DOUBLE
// (tests/fake-mollie.js); nothing here talks to a real payment service.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../helpers');

let app, db, mollie, admin;
test.before(async () => {
  ({ app, db, mollie } = await H.setup());
  admin = await H.makeStaff(await H.user(app, db), db, 'admin');
});
test.after(H.teardown);

async function deal(over = {}, { connect = true } = {}) {
  const client = await H.user(app, db); await H.company(client, db, { mode: 'client' });
  const k = await H.user(app, db); const kc = await H.company(k, db, { mode: 'contractor', connectPayments: connect });
  const job = await H.publishedJob(client);
  const d = await H.bookedDeal(client, k, job, over);
  const full = (await client.get(`/api/jobs/${job.id}`)).body;
  return { client, k, kc, job: full, ...d };
}
const webhook = (ref) => new H.Client(app).req('POST', '/api/webhooks/mollie', `id=${ref}`, { headers: { 'content-type': 'application/x-www-form-urlencoded' } });
const lastRef = () => [...mollie.payments.keys()].pop();
const status = async (id) => (await db.query('SELECT status FROM payments WHERE id = $1', [id])).rows[0].status;

test('commission: 10% by default, shown before signing and fixed in the contract', async () => {
  const { contract, offer } = await deal();
  assert.equal(offer.version.fee_pct, 10);
  assert.equal(offer.version.net_cents, 200000);
  assert.equal(offer.version.fee_cents, 20000);
  const fee = contract.current.content.platformFee;
  assert.deepEqual([fee.pct, fee.net, fee.vat, fee.gross, fee.paidBy], [10, 20000, 4200, 24200, 'contractor']);
});

test('commission: owner changes apply only to new deals; custom tariff, plan and promo code', async () => {
  const first = await deal();
  assert.equal((await admin.put('/api/admin/settings/default_fee_pct', { value: 12 })).status, 200);
  const second = await deal();
  assert.equal(second.offer.version.fee_pct, 12);
  const k1 = (await db.query('SELECT content FROM contract_versions WHERE contract_id = $1 ORDER BY version DESC LIMIT 1', [first.contract.id])).rows[0].content;
  assert.equal(k1.platformFee.pct, 10, 'existing contract keeps its commission');
  await admin.put('/api/admin/settings/default_fee_pct', { value: 10 });

  const client = await H.user(app, db); await H.company(client, db, { mode: 'client' });
  const k = await H.user(app, db); const kc = await H.company(k, db, { mode: 'contractor' });
  const crew = await H.crewOf(k);
  const quote = async () => {
    const job = await H.publishedJob(client);
    return (await k.post(`/api/jobs/${job.id}/offers`, H.offerBody(crew))).body.version.fee_pct;
  };
  await admin.post(`/api/admin/companies/${kc.id}/tariff`, { planCode: 'pro' });
  assert.equal(await quote(), 9, 'Pro plan');
  await admin.post(`/api/admin/companies/${kc.id}/tariff`, { customFeePct: 5 });
  assert.equal(await quote(), 5, 'individual tariff');
  await admin.post(`/api/admin/companies/${kc.id}/tariff`, { customFeePct: null });
  await admin.post('/api/admin/promo-codes', { code: 'START50', kind: 'fee_discount_pct', value: 50 });
  assert.equal((await k.post(`/api/companies/${kc.id}/promo`, { code: 'start50' })).status, 200);
  assert.equal(await quote(), 4.5, '50% discount on the Pro commission');
  assert.equal((await k.post(`/api/companies/${kc.id}/promo`, { code: 'BESTAATNIET' })).body.error, 'promo.invalid');
  assert.equal((await admin.put('/api/admin/settings/default_fee_pct', { value: 80 })).status, 400);
});

test('VAT: 21% default, 9% and reverse charge only after explicit confirmation', async () => {
  const client = await H.user(app, db); await H.company(client, db, { mode: 'client' });
  const k = await H.user(app, db); await H.company(k, db, { mode: 'contractor' });
  const crew = await H.crewOf(k);
  const j1 = await H.publishedJob(client);
  const nine = await k.post(`/api/jobs/${j1.id}/offers`, H.offerBody(crew, { taxCode: 'NL9' }));
  assert.equal(nine.body.error, 'tax.confirmation_required');
  assert.equal(nine.body.params.reason, 'nine_pct_conditions');
  const ok9 = await k.post(`/api/jobs/${j1.id}/offers`, H.offerBody(crew, { taxCode: 'NL9', taxConfirmed: true }));
  assert.deepEqual([ok9.body.version.vat_rate, ok9.body.version.vat_cents, ok9.body.version.total_cents], [9, 18000, 218000]);
  const j2 = await H.publishedJob(client);
  const rc = await k.post(`/api/jobs/${j2.id}/offers`, H.offerBody(crew, { taxCode: 'VERLEGD', taxConfirmed: true }));
  assert.deepEqual([rc.body.version.reverse_charge, rc.body.version.vat_cents, rc.body.version.total_cents], [true, 0, 200000]);
  const j3 = await H.publishedJob(client);
  assert.equal((await k.post(`/api/jobs/${j3.id}/offers`, H.offerBody(crew, { taxCode: 'NL21' }))).body.version.vat_cents, 42000);
});

test('payment status comes only from the provider; failures and retries', async () => {
  const { client, k, job } = await deal();
  const dep = job.payments.find((p) => p.kind === 'deposit');
  const fin = job.payments.find((p) => p.kind === 'final');
  assert.equal((await client.post(`/api/payments/${fin.id}/checkout`, {})).body.error, 'payment.not_due');
  assert.equal((await k.post(`/api/payments/${dep.id}/checkout`, {})).status, 404, 'only the client pays');
  await client.post(`/api/payments/${dep.id}/checkout`, {});
  const ref1 = lastRef();
  // Mollie receives the commission (incl. VAT) as application fee, in test mode.
  const call = mollie.calls.filter((c) => c.path === '/v2/payments' && c.method === 'POST').pop();
  const body = JSON.parse(call.body);
  assert.equal(body.testmode, true);
  assert.equal(Math.round(Number(body.applicationFee.amount.value) * 100), dep.fee_cents);
  // A forged webhook body cannot mark it paid: the server asks the provider.
  await new H.Client(app).req('POST', '/api/webhooks/mollie', `id=${ref1}&status=paid`, { headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(await status(dep.id), 'open');
  mollie.settle(ref1, 'failed');
  await webhook(ref1);
  assert.equal(await status(dep.id), 'failed');
  const n = await client.get('/api/notifications');
  assert.ok(n.body.some((x) => x.type === 'payment_failed'));
  // Retry creates a new checkout.
  await client.post(`/api/payments/${dep.id}/checkout`, {});
  const ref2 = lastRef();
  assert.notEqual(ref1, ref2);
  // Amount mismatch is not accepted.
  mollie.settle(ref2, 'paid', { amount: { currency: 'EUR', value: '1.00' } });
  await webhook(ref2);
  assert.equal(await status(dep.id), 'open');
  const mismatch = await db.query(`SELECT 1 FROM audit_log WHERE action = 'payment.amount_mismatch' AND entity_id = $1`, [dep.id]);
  assert.equal(mismatch.rows.length, 1);
});

test('provider outage: clear error, webhook asks for retry, reconciliation catches up', async () => {
  const { client, job } = await deal();
  const dep = job.payments.find((p) => p.kind === 'deposit');
  mollie.setDown(true);
  const co = await client.post(`/api/payments/${dep.id}/checkout`, {});
  assert.ok(co.status >= 500 && co.body.error, JSON.stringify(co.body));
  assert.equal(await status(dep.id), 'due', 'nothing changed');
  mollie.setDown(false);
  await client.post(`/api/payments/${dep.id}/checkout`, {});
  const ref = lastRef();
  mollie.settle(ref, 'paid');
  mollie.setDown(true);
  assert.equal((await webhook(ref)).status, 503, 'provider asked to retry');
  assert.equal(await status(dep.id), 'open');
  mollie.setDown(false);
  await db.query(`UPDATE payments SET updated_at = now() - interval '1 hour' WHERE id = $1`, [dep.id]);
  await require('../../server/worker').reconcilePayments();
  assert.equal(await status(dep.id), 'paid');
  // Paid payments are never downgraded by a later provider status.
  mollie.settle(ref, 'expired');
  await webhook(ref);
  assert.equal(await status(dep.id), 'paid');
});

test('contractor without connected payment account cannot receive payments', async () => {
  const { client, job } = await deal({}, { connect: false });
  const dep = job.payments.find((p) => p.kind === 'deposit');
  assert.equal((await client.post(`/api/payments/${dep.id}/checkout`, {})).body.error, 'payments.contractor_not_connected');
});

test('refund only by agreement of both parties, executed by the provider, with credit note', async () => {
  const { client, k, job } = await deal();
  const dep = job.payments.find((p) => p.kind === 'deposit');
  await client.post(`/api/payments/${dep.id}/checkout`, {});
  const ref = lastRef();
  mollie.settle(ref, 'paid');
  await webhook(ref);
  assert.equal(await status(dep.id), 'paid');
  const d = await client.post(`/api/jobs/${job.id}/disputes`, { kind: 'dispute', reason: 'Planning niet nagekomen door aannemer' });
  assert.equal(d.status, 200);
  assert.equal((await k.post(`/api/disputes/${d.body.id}/proposals`, { refundCents: dep.amount_cents + 1, remedy: 'Teveel' })).body.error, 'refund.too_large');
  // Staff may propose, but not execute.
  const sp = await admin.post(`/api/disputes/${d.body.id}/proposals`, { refundCents: 10000, remedy: 'Voorstel bemiddelaar: 100 euro terug' });
  assert.equal(sp.status, 200);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM refunds')).rows[0].n, 0);
  const p = await k.post(`/api/disputes/${d.body.id}/proposals`, { refundCents: 10000, remedy: 'Gedeeltelijke terugbetaling van 100 euro' });
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.job_id = $1`, [job.id])).rows[0].n, 0, 'no refund before both agree');
  const ag = await client.post(`/api/proposals/${p.body.id}/respond`, { agree: true });
  assert.equal(ag.body.resolved, true);
  const r = (await db.query(`SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.job_id = $1`, [job.id])).rows[0];
  assert.equal(r.status, 'requested');
  // Worker sends it to the provider; failure is retried.
  mollie.setDown(true);
  const { processRefunds } = require('../../server/routes/payments');
  await processRefunds();
  assert.equal((await db.query('SELECT status FROM refunds WHERE id = $1', [r.id])).rows[0].status, 'requested');
  mollie.setDown(false);
  await processRefunds();
  const sent = (await db.query('SELECT * FROM refunds WHERE id = $1', [r.id])).rows[0];
  assert.ok(sent.provider_ref);
  assert.equal((await db.query('SELECT refunded_cents FROM payments WHERE id = $1', [dep.id])).rows[0].refunded_cents, 0, 'not refunded until the provider confirms');
  mollie.completeRefund(sent.provider_ref);
  await webhook(ref);
  const pay = (await db.query('SELECT status, refunded_cents FROM payments WHERE id = $1', [dep.id])).rows[0];
  assert.deepEqual([pay.status, pay.refunded_cents], ['partially_refunded', 10000]);
  const cn = await db.query(`SELECT * FROM invoices WHERE kind = 'credit_note' AND refund_id = $1`, [r.id]);
  assert.equal(cn.rows.length, 1);
  assert.equal(cn.rows[0].gross_cents, -10000);
  // Invoices and exports for the client.
  const inv = await client.get('/api/invoices');
  assert.ok(inv.body.some((i) => i.kind === 'work') && inv.body.some((i) => i.kind === 'credit_note'));
  const csv = await client.get('/api/exports/transactions.csv?from=2020-01-01&to=2100-01-01', { raw: true });
  assert.match(csv.headers['content-type'], /text\/csv/);
});

test('platform fee invoice: Davylen invoices the contractor for the commission incl. 21% VAT', async () => {
  const { client, k, job } = await deal();
  const dep = job.payments.find((p) => p.kind === 'deposit');
  await client.post(`/api/payments/${dep.id}/checkout`, {});
  mollie.settle(lastRef(), 'paid');
  await webhook(lastRef());
  const fee = (await db.query(`SELECT * FROM invoices WHERE kind = 'platform_fee' AND payment_id = $1`, [dep.id])).rows[0];
  assert.equal(fee.issuer_company_id, null);
  assert.equal(fee.tax_code, 'NL21');
  assert.equal(fee.gross_cents, dep.fee_cents);
  assert.equal(fee.vat_cents, fee.gross_cents - fee.net_cents);
  assert.equal(Math.round(fee.net_cents * 0.21), fee.vat_cents);
  const kInv = await k.get('/api/invoices');
  assert.ok(kInv.body.some((i) => i.kind === 'platform_fee'));
  const pdf = await k.get(`/api/invoices/${fee.id}/pdf`, { raw: true });
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await client.get(`/api/invoices/${fee.id}/pdf`, { raw: true })).statusCode, 404, 'client cannot read the contractor\'s fee invoice');
});
