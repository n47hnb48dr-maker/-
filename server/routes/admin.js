'use strict';
// Davylen owner/admin panel API. Every endpoint checks a specific staff permission on the
// server, requires 2FA for staff, and every change is written to the audit log.
const { fail } = require('../lib/errors');
const { audit, verifyChain } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { str, int, date, uuid, bool, obj, idParam } = require('../lib/http');
const { requireStaff, STAFF_PERMISSIONS } = require('../lib/permissions');
const { recompute } = require('../lib/verification');
const { getSetting, setSetting } = require('../lib/settings');
const { toCsv, amt } = require('./invoices');
const { euro } = require('../lib/money');
const pdf = require('../lib/pdf');

const SETTINGS = {
  default_fee_pct: { type: 'number', minimum: 0, maximum: 50 },
  platform_fee_tax_code: { type: 'string', maxLength: 20 },
  chat_retention_days: { type: 'integer', minimum: 30, maximum: 4000 },
  document_retention_days: { type: 'integer', minimum: 30, maximum: 4000 },
  verification_doc_retention_days: { type: 'integer', minimum: 30, maximum: 4000 },
  warranty_months_default: { type: 'integer', minimum: 0, maximum: 120 },
  offer_min_valid_days: { type: 'integer', minimum: 0, maximum: 60 },
  require_verified_for_contract: { type: 'boolean' },
  require_verified_for_offers: { type: 'boolean' },
  contract_template_approved: { type: 'boolean' },
  refund_fee_on_refund: { type: 'boolean' },
  provider_fee_estimates: { type: 'object' },
  legal_entity: { type: 'object' },
};

