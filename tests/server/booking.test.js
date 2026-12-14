'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../helpers');

let app, db;
test.before(async () => { ({ app, db } = await H.setup()); });
test.after(H.teardown);

async function pair(crewSize = 4) {
  const client = await H.user(app, db); await H.company(client, db, { mode: 'client' });
  const k = await H.user(app, db); await H.company(k, db, { mode: 'contractor', crewSize, connectPayments: true });
  return { client, k, crew: await H.crewOf(k) };
}
const crewSize = async (k, crew, size) => k.patch(`/api/crews/${crew}`, { size });

test('partial booking: a crew of 4 can take two jobs of 2 people on the same days, not a third', async () => {
  const { client, k, crew } = await pair();
  await crewSize(k, crew, 4);
  const j1 = await H.publishedJob(client, { peopleNeeded: 2 });
  const j2 = await H.publishedJob(client, { peopleNeeded: 2 });
  const j3 = await H.publishedJob(client, { peopleNeeded: 2 });
  assert.equal((await H.bookedDeal(client, k, j1, { people: 2 })).s2.body.booked, true);
  assert.equal((await H.bookedDeal(client, k, j2, { people: 2 })).s2.body.booked, true);
  const av = await k.get(`/api/crews/${crew}/availability?start=${H.day(10)}&end=${H.day(12)}`);
  assert.deepEqual(av.body, { total: 4, free: 0 });
  const third = await k.post(`/api/jobs/${j3.id}/offers`, H.offerBody(crew, { people: 2 }));
  assert.equal(third.body.error, 'booking.conflict');
  // Other dates are free.
  const later = await H.publishedJob(client, { startDate: H.day(20), endDate: H.day(21) });
  assert.equal((await k.post(`/api/jobs/${later.id}/offers`, H.offerBody(crew, { people: 2, startDate: H.day(20), endDate: H.day(21) }))).status, 200);
  // A crew cannot shrink below what is booked.
  assert.equal((await crewSize(k, crew, 3)).body.error, 'crew.size_below_bookings');
});

test('server prevents double booking when two contracts for the same crew are signed at the same time', async () => {
  const { client, k, crew } = await pair();
  await crewSize(k, crew, 2);
  const deals = [];
  for (let i = 0; i < 2; i++) {
    const job = await H.publishedJob(client);
    const o = await k.post(`/api/jobs/${job.id}/offers`, H.offerBody(crew, { people: 2 }));
    assert.equal(o.status, 200, JSON.stringify(o.body));
    const a = await client.post(`/api/offers/${o.body.id}/agree`, { version: o.body.version.version });
    const kk = (await client.get(`/api/contracts/${a.body.contractId}`)).body;
    await client.post(`/api/contracts/${kk.id}/sign`, { contentHash: kk.current.content_hash, signerName: 'Client', agree: true });
    deals.push(kk);
  }
  const results = await Promise.all(deals.map((kk) => k.post(`/api/contracts/${kk.id}/sign`, { contentHash: kk.current.content_hash, signerName: 'Aannemer', agree: true })));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409], JSON.stringify(results.map((r) => r.body)));
  assert.equal(results.find((r) => r.status === 409).body.error, 'booking.conflict');
  const n = (await db.query(`SELECT count(*)::int AS n FROM bookings WHERE crew_id = $1 AND status = 'active'`, [crew])).rows[0].n;
  assert.equal(n, 1);
});

test('vacations and manual blocks reduce capacity but cannot remove booked painters', async () => {
  const { client, k, crew } = await pair();
  await crewSize(k, crew, 3);
  const v = await k.post(`/api/crews/${crew}/unavailability`, { kind: 'vacation', start: H.day(30), end: H.day(35), people: 2 });
  assert.equal(v.status, 200);
  const job = await H.publishedJob(client, { startDate: H.day(31), endDate: H.day(32) });
  assert.equal((await k.post(`/api/jobs/${job.id}/offers`, H.offerBody(crew, { people: 2, startDate: H.day(31), endDate: H.day(32) }))).body.error, 'booking.conflict');
  assert.equal((await k.post(`/api/jobs/${job.id}/offers`, H.offerBody(crew, { people: 1, startDate: H.day(31), endDate: H.day(32), validUntil: H.day(20) }))).status, 200);
  assert.equal((await k.del(`/api/unavailability/${v.body.id}`)).status, 200);
  const j2 = await H.publishedJob(client);
  await H.bookedDeal(client, k, j2, { people: 3 });
  assert.equal((await k.post(`/api/crews/${crew}/unavailability`, { kind: 'blocked', start: H.day(11), end: H.day(11) })).body.error, 'booking.conflict');
  const cal = await k.get(`/api/calendar?from=${H.day(0)}&to=${H.day(40)}`);
  assert.equal(cal.status, 200);
  assert.ok(cal.body.bookings.some((b) => b.job_id === j2.id));
  assert.ok(Array.isArray(cal.body.blocks));
});

