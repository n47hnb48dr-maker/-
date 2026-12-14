'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { str, int, date, uuid, bool, obj, idParam, today, addDays } = require('../lib/http');
const { requireCompany } = require('../lib/permissions');
const { setStatus, loadJob, OPEN, event } = require('../lib/jobs');
const { feePctFor, taxRule, computeQuote, splitSchedule } = require('../lib/money');
const { availability } = require('../lib/booking');
const { getSetting } = require('../lib/settings');
const { createContract } = require('../lib/contracts');

const cents = int(0, 1e11);
const QUOTE = {
  crewId: uuid, labourCents: cents, materialsCents: cents, transportCents: cents, equipmentCents: cents, extrasCents: cents,
  taxCode: str(20), taxConfirmed: bool, validUntil: date, startDate: date, endDate: date, people: int(1, 999), paymentTerms: str(1000),
  paymentSchedule: { type: 'array', maxItems: 6, items: obj({ kind: { type: 'string', enum: ['deposit', 'milestone', 'final'] }, pct: { type: 'number', exclusiveMinimum: 0, maximum: 100 }, label: str(60), due: { type: 'string', enum: ['on_booking', 'on_start', 'on_progress', 'on_acceptance'] } }, ['kind', 'pct']) },
  note: str(2000),
};

