'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { sha256 } = require('../lib/crypto');
const { canon } = require('../lib/audit');
const { str, int, date, uuid, bool, obj, idParam, today, addDays, readUpload } = require('../lib/http');
const { requireCompany } = require('../lib/permissions');
const { setStatus, loadJob, notifyOther, event } = require('../lib/jobs');
const { reserve } = require('../lib/booking');
const { taxRule, feeWithVat, pct } = require('../lib/money');
const { amend, currentContract } = require('../lib/contracts');
const { saveDocument } = require('../lib/storage');
const { getSetting } = require('../lib/settings');

const CHECKLIST = ['surfaces_prepared', 'even_coverage', 'colour_as_agreed', 'clean_edges', 'no_drips', 'site_clean', 'protection_removed', 'agreed_scope_complete'];

module.exports = async function routes(app) {
  const { db } = app;
  const ctxFor = (req, perm) => requireCompany(req, perm);

  async function withJob(req, perm, wanted, fn) {
    const ctx = ctxFor(req, perm);
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId, { lock: true });
      if (!side || (wanted && side !== wanted)) fail('auth.forbidden', 403);
      return fn(c, job, side, ctx);
    });
  }

  // Upload a photo for a report (before / progress / after). Returns the document id.
  app.post('/jobs/:id/photos', idParam, async (req) => {
    const ctx = ctxFor(req, 'crews');
    const { file } = await readUpload(req);
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId);
      if (side !== 'contractor') fail('auth.forbidden', 403);
      const days = Number(await getSetting(c, 'document_retention_days', 2555));
      return saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'progress', companyId: ctx.companyId, userId: req.user.id, jobId: job.id, visibility: 'deal', retentionDays: days });
    });
  });

  app.post('/jobs/:id/start', idParam, async (req) => withJob(req, 'crews', 'contractor', async (c, job, side, ctx) => {
    await setStatus(c, job, 'started', { user: req.user.id, company: ctx.companyId, data: { planned: job.start_date, actual: today() } });
    await notifyOther(c, job, side, 'status_changed', {}, req.user.id);
    return { ok: true };
  }));

  const reportBody = { schema: { params: obj({ id: uuid }, ['id']), body: obj({ kind: { type: 'string', enum: ['before', 'progress', 'after'] }, text: str(3000), documentIds: { type: 'array', items: uuid, maxItems: 20 } }, ['kind']) } };
  app.post('/jobs/:id/reports', reportBody, async (req) => withJob(req, 'crews', 'contractor', async (c, job, side, ctx) => {
    if (!['started', 'in_progress', 'revision_requested', 'booked'].includes(job.status)) fail('job.invalid_transition', 409);
    const docs = req.body.documentIds || [];
    if (docs.length) {
      const n = (await c.query(`SELECT count(*) AS n FROM documents WHERE id = ANY($1) AND job_id = $2 AND company_id = $3`, [docs, job.id, ctx.companyId])).rows[0].n;
      if (Number(n) !== docs.length) fail('document.not_found', 404);
    }
    const r = (await c.query(`INSERT INTO progress_reports(job_id, author_user, kind, text, document_ids) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [job.id, req.user.id, req.body.kind, req.body.text || null, docs])).rows[0];
    if (['started', 'revision_requested'].includes(job.status) && req.body.kind !== 'before') await setStatus(c, job, 'in_progress', { user: req.user.id, company: ctx.companyId });
    await notifyOther(c, job, side, 'progress_report', {}, req.user.id);
    return r;
  }));

  app.post('/jobs/:id/submit', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ text: str(3000), documentIds: { type: 'array', items: uuid, minItems: 1, maxItems: 30 } }, ['documentIds']) } }, async (req) => withJob(req, 'crews', 'contractor', async (c, job, side, ctx) => {
    const n = (await c.query(`SELECT count(*) AS n FROM documents WHERE id = ANY($1) AND job_id = $2 AND company_id = $3`, [req.body.documentIds, job.id, ctx.companyId])).rows[0].n;
    if (Number(n) !== req.body.documentIds.length) fail('document.not_found', 404);
    await c.query(`INSERT INTO progress_reports(job_id, author_user, kind, text, document_ids) VALUES ($1,$2,'delivery',$3,$4)`, [job.id, req.user.id, req.body.text || null, req.body.documentIds]);
    await setStatus(c, job, 'submitted', { user: req.user.id, company: ctx.companyId });
    await notifyOther(c, job, side, 'work_submitted', {}, req.user.id);
    return { ok: true };
  }));

  // Digital acceptance protocol (opleveringsrapport) with quality checklist — immutable.
  app.post('/jobs/:id/review', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ decision: { type: 'string', enum: ['accepted', 'revision'] },
    checklist: { type: 'array', maxItems: 20, items: obj({ item: str(60), ok: bool, note: str(300) }, ['item', 'ok']) }, remarks: str(3000), signerName: str(100, { minLength: 3 }) }, ['decision', 'checklist', 'signerName']) } }, async (req) => withJob(req, 'sign', 'client', async (c, job, side, ctx) => {
    if (job.status !== 'submitted') fail('job.invalid_transition', 409);
    const b = req.body;
    if (b.decision === 'revision' && !b.remarks?.trim()) fail('acceptance.remarks_required');
    const record = { job: job.number, decision: b.decision, checklist: b.checklist, remarks: b.remarks || '', signer: b.signerName, at: new Date().toISOString() };
    const hash = sha256(canon(record));
    await c.query(`INSERT INTO acceptance_protocols(job_id, decision, checklist, remarks, signed_by, signer_name, content_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [job.id, b.decision, JSON.stringify(b.checklist), b.remarks || null, req.user.id, b.signerName, hash]);
    if (b.decision === 'revision') {
      await setStatus(c, job, 'revision_requested', { user: req.user.id, company: ctx.companyId, note: b.remarks });
      await notifyOther(c, job, side, 'revision_requested', {}, req.user.id);
    } else {
      const k = await currentContract(c, job.id);
      const months = k?.content?.warranty?.months ?? 12;
      const until = new Date(); until.setMonth(until.getMonth() + months);
      await c.query('UPDATE jobs SET warranty_until = $2 WHERE id = $1', [job.id, until.toISOString().slice(0, 10)]);
      await setStatus(c, job, 'accepted', { user: req.user.id, company: ctx.companyId, data: { protocol: hash } });
      await c.query(`UPDATE bookings SET status = 'completed' WHERE job_id = $1 AND status = 'active'`, [job.id]);
      await notifyOther(c, job, side, 'work_accepted', {}, req.user.id);
      const due = (await c.query(`SELECT sum(amount_cents) AS s FROM payments WHERE job_id = $1 AND status IN ('due','open','failed','expired','canceled')`, [job.id])).rows[0].s;
      if (Number(due) > 0) await notify(c, { company: job.company_id, perm: 'finance' }, 'payment_due', { jobId: job.id, job: job.title, amount: (Number(due) / 100).toFixed(2) });
      else await require('./payments').completeIfPaid(c, job, req.user.id);
    }
    return { ok: true, hash };
  }));

  // ── Meerwerk (additional work): separate agreement on price and time ──
  app.post('/jobs/:id/change-orders', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ description: str(2000, { minLength: 3 }), netCents: int(1, 1e11), taxCode: str(20), taxConfirmed: bool, extraDays: int(0, 365) }, ['description', 'netCents', 'taxCode']) } }, async (req) => withJob(req, null, null, async (c, job, side, ctx) => {
    if (!ctx.perms.includes(side === 'client' ? 'jobs' : 'offers')) fail('auth.forbidden', 403);
    if (!['booked', 'started', 'in_progress', 'revision_requested', 'submitted'].includes(job.status)) fail('job.invalid_transition', 409);
    const rule = await taxRule(c, req.body.taxCode);
    if (rule.needs_confirmation && !req.body.taxConfirmed) fail('tax.confirmation_required', 400, { code: rule.code, reason: rule.needs_confirmation });
    const k = await currentContract(c, job.id);
    const vat = rule.reverse_charge ? 0 : pct(req.body.netCents, rule.rate_pct);
    const fee = pct(req.body.netCents, k.content.platformFee.pct); // same commission % as fixed in the contract
    const row = (await c.query(`INSERT INTO change_orders(job_id, proposed_by_company, proposed_by_user, description, net_cents, tax_code, vat_cents, total_cents, fee_cents, extra_days)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`, [job.id, ctx.companyId, req.user.id, req.body.description, req.body.netCents, rule.code, vat, req.body.netCents + vat, fee, req.body.extraDays || 0])).rows[0];
    await notifyOther(c, job, side, 'change_order_proposed', { amount: ((req.body.netCents + vat) / 100).toFixed(2) }, req.user.id);
    await audit(c, { user: req.user.id, company: ctx.companyId, action: 'change_order.proposed', entity: 'job', id: job.id, data: { id: row.id, net: row.net_cents } });
    return row;
  }));

  app.post('/change-orders/:id/respond', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ accept: bool }, ['accept']) } }, async (req) => {
    const ctx = requireCompany(req);
    return db.tx(async (c) => {
      const co = (await c.query('SELECT * FROM change_orders WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!co || co.status !== 'proposed') fail('not_found', 404);
      const { job, side } = await loadJob(c, co.job_id, ctx.companyId, { lock: true });
      if (!side || co.proposed_by_company === ctx.companyId) fail('auth.forbidden', 403);
      if (!ctx.perms.includes('sign')) fail('auth.forbidden', 403);
      if (!req.body.accept) {
        await c.query(`UPDATE change_orders SET status = 'rejected', responded_by = $2, responded_at = now() WHERE id = $1`, [co.id, req.user.id]);
        await notifyOther(c, job, side, 'change_order_answered', {}, req.user.id);
        return { ok: true };
      }
      const k = await currentContract(c, job.id);
      let newEnd = job.end_date;
      if (co.extra_days > 0) {
        newEnd = addDays(job.end_date, co.extra_days);
        const b = (await c.query(`SELECT * FROM bookings WHERE job_id = $1 AND status = 'active'`, [job.id])).rows[0];
        if (b) await reserve(c, { crewId: b.crew_id, start: b.start_date, end: newEnd, people: b.people, bookingId: b.id });
        await c.query('UPDATE jobs SET end_date = $2 WHERE id = $1', [job.id, newEnd]);
      }
      const proposer = (await c.query('SELECT name FROM users WHERE id = $1', [co.proposed_by_user])).rows[0];
      const me = (await c.query('SELECT name FROM users WHERE id = $1', [req.user.id])).rows[0];
      const v = await amend(c, k.id, (content) => {
        content.changeOrders.push({ id: co.id, description: co.description, net: co.net_cents, vat: co.vat_cents, total: co.total_cents, taxCode: co.tax_code, extraDays: co.extra_days });
        content.amendments.push({ at: today(), text: `Meerwerk akkoord: ${co.description} (${(co.net_cents / 100).toFixed(2)} EUR excl. btw, +${co.extra_days} dagen)` });
        content.dates.end = newEnd;
      }, 'change_order', [
        { companyId: co.proposed_by_company, userId: co.proposed_by_user, name: proposer?.name || '—' },
        { companyId: ctx.companyId, userId: req.user.id, name: me.name },
      ]);
      await c.query(`UPDATE change_orders SET status = 'accepted', responded_by = $2, responded_at = now(), contract_version = $3 WHERE id = $1`, [co.id, req.user.id, v.version]);
      const fee = await feeWithVat(c, co.fee_cents);
      const seq = (await c.query('SELECT coalesce(max(seq),0) + 1 AS s FROM payments WHERE job_id = $1', [job.id])).rows[0].s;
      await c.query(`INSERT INTO payments(job_id, contract_id, change_order_id, kind, label, amount_cents, fee_cents, due_on, seq) VALUES ($1,$2,$3,'change_order',$4,$5,$6,'on_acceptance',$7)`,
        [job.id, k.id, co.id, co.description.slice(0, 60), co.total_cents, fee.gross, seq]);
      await event(c, job, 'change_order_accepted', { user: req.user.id, company: ctx.companyId, data: { id: co.id, version: v.version } });
      await notifyOther(c, job, side, 'change_order_answered', {}, req.user.id);
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'change_order.accepted', entity: 'job', id: job.id, data: { id: co.id, contractVersion: v.version } });
      return { ok: true, contractVersion: v.version };
    });
  });

  // ── Rescheduling / extension by agreement ──
  app.post('/jobs/:id/schedule-changes', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ start: date, end: date, reason: str(500) }, ['start', 'end']) } }, async (req) => withJob(req, null, null, async (c, job, side, ctx) => {
    if (!ctx.perms.includes(side === 'client' ? 'jobs' : 'crews')) fail('auth.forbidden', 403);
    if (!['booked', 'started', 'in_progress', 'revision_requested'].includes(job.status)) fail('job.invalid_transition', 409);
    if (req.body.end < req.body.start) fail('dates.invalid');
    if (job.status === 'booked' && req.body.start < today()) fail('job.start_in_past');
    await c.query(`UPDATE schedule_changes SET status = 'withdrawn' WHERE job_id = $1 AND status = 'proposed'`, [job.id]);
    const row = (await c.query(`INSERT INTO schedule_changes(job_id, proposed_by_company, proposed_by_user, new_start, new_end, reason) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [job.id, ctx.companyId, req.user.id, req.body.start, req.body.end, req.body.reason || null])).rows[0];
    await notifyOther(c, job, side, 'schedule_proposed', {}, req.user.id);
    return row;
  }));

  app.post('/schedule-changes/:id/respond', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ accept: bool }, ['accept']) } }, async (req) => {
    const ctx = requireCompany(req);
    return db.tx(async (c) => {
      const s = (await c.query('SELECT * FROM schedule_changes WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!s || s.status !== 'proposed') fail('not_found', 404);
      const { job, side } = await loadJob(c, s.job_id, ctx.companyId, { lock: true });
      if (!side || s.proposed_by_company === ctx.companyId || !ctx.perms.includes('sign')) fail('auth.forbidden', 403);
      if (req.body.accept) {
        const b = (await c.query(`SELECT * FROM bookings WHERE job_id = $1 AND status = 'active'`, [job.id])).rows[0];
        if (b) await reserve(c, { crewId: b.crew_id, start: s.new_start, end: s.new_end, people: b.people, bookingId: b.id });
        await c.query('UPDATE jobs SET start_date = $2, end_date = $3 WHERE id = $1', [job.id, s.new_start, s.new_end]);
        const k = await currentContract(c, job.id);
        const proposer = (await c.query('SELECT name FROM users WHERE id = $1', [s.proposed_by_user])).rows[0];
        await amend(c, k.id, (content) => {
          content.dates.start = s.new_start; content.dates.end = s.new_end;
          content.amendments.push({ at: today(), text: `Planning gewijzigd naar ${s.new_start} – ${s.new_end}${s.reason ? ` (${s.reason})` : ''}` });
        }, 'reschedule', [{ companyId: s.proposed_by_company, userId: s.proposed_by_user, name: proposer?.name || '—' }, { companyId: ctx.companyId, userId: req.user.id, name: req.user.name }]);
        await event(c, job, 'rescheduled', { user: req.user.id, company: ctx.companyId, data: { start: s.new_start, end: s.new_end } });
      }
      await c.query(`UPDATE schedule_changes SET status = $2, responded_by = $3, responded_at = now() WHERE id = $1`, [s.id, req.body.accept ? 'accepted' : 'rejected', req.user.id]);
      await notifyOther(c, job, side, 'schedule_answered', {}, req.user.id);
      await audit(c, { user: req.user.id, company: ctx.companyId, action: `schedule.${req.body.accept ? 'accepted' : 'rejected'}`, entity: 'job', id: job.id });
      return { ok: true };
    });
  });

  // ── Cancellation after booking: only by mutual agreement (otherwise: dispute) ──
  app.post('/jobs/:id/cancellation', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ reason: str(500), refundCents: int(0, 1e11) }) } }, async (req) => withJob(req, 'sign', null, async (c, job, side, ctx) => {
    if (job.status !== 'booked') fail('job.cancel_needs_dispute', 409);
    await c.query(`UPDATE cancellation_requests SET status = 'withdrawn' WHERE job_id = $1 AND status = 'proposed'`, [job.id]);
    const paid = Number((await c.query(`SELECT coalesce(sum(amount_cents - refunded_cents),0) AS s FROM payments WHERE job_id = $1 AND status IN ('paid','partially_refunded')`, [job.id])).rows[0].s);
    if ((req.body.refundCents || 0) > paid) fail('refund.too_large', 400, { max: paid });
    const row = (await c.query(`INSERT INTO cancellation_requests(job_id, requested_by_company, requested_by_user, reason, refund_cents) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [job.id, ctx.companyId, req.user.id, req.body.reason || null, req.body.refundCents || 0])).rows[0];
    await notifyOther(c, job, side, 'cancel_requested', {}, req.user.id);
    return row;
  }));

  app.post('/cancellations/:id/respond', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ accept: bool }, ['accept']) } }, async (req) => {
    const ctx = requireCompany(req, 'sign');
    return db.tx(async (c) => {
      const r = (await c.query('SELECT * FROM cancellation_requests WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!r || r.status !== 'proposed') fail('not_found', 404);
      const { job, side } = await loadJob(c, r.job_id, ctx.companyId, { lock: true });
      if (!side || r.requested_by_company === ctx.companyId) fail('auth.forbidden', 403);
      await c.query(`UPDATE cancellation_requests SET status = $2, responded_by = $3, responded_at = now() WHERE id = $1`, [r.id, req.body.accept ? 'accepted' : 'rejected', req.user.id]);
      if (req.body.accept) {
        if (job.status !== 'booked') fail('job.cancel_needs_dispute', 409);
        await c.query(`UPDATE bookings SET status = 'cancelled', cancelled_by = $2, cancel_reason = $3 WHERE job_id = $1 AND status = 'active'`, [job.id, req.user.id, r.reason]);
        await c.query(`UPDATE contracts SET status = 'cancelled' WHERE job_id = $1 AND status = 'signed'`, [job.id]);
        await c.query(`UPDATE payments SET status = 'canceled', updated_at = now() WHERE job_id = $1 AND status IN ('due','open','failed','expired')`, [job.id]);
        await c.query(`UPDATE offers SET status = 'withdrawn' WHERE id = $1`, [job.accepted_offer_id]);
        await c.query('UPDATE jobs SET contractor_company_id = NULL, accepted_offer_id = NULL WHERE id = $1', [job.id]);
        // The object returns to the map (as in the prototype) unless the client cancels it.
        await setStatus(c, job, job.start_date >= today() ? 'published' : 'cancelled', { user: req.user.id, company: ctx.companyId, kind: 'cancelled_by_agreement', note: r.reason });
        if (r.refund_cents > 0) await require('./payments').refundByAgreement(c, { jobId: job.id, amount: r.refund_cents, reason: r.reason || 'Annulering in onderling overleg', basis: 'cancellation', userId: req.user.id });
      }
      const other = side === 'client' ? r.requested_by_company : r.requested_by_company;
      await notify(c, { company: other }, 'cancel_answered', { jobId: job.id, job: job.title });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: `cancellation.${req.body.accept ? 'accepted' : 'rejected'}`, entity: 'job', id: job.id });
      return { ok: true };
    });
  });
};

module.exports.CHECKLIST = CHECKLIST;
