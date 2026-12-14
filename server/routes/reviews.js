'use strict';
// Reviews only from parties of a completed deal whose payment was confirmed by the payment
// provider; one review per company per deal; related companies cannot review each other.
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { str, int, uuid, obj, idParam, readUpload } = require('../lib/http');
const { requireCompany } = require('../lib/permissions');
const { saveDocument } = require('../lib/storage');

const score = int(1, 5);

module.exports = async function routes(app) {
  const { db } = app;

  app.post('/reviews/photos', async (req) => {
    const ctx = requireCompany(req);
    const { file } = await readUpload(req);
    return db.tx((c) => saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'review', companyId: ctx.companyId, userId: req.user.id, visibility: 'public' }));
  });

  app.post('/jobs/:id/reviews', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ quality: score, timeliness: score, communication: score, paymentReliability: score, text: str(2000, { minLength: 10 }), photoIds: { type: 'array', items: uuid, maxItems: 6 } }, ['communication', 'text']) } }, async (req) => {
    const ctx = requireCompany(req);
    const b = req.body;
    return db.tx(async (c) => {
      const job = (await c.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!job) fail('job.not_found', 404);
      const side = job.company_id === ctx.companyId ? 'client' : job.contractor_company_id === ctx.companyId ? 'contractor' : null;
      if (!side) fail('review.not_party', 403);
      if (!['paid', 'warranty', 'closed'].includes(job.status)) fail('review.deal_not_completed', 409);
      const confirmed = (await c.query(`SELECT 1 FROM payments WHERE job_id = $1 AND status IN ('paid','partially_refunded','refunded') AND provider_ref IS NOT NULL LIMIT 1`, [job.id])).rows.length;
      if (!confirmed) fail('review.deal_not_completed', 409);
      const target = side === 'client' ? job.contractor_company_id : job.company_id;
      // Anti-manipulation: no reviews between companies that share a member or a KVK number.
      const related = (await c.query(`SELECT 1 FROM company_members a JOIN company_members b ON a.user_id = b.user_id WHERE a.company_id = $1 AND b.company_id = $2
        UNION SELECT 1 FROM companies x JOIN companies y ON x.kvk = y.kvk WHERE x.id = $1 AND y.id = $2`, [ctx.companyId, target])).rows.length;
      if (related) fail('review.related_parties', 403);
      // Velocity limit: at most 10 reviews per company per day.
      const today = Number((await c.query(`SELECT count(*) AS n FROM reviews WHERE author_company_id = $1 AND created_at > now() - interval '1 day'`, [ctx.companyId])).rows[0].n);
      if (today >= 10) fail('rate_limited', 429);
      if (side === 'client' && (!b.quality || !b.timeliness)) fail('validation');
      if (side === 'contractor' && !b.paymentReliability) fail('validation');
      const parts = side === 'client' ? [b.quality, b.timeliness, b.communication] : [b.communication, b.paymentReliability, ...(b.timeliness ? [b.timeliness] : [])];
      const overall = Math.round((parts.reduce((a, x) => a + x, 0) / parts.length) * 100) / 100;
      const photos = b.photoIds || [];
      if (photos.length) {
        const n = (await c.query(`SELECT count(*) AS n FROM documents WHERE id = ANY($1) AND company_id = $2 AND purpose = 'review'`, [photos, ctx.companyId])).rows[0].n;
        if (Number(n) !== photos.length) fail('document.not_found', 404);
        await c.query('UPDATE documents SET job_id = $2 WHERE id = ANY($1)', [photos, job.id]);
      }
      const r = (await c.query(`INSERT INTO reviews(job_id, author_company_id, author_user, target_company_id, quality, timeliness, communication, payment_reliability, overall, text, photo_ids)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [job.id, ctx.companyId, req.user.id, target, side === 'client' ? b.quality : null, b.timeliness || null, b.communication, side === 'contractor' ? b.paymentReliability : null, overall, b.text.trim(), photos])).rows[0];
      await notify(c, { company: target }, 'review_received', { jobId: job.id, job: job.title });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'review.created', entity: 'review', id: r.id });
      return r;
    });
  });

  app.post('/reviews/:id/reply', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ text: str(2000, { minLength: 2 }) }, ['text']) } }, async (req) => {
    const ctx = requireCompany(req);
    return db.tx(async (c) => {
      const r = (await c.query('SELECT r.*, j.title FROM reviews r JOIN jobs j ON j.id = r.job_id WHERE r.id = $1 FOR UPDATE OF r', [req.params.id])).rows[0];
      if (!r || r.target_company_id !== ctx.companyId) fail('not_found', 404);
      if (r.reply_text) fail('review.already_replied', 409);
      await c.query('UPDATE reviews SET reply_text = $2, reply_at = now() WHERE id = $1', [r.id, req.body.text.trim()]);
      await notify(c, { company: r.author_company_id }, 'review_reply', { jobId: r.job_id, job: r.title });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'review.replied', entity: 'review', id: r.id });
      return { ok: true };
    });
  });

  app.post('/reviews/:id/appeal', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ reason: str(2000, { minLength: 10 }) }, ['reason']) } }, async (req) => {
    const ctx = requireCompany(req);
    return db.tx(async (c) => {
      const r = (await c.query('SELECT * FROM reviews WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!r || r.target_company_id !== ctx.companyId) fail('not_found', 404);
      const open = (await c.query(`SELECT 1 FROM review_appeals WHERE review_id = $1 AND status = 'open'`, [r.id])).rows.length;
      if (open) fail('review.appeal_open', 409);
      await c.query('INSERT INTO review_appeals(review_id, company_id, reason) VALUES ($1,$2,$3)', [r.id, ctx.companyId, req.body.reason]);
      await notify(c, { staff: 'reviews' }, 'staff_report', {});
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'review.appealed', entity: 'review', id: r.id });
      return { ok: true };
    });
  });

  app.get('/companies/:id/reviews/pending', idParam, async (req) => {
    const ctx = requireCompany(req);
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    return db.many(db, `SELECT j.id, j.title, j.number, CASE WHEN j.company_id = $1 THEN j.contractor_company_id ELSE j.company_id END AS target
      FROM jobs j WHERE (j.company_id = $1 OR j.contractor_company_id = $1) AND j.status IN ('paid','warranty','closed')
        AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.job_id = j.id AND r.author_company_id = $1)`, [ctx.companyId]);
  });
};