module.exports = async function routes(app) {
  const { db } = app;

  async function writeVersion(c, { offer, job, prev, b, authorCompany, userId }) {
    const merged = {
      labour: b.labourCents ?? prev?.labour_cents ?? 0, materials: b.materialsCents ?? prev?.materials_cents ?? 0, transport: b.transportCents ?? prev?.transport_cents ?? 0,
      equipment: b.equipmentCents ?? prev?.equipment_cents ?? 0, extras: b.extrasCents ?? prev?.extras_cents ?? 0,
    };
    const taxCode = b.taxCode ?? prev?.tax_code;
    if (!taxCode) fail('validation');
    const rule = await taxRule(c, taxCode);
    // The 9% rate and the reverse charge only apply under conditions: the author must confirm them.
    if (rule.needs_confirmation && !b.taxConfirmed && taxCode !== prev?.tax_code) fail('tax.confirmation_required', 400, { code: taxCode, reason: rule.needs_confirmation });
    const feePct = await feePctFor(c, offer.company_id);
    const q = computeQuote(merged, rule, feePct);
    const start = b.startDate ?? prev?.start_date ?? job.start_date, end = b.endDate ?? prev?.end_date ?? job.end_date;
    if (!start || !end || end < start) fail('dates.invalid');
    if (start < today()) fail('job.start_in_past');
    const minDays = Number(await getSetting(c, 'offer_min_valid_days', 3));
    const validUntil = b.validUntil ?? (prev && prev.valid_until >= today() ? prev.valid_until : addDays(today(), 14));
    if (validUntil < today() || (!prev && validUntil < addDays(today(), minDays))) fail('offer.valid_until_too_short', 400, { days: minDays });
    const schedule = b.paymentSchedule ?? prev?.payment_schedule ?? [{ kind: 'final', pct: 100 }];
    splitSchedule(q.total, schedule); // validates the 100% sum
    const people = b.people ?? prev?.people ?? job.people_needed;
    const version = (prev?.version || 0) + 1;
    return (await c.query(`INSERT INTO offer_versions(offer_id, version, author_company_id, author_user, labour_cents, materials_cents, transport_cents, equipment_cents, extras_cents,
        tax_code, vat_rate, reverse_charge, net_cents, vat_cents, total_cents, fee_pct, fee_cents, valid_until, start_date, end_date, people, payment_terms, payment_schedule, note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING *`,
    [offer.id, version, authorCompany, userId, merged.labour, merged.materials, merged.transport, merged.equipment, merged.extras, taxCode, q.rate, q.reverse,
      q.net, q.vat, q.total, q.feePct, q.fee, validUntil, start, end, people, b.paymentTerms ?? prev?.payment_terms ?? null, JSON.stringify(schedule), b.note ?? null])).rows[0];
  }

  app.post('/jobs/:id/offers', { schema: { params: obj({ id: uuid }, ['id']), body: obj(QUOTE, ['crewId', 'labourCents', 'taxCode', 'startDate', 'endDate']) } }, async (req) => {
    const ctx = requireCompany(req, 'offers');
    if (ctx.mode === 'client') fail('company.mode_contractor_required', 403);
    return db.tx(async (c) => {
      const { job } = await loadJob(c, req.params.id, ctx.companyId, { lock: true });
      if (!OPEN.includes(job.status)) fail('job.not_open', 409);
      if (job.company_id === ctx.companyId) fail('offer.own_job', 403);
      const co = (await c.query('SELECT verification_status FROM companies WHERE id = $1', [ctx.companyId])).rows[0];
      if (['blocked', 'rejected'].includes(co.verification_status)) fail('company.blocked', 403);
      if ((await getSetting(c, 'require_verified_for_offers', false)) === true && co.verification_status !== 'verified') fail('company.verification_required', 403);
      const crew = (await c.query('SELECT id FROM crews WHERE id = $1 AND company_id = $2 AND active', [req.body.crewId, ctx.companyId])).rows[0];
      if (!crew) fail('crew.not_found', 404);
      const people = req.body.people ?? job.people_needed;
      const av = await availability(c, crew.id, req.body.startDate, req.body.endDate);
      if (av.free < people) fail('booking.conflict', 409, { free: av.free, needed: people });
      let offer = (await c.query('SELECT * FROM offers WHERE job_id = $1 AND company_id = $2 FOR UPDATE', [job.id, ctx.companyId])).rows[0];
      let prev = null;
      if (offer) {
        if (['submitted', 'countered', 'accepted'].includes(offer.status)) fail('offer.exists', 409);
        prev = (await c.query('SELECT * FROM offer_versions WHERE offer_id = $1 ORDER BY version DESC LIMIT 1', [offer.id])).rows[0];
        await c.query(`UPDATE offers SET status = 'submitted', crew_id = $2, updated_at = now() WHERE id = $1`, [offer.id, crew.id]);
      } else {
        offer = (await c.query(`INSERT INTO offers(job_id, company_id, crew_id) VALUES ($1,$2,$3) RETURNING *`, [job.id, ctx.companyId, crew.id])).rows[0];
      }
      const v = await writeVersion(c, { offer, job, prev, b: req.body, authorCompany: ctx.companyId, userId: req.user.id });
      await c.query('UPDATE offers SET current_version = $2, contractor_agreed_version = $2, client_agreed_version = NULL WHERE id = $1', [offer.id, v.version]);
      if (job.status === 'published') await setStatus(c, job, 'offers_received', { user: req.user.id, company: ctx.companyId, kind: 'offer' });
      else await event(c, job, 'offer', { user: req.user.id, company: ctx.companyId });
      const name = (await c.query('SELECT trade_name FROM companies WHERE id = $1', [ctx.companyId])).rows[0].trade_name;
      await notify(c, { company: job.company_id, perm: 'jobs' }, 'offer_received', { jobId: job.id, job: job.title, company: name });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'offer.submitted', entity: 'offer', id: offer.id, data: { version: v.version, total: v.total_cents } });
      return { ...offer, version: v };
    });
  });

  // Comparison view for the client / own offer for a contractor.
  app.get('/jobs/:id/offers', idParam, async (req) => {
    const ctx = requireCompany(req);
    const job = await db.one(db, 'SELECT company_id FROM jobs WHERE id = $1', [req.params.id]);
    if (!job) fail('job.not_found', 404);
    const filter = job.company_id === ctx.companyId ? '' : 'AND o.company_id = $2';
    const params = filter ? [req.params.id, ctx.companyId] : [req.params.id];
    return db.many(db, `SELECT o.id, o.status, o.company_id, o.current_version, o.client_agreed_version, o.contractor_agreed_version, o.created_at,
        c.trade_name, c.city, c.verification_status, c.since_year,
        (SELECT round(avg(overall),2) FROM reviews WHERE target_company_id = c.id AND status = 'published') AS rating,
        (SELECT count(*) FROM reviews WHERE target_company_id = c.id AND status = 'published') AS review_count,
        (SELECT count(*) FROM jobs WHERE contractor_company_id = c.id AND status IN ('paid','warranty','closed')) AS completed,
        to_jsonb(v) AS current
      FROM offers o JOIN companies c ON c.id = o.company_id JOIN offer_versions v ON v.offer_id = o.id AND v.version = o.current_version
      WHERE o.job_id = $1 ${filter} ORDER BY (o.status IN ('submitted','countered','accepted')) DESC, v.total_cents`, params);
  });

  async function loadOffer(c, id, companyId, lock) {
    const o = (await c.query(`SELECT * FROM offers WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
    if (!o) fail('offer.not_found', 404);
    const job = (await c.query(`SELECT * FROM jobs WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [o.job_id])).rows[0];
    const side = job.company_id === companyId ? 'client' : o.company_id === companyId ? 'contractor' : null;
    if (!side) fail('offer.not_found', 404);
    return { o, job, side };
  }

  // Full history of the quote (all versions, both parties).
  app.get('/offers/:id', idParam, async (req) => {
    const ctx = requireCompany(req);
    const { o, side } = await loadOffer(db, req.params.id, ctx.companyId);
    const versions = await db.many(db, `SELECT v.*, c.trade_name AS author_name FROM offer_versions v JOIN companies c ON c.id = v.author_company_id WHERE offer_id = $1 ORDER BY version`, [o.id]);
    return { ...o, side, versions };
  });

  // Counter-proposal (price negotiation) by either party.
  app.post('/offers/:id/versions', { schema: { params: obj({ id: uuid }, ['id']), body: obj(QUOTE) } }, async (req) => {
    const ctx = requireCompany(req);
    return db.tx(async (c) => {
      const { o, job, side } = await loadOffer(c, req.params.id, ctx.companyId, true);
      if (!req.user || !ctx.perms.includes(side === 'client' ? 'jobs' : 'offers')) fail('auth.forbidden', 403);
      if (!['submitted', 'countered'].includes(o.status) || !OPEN.includes(job.status)) fail('offer.closed', 409);
      if (side === 'client' && (req.body.crewId || req.body.people)) fail('validation');
      const prev = (await c.query('SELECT * FROM offer_versions WHERE offer_id = $1 AND version = $2', [o.id, o.current_version])).rows[0];
      const v = await writeVersion(c, { offer: o, job, prev, b: req.body, authorCompany: ctx.companyId, userId: req.user.id });
      await c.query(`UPDATE offers SET status = 'countered', current_version = $2, client_agreed_version = $3, contractor_agreed_version = $4, updated_at = now() WHERE id = $1`,
        [o.id, v.version, side === 'client' ? v.version : null, side === 'contractor' ? v.version : null]);
      await notify(c, side === 'client' ? { company: o.company_id, perm: 'offers' } : { company: job.company_id, perm: 'jobs' }, 'offer_countered', { jobId: job.id, job: job.title });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'offer.countered', entity: 'offer', id: o.id, data: { version: v.version, total: v.total_cents } });
      return v;
    });
  });

  // Agreement to the current version. When both parties agree on the same version the
  // contractor is selected and the subcontracting agreement is generated.
  app.post('/offers/:id/agree', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ version: int(1, 1000) }, ['version']) } }, async (req) => {
    const ctx = requireCompany(req);
    return db.tx(async (c) => {
      const { o, job, side } = await loadOffer(c, req.params.id, ctx.companyId, true);
      if (!ctx.perms.includes(side === 'client' ? 'jobs' : 'offers')) fail('auth.forbidden', 403);
      if (!['submitted', 'countered'].includes(o.status) || !OPEN.includes(job.status)) fail('offer.closed', 409);
      if (req.body.version !== o.current_version) fail('offer.version_outdated', 409);
      const v = (await c.query('SELECT * FROM offer_versions WHERE offer_id = $1 AND version = $2', [o.id, o.current_version])).rows[0];
      if (v.valid_until < today()) fail('offer.expired', 409);
      const col = side === 'client' ? 'client_agreed_version' : 'contractor_agreed_version';
      await c.query(`UPDATE offers SET ${col} = $2, updated_at = now() WHERE id = $1`, [o.id, v.version]);
      o[col] = v.version;
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'offer.agreed', entity: 'offer', id: o.id, data: { version: v.version, side } });
      if (o.client_agreed_version !== v.version || o.contractor_agreed_version !== v.version) {
        await notify(c, side === 'client' ? { company: o.company_id, perm: 'offers' } : { company: job.company_id, perm: 'jobs' }, 'offer_agreed', { jobId: job.id, job: job.title });
        return { ok: true, waitingFor: side === 'client' ? 'contractor' : 'client' };
      }
      // Both parties agree on the final terms.
      await c.query(`UPDATE offers SET status = 'accepted', updated_at = now() WHERE id = $1`, [o.id]);
      const others = (await c.query(`UPDATE offers SET status = 'declined', updated_at = now() WHERE job_id = $1 AND id <> $2 AND status IN ('submitted','countered') RETURNING company_id`, [job.id, o.id])).rows;
      await c.query('UPDATE jobs SET contractor_company_id = $2, accepted_offer_id = $3, start_date = $4, end_date = $5, people_needed = $6 WHERE id = $1',
        [job.id, o.company_id, o.id, v.start_date, v.end_date, v.people]);
      Object.assign(job, { contractor_company_id: o.company_id, accepted_offer_id: o.id, start_date: v.start_date, end_date: v.end_date, people_needed: v.people });
      await setStatus(c, job, 'contractor_selected', { user: req.user.id, company: ctx.companyId, data: { offer: o.id, version: v.version }, ip: req.ipHash });
      const { contract } = await createContract(c, { job, offer: o, version: v });
      for (const x of others) await notify(c, { company: x.company_id, perm: 'offers' }, 'offer_declined', { jobId: job.id, job: job.title });
      await notify(c, { company: o.company_id, perm: 'offers' }, 'contractor_selected', { jobId: job.id, job: job.title });
      await notify(c, { company: job.company_id, perm: 'sign' }, 'contract_ready', { jobId: job.id, job: job.title });
      await notify(c, { company: o.company_id, perm: 'sign' }, 'contract_ready', { jobId: job.id, job: job.title });
      return { ok: true, accepted: true, contractId: contract.id };
    });
  });

  app.post('/offers/:id/withdraw', idParam, async (req) => {
    const ctx = requireCompany(req, 'offers');
    return db.tx(async (c) => {
      const { o, job, side } = await loadOffer(c, req.params.id, ctx.companyId, true);
      if (side !== 'contractor' || !['submitted', 'countered'].includes(o.status)) fail('offer.closed', 409);
      await c.query(`UPDATE offers SET status = 'withdrawn', updated_at = now() WHERE id = $1`, [o.id]);
      await event(c, job, 'offer_withdrawn', { user: req.user.id, company: ctx.companyId });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'offer.withdrawn', entity: 'offer', id: o.id });
      return { ok: true };
    });
  });

  app.post('/offers/:id/decline', idParam, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    return db.tx(async (c) => {
      const { o, job, side } = await loadOffer(c, req.params.id, ctx.companyId, true);
      if (side !== 'client' || !['submitted', 'countered'].includes(o.status)) fail('offer.closed', 409);
      await c.query(`UPDATE offers SET status = 'declined', updated_at = now() WHERE id = $1`, [o.id]);
      await notify(c, { company: o.company_id, perm: 'offers' }, 'offer_declined', { jobId: job.id, job: job.title });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'offer.declined', entity: 'offer', id: o.id });
      return { ok: true };
    });
  });
};
