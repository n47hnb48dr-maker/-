'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../helpers');

let app, db, mollie, client, contractor, other, job;

test.before(async () => {
  ({ app, db, mollie } = await H.setup());
  client = await H.user(app, db);
  await H.company(client, db, { mode: 'client', tradeName: 'Van Dijk Bouw BV' });
  contractor = await H.user(app, db);
  await H.company(contractor, db, { mode: 'contractor', tradeName: 'Studio Kleur', connectPayments: true });
  other = await H.user(app, db);
  await H.company(other, db, { mode: 'contractor', tradeName: 'Noord Schilders' });
});
test.after(H.teardown);

test('draft → publish with all project fields, copy and invitation', async () => {
  const d = await client.post('/api/jobs', { title: 'Concept' });
  assert.equal(d.status, 200);
  assert.equal(d.body.status, 'draft');
  const incomplete = await client.post(`/api/jobs/${d.body.id}/publish`);
  assert.equal(incomplete.body.error, 'job.incomplete');
  const p = await client.patch(`/api/jobs/${d.body.id}`, H.jobBody({ paintType: 'Latex mat', paintColor: 'RAL 9010', scaffolding: false, filler: true, sanding: true, primer: true, qualifications: 'VCA', warrantyTerms: '12 maanden', paymentTerms: '14 dagen' }));
  assert.equal(p.status, 200);
  const inv = await client.post(`/api/jobs/${d.body.id}/invite`, { companyId: contractor.company });
  assert.equal(inv.status, 200);
  const pub = await client.post(`/api/jobs/${d.body.id}/publish`);
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  job = (await client.get(`/api/jobs/${d.body.id}`)).body;
  assert.equal(job.status, 'published');
  assert.equal(job.paint_color, 'RAL 9010');
  const n = await contractor.get('/api/notifications');
  assert.ok(n.body.some((x) => x.type === 'job_invitation'));
  const copy = await client.post(`/api/jobs/${job.id}/copy`);
  assert.equal(copy.body.status, 'draft');
  assert.equal(copy.body.copied_from, job.id);
  assert.equal(copy.body.paint_color, 'RAL 9010');
});

test('exact address is hidden from non-participants; map shows an approximate point', async () => {
  const pub = await other.get(`/api/jobs/${job.id}`);
  assert.equal(pub.body.street, undefined);
  assert.equal(pub.body.lat, undefined);
  assert.equal(pub.body.address_visible, false);
  const list = await H.Client.prototype.get.call(new H.Client(app), '/api/jobs?lat=52.09&lng=5.12&radius=30');
  const row = list.body.find((x) => x.id === job.id);
  assert.ok(row, 'job on map');
  assert.ok(Math.abs(row.lat - job.lat) > 0 || Math.abs(row.lng - job.lng) > 0, 'approximate point differs from exact');
  assert.equal(row.street, undefined);
  const mine = await client.get(`/api/jobs/${job.id}`);
  assert.equal(mine.body.street, 'Oudegracht 100');
});

test('quotes: detailed quote, comparison, negotiation with version history, both confirm', async () => {
  const crewA = await H.crewOf(contractor), crewB = await H.crewOf(other);
  const a = await contractor.post(`/api/jobs/${job.id}/offers`, H.offerBody(crewA));
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.version.net_cents, 200000);
  assert.equal(a.body.version.vat_cents, 42000);
  assert.equal(a.body.version.total_cents, 242000);
  assert.equal(Number(a.body.version.fee_pct), 10);
  assert.equal(a.body.version.fee_cents, 20000);
  const b = await other.post(`/api/jobs/${job.id}/offers`, H.offerBody(crewB, { labourCents: 170000 }));
  assert.equal(b.status, 200);
  const cmp = await client.get(`/api/jobs/${job.id}/offers`);
  assert.equal(cmp.body.length, 2);
  assert.ok(cmp.body[0].current.total_cents <= cmp.body[1].current.total_cents, 'sorted by price');
  const own = await other.get(`/api/jobs/${job.id}/offers`);
  assert.equal(own.body.length, 1, 'contractor sees only own quote');
  // Client counters with a lower price.
  const counter = await client.post(`/api/offers/${a.body.id}/versions`, { labourCents: 140000, note: 'Kan het iets scherper?' });
  assert.equal(counter.status, 200);
  assert.equal(counter.body.version, 2);
  // Contractor may not agree to an outdated version.
  const stale = await contractor.post(`/api/offers/${a.body.id}/agree`, { version: 1 });
  assert.equal(stale.body.error, 'offer.version_outdated');
  const agree = await contractor.post(`/api/offers/${a.body.id}/agree`, { version: 2 });
  assert.equal(agree.body.accepted, true);
  const hist = await client.get(`/api/offers/${a.body.id}`);
  assert.equal(hist.body.versions.length, 2);
  assert.equal(hist.body.status, 'accepted');
  const rejected = await other.get(`/api/offers/${b.body.id}`);
  assert.equal(rejected.body.status, 'declined');
  job = (await client.get(`/api/jobs/${job.id}`)).body;
  assert.equal(job.status, 'contractor_selected');
});