module.exports = async function routes(app) {
  const { db, config } = app;
  const staff = (req, perm) => requireStaff(req, perm, config);
  const log = (c, req, action, entity, id, data) => audit(c, { user: req.user.id, staff: true, action, entity, id, data, ip: req.ipHash });
  const range = (q) => ({ from: q.from || '2000-01-01', to: q.to || '2100-01-01' });
  const rangeSchema = { querystring: obj({ from: date, to: date, status: str(30), q: str(80), limit: int(1, 1000), year: int(2020, 2100), entity: str(40), actor: uuid }) };

  app.get('/admin/me', async (req) => ({ permissions: staff(req), all: STAFF_PERMISSIONS }));

  app.get('/admin/overview', { schema: rangeSchema }, async (req) => {
    staff(req);
    const { from, to } = range(req.query);
    const one = (sql, p = []) => db.one(db, sql, p);
    return {
      companies: await one(`SELECT count(*) AS total, count(*) FILTER (WHERE verification_status = 'verified') AS verified, count(*) FILTER (WHERE verification_status = 'pending') AS pending,
        count(*) FILTER (WHERE created_at > now() - interval '30 days') AS new_30d FROM companies WHERE deleted_at IS NULL`),
      users: await one(`SELECT count(*) FILTER (WHERE status = 'active') AS total, count(*) FILTER (WHERE created_at > now() - interval '7 days') AS new_7d,
        (SELECT count(DISTINCT user_id) FROM sessions WHERE last_seen_at > now() - interval '30 days') AS active_30d FROM users`),
      jobs: await one(`SELECT count(*) FILTER (WHERE status IN ('published','offers_received')) AS open, count(*) FILTER (WHERE status IN ('contractor_selected','contract_confirmed','booked','started','in_progress','submitted','revision_requested','accepted')) AS active,
        count(*) FILTER (WHERE status IN ('paid','warranty','closed')) AS completed FROM jobs`),
      money: await one(`SELECT coalesce(sum(amount_cents) FILTER (WHERE status IN ('paid','partially_refunded','refunded')),0) AS turnover,
        coalesce(sum(refunded_cents),0) AS refunded FROM payments WHERE coalesce(paid_at, created_at)::date BETWEEN $1 AND $2`, [from, to]),
      revenue: await one(`SELECT coalesce(sum(net_cents) FILTER (WHERE kind = 'platform_fee'),0) AS fees, coalesce(sum(net_cents) FILTER (WHERE kind = 'subscription'),0) AS subscriptions
        FROM invoices WHERE issuer_company_id IS NULL AND issued_at::date BETWEEN $1 AND $2`, [from, to]),
      queues: await one(`SELECT (SELECT count(*) FROM verification_checks WHERE status = 'pending') AS verifications, (SELECT count(*) FROM experience_entries WHERE status = 'pending') AS experience,
        (SELECT count(*) FROM disputes WHERE status NOT IN ('resolved','closed')) AS disputes, (SELECT count(*) FROM abuse_reports WHERE status = 'open') AS reports,
        (SELECT count(*) FROM review_appeals WHERE status = 'open') AS appeals, (SELECT count(*) FROM refunds WHERE status IN ('requested','queued','pending','processing')) AS refunds_open`),
      env: config.env,
    };
  });

  app.get('/admin/stats', { schema: rangeSchema }, async (req) => {
    staff(req, 'finance');
    const { from, to } = range(req.query);
    const monthly = await db.many(db, `SELECT to_char(date_trunc('month', p.paid_at), 'YYYY-MM') AS month, count(*) AS payments, sum(p.amount_cents) AS turnover, sum(p.fee_cents) AS fees_gross,
        sum(p.refunded_cents) AS refunded FROM payments p WHERE p.paid_at::date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`, [from, to]);
    const methods = await db.many(db, `SELECT coalesce(method,'?') AS method, count(*) AS n, sum(amount_cents) AS amount FROM payments WHERE status IN ('paid','partially_refunded','refunded') AND paid_at::date BETWEEN $1 AND $2 GROUP BY 1`, [from, to]);
    const est = await getSetting(db, 'provider_fee_estimates', { ideal: { fixed: 32, pct: 0 }, creditcard: { fixed: 25, pct: 1.8 }, banktransfer: { fixed: 25, pct: 0 }, bancontact: { fixed: 39, pct: 0 } });
    const providerCosts = methods.reduce((a, m) => a + Number(m.n) * (est[m.method]?.fixed || 0) + Math.round(Number(m.amount) * (est[m.method]?.pct || 0) / 100), 0);
    const regions = await db.many(db, `SELECT j.city, count(*) AS jobs, count(*) FILTER (WHERE j.status IN ('paid','warranty','closed')) AS completed,
        coalesce(sum(p.amount_cents) FILTER (WHERE p.status = 'paid'),0) AS turnover FROM jobs j LEFT JOIN payments p ON p.job_id = j.id
        WHERE j.status <> 'draft' AND j.created_at::date BETWEEN $1 AND $2 GROUP BY j.city ORDER BY jobs DESC`, [from, to]);
    const refunds = await db.one(db, `SELECT count(*) AS n, coalesce(sum(amount_cents),0) AS amount FROM refunds WHERE status = 'refunded' AND updated_at::date BETWEEN $1 AND $2`, [from, to]);
    return { monthly, methods, providerCostsEstimate: providerCosts, regions, refunds };
  });

  // ── Verification queue ──
  app.get('/admin/verifications', { schema: rangeSchema }, async (req) => {
    staff(req, 'verify');
    return db.many(db, `SELECT v.*, c.trade_name, c.legal_name, c.legal_form, c.kvk, c.btw_id, c.street, c.postcode, c.city, d.filename, d.mime
      FROM verification_checks v JOIN companies c ON c.id = v.company_id LEFT JOIN documents d ON d.id = v.document_id
      WHERE v.status = $1 ORDER BY v.updated_at`, [req.query.status || 'pending']);
  });

  app.post('/admin/verifications/:id/decide', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ status: { type: 'string', enum: ['verified', 'rejected', 'update_required', 'blocked', 'pending'] }, note: str(500), validUntil: date, publicSummary: str(120) }, ['status']) } }, async (req) => {
    staff(req, 'verify');
    return db.tx(async (c) => {
      const v = (await c.query('UPDATE verification_checks SET status = $2, note = $3, valid_until = coalesce($4, valid_until), public_summary = coalesce($5, public_summary), reviewed_by = $6, reviewed_at = now(), updated_at = now() WHERE id = $1 RETURNING *',
        [req.params.id, req.body.status, req.body.note || null, req.body.validUntil || null, req.body.publicSummary || null, req.user.id])).rows[0];
      if (!v) fail('not_found', 404);
      await recompute(c, v.company_id);
      await notify(c, { company: v.company_id, perm: 'company' }, 'verification_update', { kind: v.kind, status: v.status });
      await log(c, req, 'verification.decided', 'verification', v.id, { company: v.company_id, kind: v.kind, status: v.status });
      return v;
    });
  });

  app.get('/admin/experience', async (req) => {
    staff(req, 'verify');
    return db.many(db, `SELECT e.*, c.trade_name, d.filename FROM experience_entries e JOIN companies c ON c.id = e.company_id LEFT JOIN documents d ON d.id = e.document_id WHERE e.status = 'pending' ORDER BY e.created_at`);
  });
  app.post('/admin/experience/:id/decide', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ status: { type: 'string', enum: ['verified', 'rejected'] } }, ['status']) } }, async (req) => {
    staff(req, 'verify');
    return db.tx(async (c) => {
      const e = (await c.query('UPDATE experience_entries SET status = $2 WHERE id = $1 RETURNING *', [req.params.id, req.body.status])).rows[0];
      if (!e) fail('not_found', 404);
      await notify(c, { company: e.company_id, perm: 'company' }, 'verification_update', { kind: 'experience', status: e.status });
      await log(c, req, 'experience.decided', 'experience', e.id, { status: e.status });
      return e;
    });
  });

  // ── Users & companies ──
  app.get('/admin/users', { schema: rangeSchema }, async (req) => {
    staff(req, 'users');
    const p = [`%${req.query.q || ''}%`];
    return db.many(db, `SELECT u.id, u.email, u.name, u.status, u.platform_role, u.totp_enabled, u.email_verified_at, u.created_at,
        (SELECT max(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
        (SELECT json_agg(json_build_object('company', c.trade_name, 'role', m.role)) FROM company_members m JOIN companies c ON c.id = m.company_id WHERE m.user_id = u.id) AS companies
      FROM users u WHERE (u.email ILIKE $1 OR u.name ILIKE $1) AND u.status <> 'deleted' ORDER BY u.created_at DESC LIMIT 200`, p);
  });

  app.post('/admin/users/:id/status', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ status: { type: 'string', enum: ['active', 'blocked'] }, reason: str(500) }, ['status', 'reason']) } }, async (req) => {
    staff(req, 'users');
    if (req.params.id === req.user.id) fail('auth.forbidden', 403);
    return db.tx(async (c) => {
      const r = await c.query(`UPDATE users SET status = $2 WHERE id = $1 AND status <> 'deleted'`, [req.params.id, req.body.status]);
      if (!r.rowCount) fail('not_found', 404);
      if (req.body.status === 'blocked') await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [req.params.id]);
      await log(c, req, `user.${req.body.status}`, 'user', req.params.id, { reason: req.body.reason });
      return { ok: true };
    });
  });

  app.get('/admin/companies', { schema: rangeSchema }, async (req) => {
    staff(req, 'users');
    const p = [`%${req.query.q || ''}%`];
    let where = '(c.trade_name ILIKE $1 OR c.kvk ILIKE $1 OR c.city ILIKE $1) AND c.deleted_at IS NULL';
    if (req.query.status) { p.push(req.query.status); where += ` AND c.verification_status = $${p.length}`; }
    return db.many(db, `SELECT c.id, c.trade_name, c.legal_name, c.kvk, c.city, c.mode, c.verification_status, c.custom_fee_pct, c.payouts_enabled, c.created_at, p.code AS plan
      FROM companies c LEFT JOIN plans p ON p.id = c.plan_id WHERE ${where} ORDER BY c.created_at DESC LIMIT 300`, p);
  });

  app.post('/admin/companies/:id/block', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ blocked: bool, reason: str(500, { minLength: 3 }) }, ['blocked', 'reason']) } }, async (req) => {
    staff(req, 'users');
    return db.tx(async (c) => {
      if (req.body.blocked) await c.query(`INSERT INTO verification_checks(company_id, kind, status, note, reviewed_by, reviewed_at, label) VALUES ($1,'kvk','blocked',$2,$3, now(), 'platform_block')`, [req.params.id, req.body.reason, req.user.id]);
      else await c.query(`DELETE FROM verification_checks WHERE company_id = $1 AND label = 'platform_block'`, [req.params.id]);
      const status = await recompute(c, req.params.id);
      await log(c, req, req.body.blocked ? 'company.blocked' : 'company.unblocked', 'company', req.params.id, { reason: req.body.reason });
      return { ok: true, status };
    });
  });

  // Individual tariff: applies to NEW deals only (existing offers/contracts keep their fixed fee).
  app.post('/admin/companies/:id/tariff', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ customFeePct: { type: ['number', 'null'], minimum: 0, maximum: 50 }, planCode: str(30) }) } }, async (req) => {
    staff(req, 'finance');
    return db.tx(async (c) => {
      if (req.body.customFeePct !== undefined) await c.query('UPDATE companies SET custom_fee_pct = $2 WHERE id = $1', [req.params.id, req.body.customFeePct]);
      if (req.body.planCode) {
        const plan = (await c.query('SELECT id FROM plans WHERE code = $1', [req.body.planCode])).rows[0];
        if (!plan) fail('plan.not_found', 404);
        await c.query('UPDATE companies SET plan_id = $2 WHERE id = $1', [req.params.id, plan.id]);
      }
      await log(c, req, 'company.tariff', 'company', req.params.id, req.body);
      return { ok: true };
    });
  });

  // ── Settings, plans, promo codes, tax rules, categories ──
  app.get('/admin/settings', async (req) => {
    staff(req, 'settings');
    return db.many(db, 'SELECT key, value, updated_at FROM platform_settings ORDER BY key');
  });
  app.put('/admin/settings/:key', { schema: { params: obj({ key: str(60) }, ['key']), body: obj({ value: {} }, ['value']) } }, async (req) => {
    staff(req, 'settings');
    const schema = SETTINGS[req.params.key];
    if (!schema) fail('validation');
    const v = req.body.value;
    const ok = schema.type === 'number' ? typeof v === 'number' && v >= schema.minimum && v <= schema.maximum
      : schema.type === 'integer' ? Number.isInteger(v) && v >= schema.minimum && v <= schema.maximum
        : schema.type === 'boolean' ? typeof v === 'boolean' : schema.type === 'object' ? v && typeof v === 'object' : typeof v === 'string';
    if (!ok) fail('validation');
    return db.tx(async (c) => {
      const old = await getSetting(c, req.params.key);
      await setSetting(c, req.params.key, v, req.user.id);
      await log(c, req, 'settings.changed', 'setting', req.params.key, { from: old, to: v });
      return { ok: true };
    });
  });

  app.get('/admin/plans', async (req) => { staff(req, 'finance'); return db.many(db, 'SELECT * FROM plans ORDER BY sort'); });
  const planBody = obj({ code: str(30, { pattern: '^[a-z0-9_-]+$' }), name: str(60), priceMonthCents: int(0, 1e8), feePct: { type: ['number', 'null'], minimum: 0, maximum: 50 }, maxCrews: { type: ['integer', 'null'] }, maxMembers: { type: ['integer', 'null'] }, features: { type: 'object' }, active: bool, sort: int(0, 100) });
  app.post('/admin/plans', { schema: { body: { ...planBody, required: ['code', 'name', 'priceMonthCents'] } } }, async (req) => {
    staff(req, 'finance');
    return db.tx(async (c) => {
      const b = req.body;
      const p = (await c.query(`INSERT INTO plans(code, name, price_month_cents, fee_pct, max_crews, max_members, features, active, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [b.code, b.name, b.priceMonthCents, b.feePct ?? null, b.maxCrews ?? null, b.maxMembers ?? null, b.features || {}, b.active ?? true, b.sort ?? 10])).rows[0];
      await log(c, req, 'plan.created', 'plan', p.code, b);
      return p;
    });
  });
  app.patch('/admin/plans/:id', { schema: { params: obj({ id: uuid }, ['id']), body: planBody } }, async (req) => {
    staff(req, 'finance');
    return db.tx(async (c) => {
      const b = req.body;
      const p = (await c.query(`UPDATE plans SET name = coalesce($2,name), price_month_cents = coalesce($3,price_month_cents), fee_pct = CASE WHEN $4::boolean THEN $5 ELSE fee_pct END,
        max_crews = CASE WHEN $6::boolean THEN $7 ELSE max_crews END, max_members = CASE WHEN $8::boolean THEN $9 ELSE max_members END, features = coalesce($10,features), active = coalesce($11,active), sort = coalesce($12,sort)
        WHERE id = $1 RETURNING *`, [req.params.id, b.name ?? null, b.priceMonthCents ?? null, 'feePct' in b, b.feePct ?? null, 'maxCrews' in b, b.maxCrews ?? null, 'maxMembers' in b, b.maxMembers ?? null, b.features ?? null, b.active ?? null, b.sort ?? null])).rows[0];
      if (!p) fail('not_found', 404);
      await log(c, req, 'plan.updated', 'plan', p.code, b);
      return p;
    });
  });

  app.get('/admin/promo-codes', async (req) => { staff(req, 'finance'); return db.many(db, 'SELECT * FROM promo_codes ORDER BY created_at DESC'); });
  app.post('/admin/promo-codes', { schema: { body: obj({ code: str(40, { pattern: '^[A-Za-z0-9_-]{3,40}$' }), kind: { type: 'string', enum: ['fee_discount_pct', 'subscription_discount_pct'] }, value: { type: 'number', exclusiveMinimum: 0, maximum: 100 }, validFrom: date, validUntil: date, maxUses: int(1, 1e6), active: bool }, ['code', 'kind', 'value']) } }, async (req) => {
    staff(req, 'finance');
    return db.tx(async (c) => {
      const b = req.body;
      const p = (await c.query(`INSERT INTO promo_codes(code, kind, value, valid_from, valid_until, max_uses, active) VALUES (upper($1),$2,$3,$4,$5,$6,$7)
        ON CONFLICT (code) DO UPDATE SET kind = EXCLUDED.kind, value = EXCLUDED.value, valid_from = EXCLUDED.valid_from, valid_until = EXCLUDED.valid_until, max_uses = EXCLUDED.max_uses, active = EXCLUDED.active RETURNING *`,
      [b.code, b.kind, b.value, b.validFrom || null, b.validUntil || null, b.maxUses || null, b.active ?? true])).rows[0];
      await log(c, req, 'promo.saved', 'promo', p.code, b);
      return p;
    });
  });

  app.get('/admin/tax-rules', async (req) => { staff(req, 'settings'); return db.many(db, 'SELECT * FROM tax_rules ORDER BY code'); });
  app.put('/admin/tax-rules/:code', { schema: { params: obj({ code: str(20, { pattern: '^[A-Z0-9_]+$' }) }, ['code']), body: obj({ ratePct: { type: 'number', minimum: 0, maximum: 30 }, reverseCharge: bool, description: { type: 'object' }, invoiceNote: str(200), active: bool, needsConfirmation: { type: ['string', 'null'] } }, ['ratePct', 'reverseCharge', 'description']) } }, async (req) => {
    staff(req, 'settings');
    return db.tx(async (c) => {
      const b = req.body;
      const r = (await c.query(`INSERT INTO tax_rules(code, rate_pct, reverse_charge, description, invoice_note, active, needs_confirmation) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (code) DO UPDATE SET rate_pct = EXCLUDED.rate_pct, reverse_charge = EXCLUDED.reverse_charge, description = EXCLUDED.description, invoice_note = EXCLUDED.invoice_note, active = EXCLUDED.active, needs_confirmation = EXCLUDED.needs_confirmation RETURNING *`,
      [req.params.code, b.ratePct, b.reverseCharge, b.description, b.invoiceNote || null, b.active ?? true, b.needsConfirmation ?? null])).rows[0];
      await log(c, req, 'tax_rule.saved', 'tax_rule', r.code, b);
      return r;
    });
  });

  app.get('/admin/categories', async (req) => { staff(req, 'settings'); return db.many(db, 'SELECT * FROM categories ORDER BY sort'); });
  app.put('/admin/categories/:code', { schema: { params: obj({ code: str(40, { pattern: '^[a-z0-9_-]+$' }) }, ['code']), body: obj({ names: { type: 'object' }, active: bool, sort: int(0, 1000) }, ['names']) } }, async (req) => {
    staff(req, 'settings');
    return db.tx(async (c) => {
      const r = (await c.query(`INSERT INTO categories(code, names, active, sort) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO UPDATE SET names = EXCLUDED.names, active = EXCLUDED.active, sort = EXCLUDED.sort RETURNING *`,
        [req.params.code, req.body.names, req.body.active ?? true, req.body.sort ?? 50])).rows[0];
      await log(c, req, 'category.saved', 'category', r.code, req.body);
      return r;
    });
  });

  // ── Payments, refunds (read-only: staff cannot move money) ──
  app.get('/admin/payments', { schema: rangeSchema }, async (req) => {
    staff(req, 'finance');
    const { from, to } = range(req.query);
    const p = [from, to];
    let where = 'p.created_at::date BETWEEN $1 AND $2';
    if (req.query.status) { p.push(req.query.status); where += ` AND p.status = $${p.length}`; }
    return db.many(db, `SELECT p.id, j.number, j.title, p.kind, p.amount_cents, p.fee_cents, p.status, p.method, p.provider_ref, p.provider_mode, p.paid_at, p.refunded_cents, p.created_at,
        c.trade_name AS client, k2.trade_name AS contractor FROM payments p JOIN jobs j ON j.id = p.job_id JOIN contracts k ON k.id = p.contract_id
        JOIN companies c ON c.id = k.client_company_id JOIN companies k2 ON k2.id = k.contractor_company_id WHERE ${where} ORDER BY p.created_at DESC LIMIT 1000`, p);
  });
  app.get('/admin/refunds', async (req) => {
    staff(req, 'finance');
    return db.many(db, `SELECT r.*, j.number FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN jobs j ON j.id = p.job_id ORDER BY r.created_at DESC LIMIT 500`);
  });

  // ── Disputes ──
  app.get('/admin/disputes', { schema: rangeSchema }, async (req) => {
    staff(req, 'disputes');
    return db.many(db, `SELECT d.*, j.number, j.title, c.trade_name AS client, k.trade_name AS contractor FROM disputes d JOIN jobs j ON j.id = d.job_id
      JOIN companies c ON c.id = j.company_id LEFT JOIN companies k ON k.id = j.contractor_company_id
      WHERE ($1::text IS NULL OR d.status = $1) ORDER BY d.updated_at DESC LIMIT 300`, [req.query.status || null]);
  });
  app.post('/admin/disputes/:id/status', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ status: { type: 'string', enum: ['in_review', 'escalated', 'closed'] }, assignToMe: bool, note: str(2000) }, ['status']) } }, async (req) => {
    staff(req, 'disputes');
    return db.tx(async (c) => {
      const d = (await c.query(`UPDATE disputes SET status = $2, assigned_to = CASE WHEN $3 THEN $4::uuid ELSE assigned_to END, updated_at = now() WHERE id = $1 RETURNING *`, [req.params.id, req.body.status, !!req.body.assignToMe, req.user.id])).rows[0];
      if (!d) fail('not_found', 404);
      await c.query(`INSERT INTO dispute_entries(dispute_id, author_user, staff, kind, body) VALUES ($1,$2,true,'status',$3)`, [d.id, req.user.id, `${req.body.status}${req.body.note ? `: ${req.body.note}` : ''}`]);
      const job = (await c.query('SELECT id, title, company_id, contractor_company_id FROM jobs WHERE id = $1', [d.job_id])).rows[0];
      for (const co of [job.company_id, job.contractor_company_id]) if (co) await notify(c, { company: co }, 'dispute_update', { jobId: job.id, job: job.title, dispute: d.id });
      await log(c, req, 'dispute.status', 'dispute', d.id, req.body);
      return d;
    });
  });

  // ── Reports (abuse / fraud / illegal content — DSA notice & action) ──
  app.get('/admin/reports', async (req) => {
    staff(req, 'reports');
    return db.many(db, `SELECT r.*, u.email AS reporter_email FROM abuse_reports r LEFT JOIN users u ON u.id = r.reporter_user ORDER BY (r.status = 'open') DESC, r.created_at DESC LIMIT 300`);
  });
  app.post('/admin/reports/:id/decide', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ decision: { type: 'string', enum: ['actioned', 'dismissed'] }, note: str(2000, { minLength: 3 }), removeContent: bool }, ['decision', 'note']) } }, async (req) => {
    staff(req, 'reports');
    return db.tx(async (c) => {
      const r = (await c.query(`UPDATE abuse_reports SET status = $2, decision = $3, handled_by = $4, handled_at = now() WHERE id = $1 AND status = 'open' RETURNING *`, [req.params.id, req.body.decision, req.body.note, req.user.id])).rows[0];
      if (!r) fail('not_found', 404);
      if (req.body.decision === 'actioned' && req.body.removeContent) {
        if (r.target_type === 'message') await c.query('UPDATE messages SET deleted_at = now() WHERE id = $1', [r.target_id]);
        if (r.target_type === 'review') await c.query(`UPDATE reviews SET status = 'hidden' WHERE id = $1`, [r.target_id]);
        if (r.target_type === 'job') await c.query(`UPDATE jobs SET status = 'cancelled' WHERE id = $1 AND status IN ('draft','published','offers_received')`, [r.target_id]);
      }
      if (r.reporter_user) await notify(c, { users: [r.reporter_user] }, 'report_handled', { decision: r.decision });
      await log(c, req, 'report.decided', r.target_type, r.target_id, { report: r.id, decision: r.decision, removed: !!req.body.removeContent });
      return r;
    });
  });

  // ── Review moderation ──
  app.get('/admin/reviews', { schema: rangeSchema }, async (req) => {
    staff(req, 'reviews');
    return db.many(db, `SELECT r.*, a.trade_name AS author, t.trade_name AS target, j.number FROM reviews r JOIN companies a ON a.id = r.author_company_id JOIN companies t ON t.id = r.target_company_id
      JOIN jobs j ON j.id = r.job_id WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.created_at DESC LIMIT 300`, [req.query.status || null]);
  });
  app.get('/admin/review-appeals', async (req) => {
    staff(req, 'reviews');
    return db.many(db, `SELECT a.*, r.text AS review_text, r.overall, c.trade_name AS appellant FROM review_appeals a JOIN reviews r ON r.id = a.review_id JOIN companies c ON c.id = a.company_id ORDER BY (a.status = 'open') DESC, a.created_at DESC`);
  });
  app.post('/admin/review-appeals/:id/decide', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ upheld: bool, note: str(2000, { minLength: 3 }) }, ['upheld', 'note']) } }, async (req) => {
    staff(req, 'reviews');
    return db.tx(async (c) => {
      const a = (await c.query(`UPDATE review_appeals SET status = $2, decided_by = $3, decision_note = $4, decided_at = now() WHERE id = $1 AND status = 'open' RETURNING *`, [req.params.id, req.body.upheld ? 'upheld' : 'rejected', req.user.id, req.body.note])).rows[0];
      if (!a) fail('not_found', 404);
      const r = (await c.query(`UPDATE reviews SET status = $2 WHERE id = $1 RETURNING *`, [a.review_id, req.body.upheld ? 'removed' : 'published'])).rows[0];
      await notify(c, { company: a.company_id }, 'review_appeal_decided', {});
      await notify(c, { company: r.author_company_id }, 'review_appeal_decided', {});
      await log(c, req, 'review.appeal_decided', 'review', r.id, { upheld: req.body.upheld });
      return { ok: true };
    });
  });
  app.post('/admin/reviews/:id/status', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ status: { type: 'string', enum: ['published', 'hidden', 'removed'] }, note: str(1000, { minLength: 3 }) }, ['status', 'note']) } }, async (req) => {
    staff(req, 'reviews');
    return db.tx(async (c) => {
      const r = (await c.query('UPDATE reviews SET status = $2 WHERE id = $1 RETURNING id', [req.params.id, req.body.status])).rows[0];
      if (!r) fail('not_found', 404);
      await log(c, req, 'review.moderated', 'review', r.id, req.body);
      return { ok: true };
    });
  });

  // ── Audit log ──
  app.get('/admin/audit', { schema: rangeSchema }, async (req) => {
    staff(req, 'audit');
    const p = [req.query.limit || 200];
    let where = 'TRUE';
    if (req.query.entity) { p.push(req.query.entity); where += ` AND entity_type = $${p.length}`; }
    if (req.query.actor) { p.push(req.query.actor); where += ` AND actor_user = $${p.length}`; }
    if (req.query.q) { p.push(`%${req.query.q}%`); where += ` AND action ILIKE $${p.length}`; }
    return db.many(db, `SELECT a.id, a.at, a.action, a.entity_type, a.entity_id, a.staff, a.data, u.email AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user WHERE ${where} ORDER BY a.id DESC LIMIT $1`, p);
  });
  app.get('/admin/audit/verify', async (req) => {
    staff(req, 'audit');
    const broken = await verifyChain(db);
    return { intact: broken === null, brokenAt: broken };
  });

  // ── Staff management ──
  app.get('/admin/staff', async (req) => {
    staff(req, 'staff');
    return db.many(db, `SELECT id, email, name, platform_role, staff_permissions, totp_enabled FROM users WHERE platform_role IS NOT NULL ORDER BY email`);
  });
  app.post('/admin/staff', { schema: { body: obj({ email: str(254), role: { type: ['string', 'null'], enum: ['moderator', 'admin', null] }, permissions: { type: 'array', items: { type: 'string', enum: STAFF_PERMISSIONS } } }, ['email', 'role']) } }, async (req) => {
    staff(req, 'staff');
    return db.tx(async (c) => {
      const u = (await c.query(`UPDATE users SET platform_role = $2, staff_permissions = $3 WHERE lower(email) = lower($1) AND status = 'active' RETURNING id`, [req.body.email, req.body.role, req.body.permissions || []])).rows[0];
      if (!u) fail('not_found', 404);
      if (u.id === req.user.id) fail('auth.forbidden', 403);
      await log(c, req, 'staff.changed', 'user', u.id, req.body);
      return { ok: true };
    });
  });

  // ── GDPR: data requests and breach register ──
  app.get('/admin/data-requests', async (req) => { staff(req, 'users'); return db.many(db, 'SELECT * FROM data_requests ORDER BY created_at DESC LIMIT 300'); });
  app.get('/admin/breaches', async (req) => { staff(req, 'breaches'); return db.many(db, 'SELECT * FROM breach_register ORDER BY detected_at DESC'); });
  app.post('/admin/breaches', { schema: { body: obj({ detectedAt: str(40), description: str(4000, { minLength: 5 }), dataCategories: str(500), affectedCount: int(0, 1e9), risk: { type: 'string', enum: ['low', 'medium', 'high'] }, apNotifiedAt: str(40), subjectsNotifiedAt: str(40), measures: str(4000) }, ['detectedAt', 'description', 'risk']) } }, async (req) => {
    staff(req, 'breaches');
    return db.tx(async (c) => {
      const b = req.body;
      const r = (await c.query(`INSERT INTO breach_register(detected_at, description, data_categories, affected_count, risk, ap_notified_at, subjects_notified_at, measures, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [b.detectedAt, b.description, b.dataCategories || null, b.affectedCount ?? null, b.risk, b.apNotifiedAt || null, b.subjectsNotifiedAt || null, b.measures || null, req.user.id])).rows[0];
      await log(c, req, 'breach.registered', 'breach', r.id, { risk: b.risk });
      return r;
    });
  });

  // ── Exports ──
  app.get('/admin/exports/payments.csv', { schema: rangeSchema }, async (req, reply) => {
    staff(req, 'reports');
    const { from, to } = range(req.query);
    const rows = await db.many(db, `SELECT p.created_at, p.paid_at, j.number, c.trade_name AS client, k2.trade_name AS contractor, p.kind, p.status, p.amount_cents, p.fee_cents, p.refunded_cents, p.method, p.provider_ref, p.provider_mode
      FROM payments p JOIN jobs j ON j.id = p.job_id JOIN contracts k ON k.id = p.contract_id JOIN companies c ON c.id = k.client_company_id JOIN companies k2 ON k2.id = k.contractor_company_id
      WHERE p.created_at::date BETWEEN $1 AND $2 ORDER BY p.created_at`, [from, to]);
    await db.tx((c) => log(c, req, 'export.payments', 'export', null, { from, to }));
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="davylen-betalingen.csv"');
    return toCsv(['aangemaakt', 'betaald', 'order', 'opdrachtgever', 'opdrachtnemer', 'soort', 'status', 'bedrag', 'commissie', 'terugbetaald', 'methode', 'referentie', 'modus'],
      rows.map((r) => [new Date(r.created_at).toISOString(), r.paid_at ? new Date(r.paid_at).toISOString() : '', r.number, r.client, r.contractor, r.kind, r.status, amt(r.amount_cents), amt(r.fee_cents), amt(r.refunded_cents), r.method, r.provider_ref, r.provider_mode]));
  });

  // DAC7 preparation: per seller (contractor) and quarter. Whether reporting is mandatory and
  // which fields are required must be confirmed by a tax adviser (see docs/LEGAL_REVIEW.md).
  app.get('/admin/exports/dac7.csv', { schema: rangeSchema }, async (req, reply) => {
    staff(req, 'reports');
    const year = req.query.year || new Date().getFullYear() - 1;
    const rows = await db.many(db, `SELECT c.id, c.legal_name, c.trade_name, c.legal_form, c.kvk, c.btw_id, c.street, c.postcode, c.city, c.mollie_org_id,
        extract(quarter FROM p.paid_at)::int AS q, count(*) AS n, sum(p.amount_cents - p.refunded_cents) AS consideration, sum(p.fee_cents) AS fees
      FROM payments p JOIN contracts k ON k.id = p.contract_id JOIN companies c ON c.id = k.contractor_company_id
      WHERE p.status IN ('paid','partially_refunded','refunded') AND extract(year FROM p.paid_at) = $1 GROUP BY c.id, q ORDER BY c.trade_name, q`, [year]);
    await db.tx((c) => log(c, req, 'export.dac7', 'export', null, { year }));
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="davylen-dac7-${year}.csv"`);
    return toCsv(['jaar', 'kwartaal', 'naam', 'handelsnaam', 'rechtsvorm', 'kvk', 'btw-id', 'adres', 'postcode', 'plaats', 'betaalaccount (Mollie org)', 'aantal transacties', 'vergoeding', 'commissie'],
      rows.map((r) => [year, r.q, r.legal_name || r.trade_name, r.trade_name, r.legal_form, r.kvk, r.btw_id, r.street, r.postcode, r.city, r.mollie_org_id, r.n, amt(r.consideration), amt(r.fees)]));
  });

  app.get('/admin/exports/companies.csv', async (req, reply) => {
    staff(req, 'reports');
    const rows = await db.many(db, `SELECT trade_name, legal_form, kvk, city, mode, verification_status, created_at FROM companies WHERE deleted_at IS NULL ORDER BY created_at`);
    await db.tx((c) => log(c, req, 'export.companies', 'export', null, {}));
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="davylen-bedrijven.csv"');
    return toCsv(['handelsnaam', 'rechtsvorm', 'kvk', 'plaats', 'rol', 'verificatie', 'aangemaakt'], rows.map((r) => [r.trade_name, r.legal_form, r.kvk, r.city, r.mode, r.verification_status, new Date(r.created_at).toISOString().slice(0, 10)]));
  });

  app.get('/admin/exports/revenue.pdf', { schema: rangeSchema }, async (req, reply) => {
    staff(req, 'finance');
    const { from, to } = range(req.query);
    const rows = await db.many(db, `SELECT to_char(date_trunc('month', issued_at), 'YYYY-MM') AS month, kind, sum(net_cents) AS net, sum(vat_cents) AS vat FROM invoices
      WHERE issuer_company_id IS NULL AND issued_at::date BETWEEN $1 AND $2 GROUP BY 1, 2 ORDER BY 1, 2`, [from, to]);
    const buf = await pdf.render({ title: 'Davylen — omzet platform', subtitle: `${from} – ${to}`, tables: [{ head: ['Maand', 'Soort', 'Excl. btw', 'Btw'], widths: [100, 155, 120, 120], rows: rows.map((r) => [r.month, r.kind, euro(r.net), euro(r.vat)]) }] });
    reply.header('Content-Type', 'application/pdf').header('Content-Disposition', 'attachment; filename="davylen-omzet.pdf"');
    return reply.send(buf);
  });
};
