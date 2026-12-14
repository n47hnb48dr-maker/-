'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify, publish, companyUserIds } = require('../lib/notify');
const { str, uuid, obj, idParam, readUpload } = require('../lib/http');
const { requireCompany } = require('../lib/permissions');
const { saveDocument } = require('../lib/storage');
const { getSetting } = require('../lib/settings');
const { OPEN } = require('../lib/jobs');
const realtime = require('../lib/realtime');
const deepl = require('../integrations/deepl');
const texts = require('../../shared/texts');

module.exports = async function routes(app) {
  const { db } = app;

  async function conv(c, id, companyId) {
    const v = (await c.query(`SELECT v.*, j.title, j.number FROM conversations v JOIN jobs j ON j.id = v.job_id WHERE v.id = $1`, [id])).rows[0];
    if (!v || (v.client_company_id !== companyId && v.contractor_company_id !== companyId)) fail('conversation.not_found', 404);
    return v;
  }

  // Real-time stream (Server-Sent Events).
  app.get('/events', async (req, reply) => {
    if (!req.user) fail('auth.required', 401);
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    reply.raw.write('event: ready\ndata: {}\n\n');
    realtime.attach(req.user.id, reply.raw);
  });

  app.get('/conversations', async (req) => {
    const ctx = requireCompany(req, 'chat');
    return db.many(db, `SELECT v.id, v.job_id, j.title, j.number, v.client_company_id, v.contractor_company_id,
        CASE WHEN v.client_company_id = $1 THEN k.trade_name ELSE c.trade_name END AS other_name,
        (SELECT row_to_json(x) FROM (SELECT m.kind, m.body, m.created_at FROM messages m WHERE m.conversation_id = v.id AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 1) x) AS last,
        (SELECT count(*) FROM messages m WHERE m.conversation_id = v.id AND m.sender_company <> $1 AND m.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $2)) AS unread
      FROM conversations v JOIN jobs j ON j.id = v.job_id JOIN companies c ON c.id = v.client_company_id JOIN companies k ON k.id = v.contractor_company_id
      WHERE v.client_company_id = $1 OR v.contractor_company_id = $1 ORDER BY (SELECT max(created_at) FROM messages WHERE conversation_id = v.id) DESC NULLS LAST`, [ctx.companyId, req.user.id]);
  });

  app.post('/jobs/:id/conversations', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ contractorCompanyId: uuid }) } }, async (req) => {
    const ctx = requireCompany(req, 'chat');
    return db.tx(async (c) => {
      const job = (await c.query('SELECT * FROM jobs WHERE id = $1', [req.params.id])).rows[0];
      if (!job || job.status === 'draft') fail('job.not_found', 404);
      let contractor;
      if (job.company_id === ctx.companyId) {
        contractor = req.body?.contractorCompanyId;
        if (!contractor) fail('validation');
        const ok = contractor === job.contractor_company_id
          || (await c.query('SELECT 1 FROM offers WHERE job_id = $1 AND company_id = $2', [job.id, contractor])).rows.length
          || (await c.query('SELECT 1 FROM job_invitations WHERE job_id = $1 AND company_id = $2', [job.id, contractor])).rows.length
          || (await c.query('SELECT 1 FROM conversations WHERE job_id = $1 AND contractor_company_id = $2', [job.id, contractor])).rows.length;
        if (!ok) fail('auth.forbidden', 403);
      } else {
        contractor = ctx.companyId;
        const party = job.contractor_company_id === contractor || (await c.query('SELECT 1 FROM offers WHERE job_id = $1 AND company_id = $2', [job.id, contractor])).rows.length
          || (await c.query('SELECT 1 FROM job_invitations WHERE job_id = $1 AND company_id = $2', [job.id, contractor])).rows.length;
        if (!party && !(OPEN.includes(job.status) && ctx.mode !== 'client')) fail('auth.forbidden', 403);
      }
      const existing = (await c.query('SELECT id FROM conversations WHERE job_id = $1 AND contractor_company_id = $2', [job.id, contractor])).rows[0];
      if (existing) return existing;
      return (await c.query('INSERT INTO conversations(job_id, client_company_id, contractor_company_id) VALUES ($1,$2,$3) RETURNING id', [job.id, job.company_id, contractor])).rows[0];
    });
  });

  app.get('/conversations/:id/messages', { schema: { params: obj({ id: uuid }, ['id']), querystring: obj({ before: str(40) }) } }, async (req) => {
    const ctx = requireCompany(req, 'chat');
    const v = await conv(db, req.params.id, ctx.companyId);
    const p = [v.id, req.user.id];
    let where = '';
    if (req.query.before) { p.push(req.query.before); where = `AND m.created_at < $${p.length}`; }
    const rows = await db.many(db, `SELECT m.id, m.sender_company, m.kind, CASE WHEN m.deleted_at IS NULL THEN m.body END AS body, m.document_id, m.lang, m.created_at, m.deleted_at IS NOT NULL AS deleted,
        u.name AS sender_name, c.trade_name AS sender_company_name,
        EXISTS (SELECT 1 FROM message_reads r JOIN company_members cm ON cm.user_id = r.user_id WHERE r.message_id = m.id AND cm.company_id <> m.sender_company) AS read_by_other,
        (SELECT t.text FROM message_translations t JOIN users me ON me.id = $2 WHERE t.message_id = m.id AND t.lang = me.locale) AS translation
      FROM messages m LEFT JOIN users u ON u.id = m.sender_user JOIN companies c ON c.id = m.sender_company
      WHERE m.conversation_id = $1 ${where} ORDER BY m.created_at DESC LIMIT 100`, p);
    return { conversation: v, messages: rows.reverse(), translationAvailable: deepl.enabled() };
  });

  async function post(c, req, v, ctx, { kind, body, documentId }) {
    const days = Number(await getSetting(c, 'chat_retention_days', 2555));
    const m = (await c.query(`INSERT INTO messages(conversation_id, sender_user, sender_company, kind, body, document_id, lang, retention_until)
      VALUES ($1,$2,$3,$4,$5,$6,$7, current_date + $8::int) RETURNING *`, [v.id, req.user.id, ctx.companyId, kind, body || null, documentId || null, req.user.locale, days])).rows[0];
    await c.query('INSERT INTO message_reads(message_id, user_id) VALUES ($1,$2)', [m.id, req.user.id]);
    const other = v.client_company_id === ctx.companyId ? v.contractor_company_id : v.client_company_id;
    const users = [...await companyUserIds(c, other), ...await companyUserIds(c, ctx.companyId)];
    await publish(c, users, { t: 'message', conversation: v.id, id: m.id });
    // Stored notification (push/e-mail) at most once per 10 minutes per conversation.
    const recent = (await c.query(`SELECT 1 FROM messages WHERE conversation_id = $1 AND sender_company = $2 AND id <> $3 AND created_at > now() - interval '10 minutes' LIMIT 1`, [v.id, ctx.companyId, m.id])).rows.length;
    if (!recent) {
      const name = (await c.query('SELECT trade_name FROM companies WHERE id = $1', [ctx.companyId])).rows[0].trade_name;
      await notify(c, { company: other, perm: 'chat' }, 'new_message', { jobId: v.job_id, job: v.title, company: name, conversation: v.id });
    }
    return m;
  }

  app.post('/conversations/:id/messages', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ body: str(4000, { minLength: 1 }) }, ['body']) } }, async (req) => {
    const ctx = requireCompany(req, 'chat');
    return db.tx(async (c) => post(c, req, await conv(c, req.params.id, ctx.companyId), ctx, { kind: 'text', body: req.body.body.trim() }));
  });

  // Photos, documents and voice messages.
  app.post('/conversations/:id/attachments', idParam, async (req) => {
    const ctx = requireCompany(req, 'chat');
    const { file, fields } = await readUpload(req);
    return db.tx(async (c) => {
      const v = await conv(c, req.params.id, ctx.companyId);
      const days = Number(await getSetting(c, 'chat_retention_days', 2555));
      const d = await saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'chat', companyId: ctx.companyId, userId: req.user.id, jobId: v.job_id, visibility: 'deal', retentionDays: days });
      const kind = d.mime.startsWith('image/') ? 'image' : d.mime.startsWith('audio/') ? 'voice' : 'document';
      return post(c, req, v, ctx, { kind, body: fields.caption ? String(fields.caption).slice(0, 500) : null, documentId: d.id });
    });
  });

  app.post('/conversations/:id/read', idParam, async (req) => {
    const ctx = requireCompany(req, 'chat');
    return db.tx(async (c) => {
      const v = await conv(c, req.params.id, ctx.companyId);
      const r = await c.query(`INSERT INTO message_reads(message_id, user_id) SELECT m.id, $2 FROM messages m WHERE m.conversation_id = $1 AND m.sender_company <> $3 ON CONFLICT DO NOTHING`, [v.id, req.user.id, ctx.companyId]);
      if (r.rowCount) {
        const other = v.client_company_id === ctx.companyId ? v.contractor_company_id : v.client_company_id;
        await publish(c, await companyUserIds(c, other), { t: 'read', conversation: v.id });
      }
      return { ok: true, marked: r.rowCount };
    });
  });

  app.post('/messages/:id/translate', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ lang: str(2) }) } }, async (req) => {
    const ctx = requireCompany(req, 'chat');
    const lang = texts.LANGS.includes(req.body?.lang) ? req.body.lang : req.user.locale;
    const m = await db.one(db, 'SELECT m.*, v.client_company_id, v.contractor_company_id FROM messages m JOIN conversations v ON v.id = m.conversation_id WHERE m.id = $1 AND m.deleted_at IS NULL', [req.params.id]);
    if (!m || ![m.client_company_id, m.contractor_company_id].includes(ctx.companyId)) fail('not_found', 404);
    if (!m.body) fail('validation');
    const cached = await db.one(db, 'SELECT text FROM message_translations WHERE message_id = $1 AND lang = $2', [m.id, lang]);
    if (cached) return { text: cached.text, cached: true };
    if (!deepl.enabled()) fail('translation.unavailable', 503);
    const t = await deepl.translate(m.body, lang);
    await db.query('INSERT INTO message_translations(message_id, lang, text, provider) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [m.id, lang, t.text, 'deepl']);
    return { text: t.text, source: t.source };
  });

  // Reports of fraud, spam and illegal content (also the DSA notice-and-action entry point).
  app.post('/reports', { schema: { body: obj({ targetType: { type: 'string', enum: ['message', 'company', 'job', 'review', 'user'] }, targetId: uuid, reason: { type: 'string', enum: ['fraud', 'spam', 'abuse', 'illegal', 'other'] }, text: str(2000) }, ['targetType', 'targetId', 'reason']) } }, async (req) => {
    if (!req.user) fail('auth.required', 401);
    return db.tx(async (c) => {
      const r = (await c.query(`INSERT INTO abuse_reports(reporter_user, target_type, target_id, reason, text) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [req.user.id, req.body.targetType, req.body.targetId, req.body.reason, req.body.text || null])).rows[0];
      await notify(c, { staff: 'reports' }, 'staff_report', {});
      await audit(c, { user: req.user.id, action: 'report.filed', entity: req.body.targetType, id: req.body.targetId, data: { reason: req.body.reason } });
      return { ok: true, id: r.id };
    });
  });
};