test('contract: generated from template, both sign, immutable versions, booking + payment schedule', async () => {
  const k = (await client.get(`/api/jobs/${job.id}/contract`)).body;
  assert.equal(k.status, 'pending_signatures');
  assert.equal(k.current.content.price.net, 190000);
  assert.equal(k.current.content.platformFee.pct, 10);
  assert.ok(k.current.sections.some((s) => /Zelfstandigheid/.test(s.heading)));
  assert.equal(k.approved, false, 'template is a draft until a lawyer approves it');
  // Contractor sees the exact address only after confirmation.
  assert.equal((await contractor.get(`/api/jobs/${job.id}`)).body.street, undefined);
  const wrong = await client.post(`/api/contracts/${k.id}/sign`, { contentHash: 'x'.repeat(64), signerName: 'A. de Vries', agree: true });
  assert.equal(wrong.body.error, 'contract.version_changed');
  const s1 = await client.post(`/api/contracts/${k.id}/sign`, { contentHash: k.current.content_hash, signerName: 'A. de Vries', agree: true });
  assert.equal(s1.body.waitingFor, 'contractor');
  const s2 = await contractor.post(`/api/contracts/${k.id}/sign`, { contentHash: k.current.content_hash, signerName: 'K. Jansen', agree: true });
  assert.equal(s2.body.booked, true, JSON.stringify(s2.body));
  job = (await contractor.get(`/api/jobs/${job.id}`)).body;
  assert.equal(job.status, 'booked');
  assert.equal(job.street, 'Oudegracht 100', 'address visible after contract confirmation');
  assert.deepEqual(job.payments.map((p) => [p.kind, p.amount_cents, p.status]), [['deposit', 68970, 'due'], ['final', 160930, 'due']]);
  await assert.rejects(db.query('UPDATE contract_versions SET content_hash = $1', ['tampered']), /append-only/);
  const pdf = await client.get(`/api/contracts/${k.id}/pdf`, { raw: true });
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  assert.ok(pdf.rawPayload.subarray(0, 5).toString() === '%PDF-');
});

