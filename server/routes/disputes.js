'use strict';
// Disputes and warranty claims. Staff can mediate and propose, but money only moves when both
// parties agree to a proposal (contractual basis) and the payment provider confirms the refund.
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { str, int, uuid, obj, idParam, today, readUpload } = require('../lib/http');
const { requireCompany, staffPerms } = require('../lib/permissions');
const { saveDocument } = require('../lib/storage');
const { refundByAgreement } = require('./payments');

const DISPUTABLE = ['booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted', 'paid', 'warranty'];

module.exports = async function routes(app) {
  const { db, config } = app;

  async function load(c, req, id, lock = false) {
    const d = (await c.query(`SELECT d.*, j.title, j.company_id AS client_id, j.contractor_company_id AS contractor_id FROM disputes d JOIN jobs j ON j.id = d.job_id WHERE d.id = $1 ${lock ? 'FOR UPDATE OF d' : ''}`, [id])).rows[0];
    if (!d) fail('dispute.not_found', 404);
    const mine = req.memberships?.map((m) => m.company_id) || [];
    const wanted = req.headers['x-company-id'];
    const company = wanted && mine.includes(wanted) ? wanted : mine.find((x) => [d.client_id, d.contractor_id].includes(x));
    if (company && [d.client_id, d.contractor_id].includes(company)) return { d, side: company === d.client_id ? 'client' : 'contractor', company };
    const perms = req.user ? staffPerms(req.user) : [];
    if (perms.includes('disputes') && (!config.requireStaff2fa || (req.user.totp_enabled && req.session.mfa_passed))) return { d, side: 'staff', company: null };
    fail('dispute.not_found', 404);
  }
  const tell = async (c, d, type, except) => {
    for (const co of [d.client_id, d.contractor_id]) if (co !== except) await notify(c, { company: co }, type, { jobId: d.job_id, job: d.title, dispute: d.id });
  };

  app.post('/jobs/:id/disputes', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ kind: { type: 'string', enum: ['dispute', 'warranty'] }, reason: str(4000, { minLength: 10 }) }, ['kind', 'reason']) } }, async (req) => {
    const ctx = requireCompany(req);
    return db.tx(async (c) => {
      const job = (await c.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!job || ![job.company_id, job.contractor_company_id].includes(ctx.companyId)) fail('job.not_found', 404);
      if (req.body.kind === 'warranty') {
        if (job.company_id !== ctx.companyId) fail('auth.forbidden', 403);
        if (!['paid', 'warranty'].includes(job.status) || !job.warranty_until || job.warranty_until < today()) fail('warranty.expired', 409);
      } else if (!DISPUTABLE.includes(job.status)) fail('dispute.not_allowed', 409);
      const open = (await c.query(`SELECT 1 FROM disputes WHERE job_id = $1 AND kind = $2 AND status NOT IN ('resolved','closed')`, [job.id, req.body.kind])).rows.length;
      if (open) fail('dispute.already_open', 409);
      const d = (await c.query(`INSERT INTO disputes(job_id, kind, opened_by_company, opened_by_user, reason) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [job.id, req.body.kind, ctx.companyId, req.user.id, req.body.reason])).rows[0];
      await c.query(`INSERT INTO dispute_entries(dispute_id, author_user, author_company, kind, body) VALUES ($1,$2,$3,'message',$4)`, [d.id, req.user.id, ctx.companyId, req.body.reason]);
      const other = job.company_id === ctx.companyId ? job.contractor_company_id : job.company_id;
      await notify(c, { company: other }, req.body.kind === 'warranty' ? 'warranty_claim' : 'dispute_opened', { jobId: job.id, job: job.title, dispute: d.id });
      await notify(c, { staff: 'disputes' }, 'staff_dispute', { jobId: job.id, job: job.title, dispute: d.id });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: `${req.body.kind}.opened`, entity: 'dispute', id: d.id });
      return d;
    });
  });

  app.get('/disputes', async (req) => {
    const ctx = requireCompany(req);
    return db.many(db, `SELECT d.id, d.kind, d.status, d.reason, d.created_at, d.updated_at, j.id AS job_id, j.title, j.number FROM disputes d JOIN jobs j ON j.id = d.job_id
      WHERE j.company_id = $1 OR j.contractor_company_id = $1 ORDER BY d.updated_at DESC`, [ctx.companyId]);
  });

  app.get('/disputes/:id', idParam, async (req) => {
    const { d, side } = await load(db, req, req.params.id);
    const entries = await db.many(db, `SELECT e.id, e.kind, e.body, e.document_id, e.staff, e.created_at, e.author_company, u.name AS author FROM dispute_entries e LEFT JOIN users u ON u.id = e.author_user WHERE e.dispute_id = $1 ORDER BY e.created_at`, [d.id]);
    const proposals = await db.many(db, 'SELECT * FROM dispute_proposals WHERE dispute_id = $1 ORDER BY created_at', [d.id]);
    const paid = await db.one(db, `SELECT coalesce(sum(amount_cents - refunded_cents),0) AS refundable FROM payments WHERE job_id = $1 AND status IN ('paid','partially_refunded')`, [d.job_id]);
    const refunds = await db.many(db, 'SELECT r.id, r.amount_cents, r.status, r.created_at FROM refunds r WHERE r.dispute_id = $1', [d.id]);
    return { ...d, side, entries, proposals, refundable_cents: Number(paid.refundable), refunds };
  });

  app.post('/disputes/:id/messages', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ body: str(4000, { minLength: 1 }) }, ['body']) } }, async (req) => db.tx(async (c) => {
    const { d, side, company } = await load(c, req, req.params.id, true);
    if (['resolved', 'closed'].includes(d.status)) fail('dispute.closed', 409);
    await c.query(`INSERT INTO dispute_entries(dispute_id, author_user, author_company, staff, kind, body) VALUES ($1,$2,$3,$4,'message',$5)`, [d.id, req.user.id, company, side === 'staff', req.body.body]);
    await c.query('UPDATE disputes SET updated_at = now() WHERE id = $1', [d.id]);
    await tell(c, d, 'dispute_update', company);
    if (side !== 'staff' && d.assigned_to) await notify(c, { users: [d.assigned_to] }, 'dispute_update', { jobId: d.job_id, job: d.title, dispute: d.id });
    return { ok: true };
  }));

  app.post('/disputes/:id/evidence', idParam, async (req) => {
    const { file, fields } = await readUpload(req);
    return db.tx(async (c) => {
      const { d, side, company } = await load(c, req, req.params.id, true);
      if (side === 'staff') fail('auth.forbidden', 403);
      if (['resolved', 'closed'].includes(d.status)) fail('dispute.closed', 409);
      const doc = await saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'evidence', companyId: company, userId: req.user.id, jobId: d.job_id, visibility: 'deal', retentionDays: 2555 });
      await c.query(`INSERT INTO dispute_entries(dispute_id, author_user, author_company, kind, body, document_id) VALUES ($1,$2,$3,'evidence',$4,$5)`, [d.id, req.user.id, company, fields.caption || null, doc.id]);
      await c.query('UPDATE disputes SET updated_at = now() WHERE id = $1', [d.id]);
      await tell(c, d, 'dispute_update', company);
      return { ok: true, documentId: doc.id };
    });
  });

  app.post('/disputes/:id/proposals', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ refundCents: int(0, 1e11), remedy: str(2000, { minLength: 5 }) }, ['refundCents', 'remedy']) } }, async (req) => db.tx(async (c) => {
    const { d, side, company } = await load(c, req, req.params.id, true);
    if (['resolved', 'closed'].includes(d.status)) fail('dispute.closed', 409);
    const refundable = Number((await c.query(`SELECT coalesce(sum(amount_cents - refunded_cents),0) AS s FROM payments WHERE job_id = $1 AND status IN ('paid','partially_refunded')`, [d.job_id])).rows[0].s);
    if (req.body.refundCents > refundable) fail('refund.too_large', 400, { max: refundable });
    await c.query(`UPDATE dispute_proposals SET status = 'superseded' WHERE dispute_id = $1 AND status = 'open'`, [d.id]);
    const p = (await c.query(`INSERT INTO dispute_proposals(dispute_id, proposed_by_company, proposed_by_staff, refund_cents, remedy, client_agreed_at, contractor_agreed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [d.id, company, side === 'staff' ? req.user.id : null, req.body.refundCents, req.body.remedy,
      side === 'client' ? new Date() : null, side === 'contractor' ? new Date() : null])).rows[0];
    await c.query(`INSERT INTO dispute_entries(dispute_id, author_user, author_company, staff, kind, body) VALUES ($1,$2,$3,$4,'proposal',$5)`, [d.id, req.user.id, company, side === 'staff', `${(req.body.refundCents / 100).toFixed(2)} EUR · ${req.body.remedy}`]);
    await c.query(`UPDATE disputes SET status = 'proposal', updated_at = now() WHERE id = $1`, [d.id]);
    await tell(c, d, 'dispute_update', company);
    await audit(c, { user: req.user.id, company, staff: side === 'staff', action: 'dispute.proposal', entity: 'dispute', id: d.id, data: { refund: req.body.refundCents } });
    return p;
  }));

  app.post('/proposals/:id/respond', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ agree: { type: 'boolean' } }, ['agree']) } }, async (req) => {
    const ctx = requireCompany(req, 'sign');
    return db.tx(async (c) => {
      const p = (await c.query('SELECT * FROM dispute_proposals WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!p || p.status !== 'open') fail('not_found', 404);
      const { d, side } = await load(c, req, p.dispute_id, true);
      if (!['client', 'contractor'].includes(side)) fail('auth.forbidden', 403);
      if (!req.body.agree) {
        await c.query(`UPDATE dispute_proposals SET status = 'rejected' WHERE id = $1`, [p.id]);
        await c.query(`UPDATE disputes SET status = 'in_review', updated_at = now() WHERE id = $1`, [d.id]);
        await tell(c, d, 'dispute_update', ctx.companyId);
        return { ok: true };
      }
      const col = side === 'client' ? 'client_agreed_at' : 'contractor_agreed_at';
      const upd = (await c.query(`UPDATE dispute_proposals SET ${col} = coalesce(${col}, now()) WHERE id = $1 RETURNING *`, [p.id])).rows[0];
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'dispute.proposal_agreed', entity: 'dispute', id: d.id, data: { proposal: p.id } });
      if (upd.client_agreed_at && upd.contractor_agreed_at) {
        await c.query(`UPDATE dispute_proposals SET status = 'agreed' WHERE id = $1`, [p.id]);
        await c.query(`UPDATE disputes SET status = 'resolved', resolution = $2, updated_at = now() WHERE id = $1`, [d.id, p.remedy]);
        await c.query(`INSERT INTO dispute_entries(dispute_id, author_user, author_company, kind, body) VALUES ($1,$2,$3,'decision',$4)`, [d.id, req.user.id, ctx.companyId, p.remedy]);
        if (p.refund_cents > 0) await refundByAgreement(c, { jobId: d.job_id, amount: p.refund_cents, reason: `Geschil ${d.id.slice(0, 8)}: ${p.remedy}`.slice(0, 140), basis: 'dispute_agreement', userId: req.user.id, disputeId: d.id });
        await notify(c, { staff: 'disputes' }, 'staff_dispute', { jobId: d.job_id, job: d.title, dispute: d.id });
      }
      await tell(c, d, 'dispute_update', ctx.companyId);
      return { ok: true, resolved: !!(upd.client_agreed_at && upd.contractor_agreed_at) };
    });
  });
};