test('rescheduling needs agreement and is refused when the crew is busy on the new dates', async () => {
  const { client, k, crew } = await pair();
  await crewSize(k, crew, 2);
  const a = await H.publishedJob(client);
  await H.bookedDeal(client, k, a, { people: 2 });
  const b = await H.publishedJob(client, { startDate: H.day(15), endDate: H.day(16) });
  await H.bookedDeal(client, k, b, { people: 2, startDate: H.day(15), endDate: H.day(16) });
  // Move job a onto the days of job b → conflict when accepted.
  const sc = await client.post(`/api/jobs/${a.id}/schedule-changes`, { start: H.day(15), end: H.day(16), reason: 'Later beschikbaar' });
  assert.equal(sc.status, 200);
  assert.equal((await client.post(`/api/schedule-changes/${sc.body.id}/respond`, { accept: true })).status, 403, 'the proposer cannot accept');
  assert.equal((await k.post(`/api/schedule-changes/${sc.body.id}/respond`, { accept: true })).body.error, 'booking.conflict');
  // An extension to free days works and creates a new signed contract version.
  const ext = await k.post(`/api/jobs/${a.id}/schedule-changes`, { start: H.day(10), end: H.day(13), reason: 'Extra dag nodig' });
  assert.equal((await client.post(`/api/schedule-changes/${ext.body.id}/respond`, { accept: true })).status, 200);
  const job = (await client.get(`/api/jobs/${a.id}`)).body;
  assert.equal(job.end_date, H.day(13));
  const versions = await db.query('SELECT version FROM contract_versions v JOIN contracts c ON c.id = v.contract_id WHERE c.job_id = $1 ORDER BY version', [a.id]);
  assert.deepEqual(versions.rows.map((r) => r.version), [1, 2]);
});

test('cancellation by agreement releases the crew and returns the job to the map', async () => {
  const { client, k, crew } = await pair();
  await crewSize(k, crew, 2);
  const job = await H.publishedJob(client);
  await H.bookedDeal(client, k, job, { people: 2 });
  assert.equal((await k.get(`/api/crews/${crew}/availability?start=${H.day(10)}&end=${H.day(12)}`)).body.free, 0);
  const r = await client.post(`/api/jobs/${job.id}/cancellation`, { reason: 'Project uitgesteld' });
  assert.equal(r.status, 200);
  assert.equal((await client.post(`/api/cancellations/${r.body.id}/respond`, { accept: true })).status, 403, 'requester cannot accept own request');
  assert.equal((await k.post(`/api/cancellations/${r.body.id}/respond`, { accept: true })).status, 200);
  assert.equal((await k.get(`/api/crews/${crew}/availability?start=${H.day(10)}&end=${H.day(12)}`)).body.free, 2);
  assert.equal((await client.get(`/api/jobs/${job.id}`)).body.status, 'published');
});

test('dates must be valid and in the future', async () => {
  const { client } = await pair();
  // Drafts may be incomplete; the checks run when the job is published.
  const bad = await client.post('/api/jobs', H.jobBody({ startDate: H.day(5), endDate: H.day(3) }));
  assert.equal((await client.post(`/api/jobs/${bad.body.id}/publish`)).body.error, 'dates.invalid');
  const past = await client.post('/api/jobs', H.jobBody({ startDate: H.day(-2), endDate: H.day(1) }));
  assert.equal((await client.post(`/api/jobs/${past.body.id}/publish`)).body.error, 'job.start_in_past');
});