test('execution: deposit, start, before/progress photos, meerwerk, submit, rework, acceptance protocol', async () => {
  // Deposit (on booking) is paid through the provider.
  const dep = job.payments.find((p) => p.kind === 'deposit');
  const co = await client.post(`/api/payments/${dep.id}/checkout`, {});
  assert.ok(co.body.checkoutUrl.startsWith('https://www.mollie.com/checkout/'));
  const ref = [...mollie.payments.keys()].pop();
  mollie.settle(ref, 'paid');
  const wh = await new H.Client(app).req('POST', '/api/webhooks/mollie', `id=${ref}`, { headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(wh.status, 200);
  assert.equal((await db.query('SELECT status FROM payments WHERE id = $1', [dep.id])).rows[0].status, 'paid');

  assert.equal((await client.post(`/api/jobs/${job.id}/start`)).status, 403, 'client cannot start the contractor\'s work');
  assert.equal((await contractor.post(`/api/jobs/${job.id}/start`)).status, 200);
  const before = await contractor.upload(`/api/jobs/${job.id}/photos`);
  assert.equal(before.status, 200, JSON.stringify(before.body));
  assert.equal((await contractor.post(`/api/jobs/${job.id}/reports`, { kind: 'before', documentIds: [before.body.id] })).status, 200);
  const mid = await contractor.upload(`/api/jobs/${job.id}/photos`);
  await contractor.post(`/api/jobs/${job.id}/reports`, { kind: 'progress', text: 'Eerste laag klaar', documentIds: [mid.body.id] });
  assert.equal((await client.get(`/api/jobs/${job.id}`)).body.status, 'in_progress');

  // Meerwerk: proposed by contractor, agreed separately by client → new contract version + extra payment.
  const mw = await contractor.post(`/api/jobs/${job.id}/change-orders`, { description: 'Extra kozijnen', netCents: 30000, taxCode: 'NL21', extraDays: 1 });
  assert.equal(mw.status, 200, JSON.stringify(mw.body));
  const ok = await client.post(`/api/change-orders/${mw.body.id}/respond`, { accept: true });
  assert.equal(ok.body.contractVersion, 2);
  const k = (await client.get(`/api/jobs/${job.id}/contract`)).body;
  assert.equal(k.versions.length, 2);
  assert.equal(k.versions[1].prev_hash, k.versions[0].content_hash, 'hash chain');
  assert.equal(k.current.content.changeOrders[0].net, 30000);

  const after = await contractor.upload(`/api/jobs/${job.id}/photos`);
  assert.equal((await contractor.post(`/api/jobs/${job.id}/submit`, { text: 'Klaar', documentIds: [after.body.id] })).status, 200);
  const rev = await client.post(`/api/jobs/${job.id}/review`, { decision: 'revision', checklist: [{ item: 'even_coverage', ok: false, note: 'Strepen bij raam' }], remarks: 'Tweede laag bij raam', signerName: 'A. de Vries' });
  assert.equal(rev.status, 200);
  assert.equal((await client.get(`/api/jobs/${job.id}`)).body.status, 'revision_requested');
  await contractor.post(`/api/jobs/${job.id}/reports`, { kind: 'progress', text: 'Hersteld', documentIds: [] });
  await contractor.post(`/api/jobs/${job.id}/submit`, { documentIds: [after.body.id] });
  const acc = await client.post(`/api/jobs/${job.id}/review`, { decision: 'accepted', checklist: [{ item: 'even_coverage', ok: true }, { item: 'site_clean', ok: true }], signerName: 'A. de Vries' });
  assert.equal(acc.status, 200);
  assert.equal(acc.body.hash.length, 64);
  assert.equal((await client.get(`/api/jobs/${job.id}`)).body.status, 'accepted');
});

test('final payment (+ meerwerk) confirmed by provider → paid → warranty, invoices with commission', async () => {
  job = (await client.get(`/api/jobs/${job.id}`)).body;
  const open = job.payments.filter((p) => p.status === 'due');
  assert.equal(open.length, 2);
  for (const p of open) {
    const co = await client.post(`/api/payments/${p.id}/checkout`, {});
    assert.equal(co.status, 200, JSON.stringify(co.body));
    const ref = [...mollie.payments.keys()].pop();
    // Before the provider confirms, refreshing does not mark anything paid.
    await client.post(`/api/payments/${p.id}/refresh`);
    assert.notEqual((await db.query('SELECT status FROM payments WHERE id = $1', [p.id])).rows[0].status, 'paid');
    mollie.settle(ref, 'paid', { method: 'creditcard' });
    await client.post(`/api/payments/${p.id}/refresh`);
  }
  job = (await client.get(`/api/jobs/${job.id}`)).body;
  assert.equal(job.status, 'warranty');
  const kinds = job.events.map((e) => e.to_status).filter(Boolean);
  for (const s of ['published', 'offers_received', 'contractor_selected', 'contract_confirmed', 'booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted', 'paid', 'warranty']) {
    assert.ok(kinds.includes(s), `stage ${s} recorded`);
  }
  const inv = await contractor.get('/api/invoices');
  const work = inv.body.filter((i) => i.kind === 'work');
  const fees = inv.body.filter((i) => i.kind === 'platform_fee');
  assert.equal(work.length, 3);
  assert.equal(fees.length, 3);
  const feeNet = fees.reduce((a, i) => a + i.net_cents, 0);
  assert.ok(Math.abs(feeNet - 22000) <= 2, `commission 10% of 220.000 net = 22.000 (got ${feeNet})`);
  const pdf = await contractor.get(`/api/invoices/${work[0].id}/pdf`, { raw: true });
  assert.equal(pdf.headers['content-type'], 'application/pdf');
  // Application fee sent to Mollie = commission incl. VAT.
  const created = mollie.calls.filter((c) => c.path === '/v2/payments' && c.method === 'POST').map((c) => JSON.parse(c.body));
  assert.ok(created.every((c) => c.applicationFee && c.testmode === true));
  // Experience entry from the completed deal.
  const prof = await other.get(`/api/companies/${contractor.company}/public`);
  assert.ok(prof.body.experience.some((e) => e.job_id === job.id && e.status === 'verified'));
  assert.equal(Number(prof.body.stats.completed_as_contractor), 1);
});

test('warranty claim and audit log integrity', async () => {
  const w = await client.post(`/api/jobs/${job.id}/disputes`, { kind: 'warranty', reason: 'Afbladderende verf bij de deur na twee weken.' });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  const { verifyChain } = require('../../server/lib/audit');
  assert.equal(await verifyChain(db), null);
  await assert.rejects(db.query(`DELETE FROM audit_log`), /append-only/);
});
