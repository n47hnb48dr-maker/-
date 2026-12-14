'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { queueEmail, notify } = require('../lib/notify');
const { randomToken, sha256 } = require('../lib/crypto');
const { requireUser, str, int, date, uuid, bool, body, obj, idParam, readUpload } = require('../lib/http');
const { requireCompany, COMPANY_PERMISSIONS } = require('../lib/permissions');
const { initChecks, recompute } = require('../lib/verification');
const { saveDocument } = require('../lib/storage');
const { cityPoint, sqlDistance } = require('../lib/geo');
const { availability } = require('../lib/booking');
const pdok = require('../integrations/pdok');
const texts = require('../../shared/texts');
const { feePctFor } = require('../lib/money');

const LEGAL_FORMS = ['Eenmanszaak', 'BV', 'VOF', 'Maatschap', 'CV', 'NV', 'Coöperatie', 'Stichting', 'Other'];
const companyFields = {
  tradeName: str(80, { minLength: 2 }), legalName: str(110), legalForm: { type: 'string', enum: LEGAL_FORMS },
  kvk: str(8, { pattern: '^[0-9]{8}$' }), btwId: str(14, { pattern: '^(NL[0-9]{9}B[0-9]{2})?$' }), founded: date,
  street: str(120, { minLength: 3 }), postcode: str(7, { pattern: '^[1-9][0-9]{3} ?[A-Za-z]{2}$' }), city: str(70, { minLength: 2 }),
  mode: { type: 'string', enum: ['client', 'contractor', 'both'] }, specialties: { type: 'array', items: str(40), maxItems: 10 },
  sinceYear: int(1900, 2100), bio: str(900), travelRadiusKm: int(1, 400), publicContactEmail: str(254),
};
const normPostcode = (p) => String(p).toUpperCase().replace(/\s/g, '').replace(/^(\d{4})/, '$1 ');

/** Public profile: only data that may be shown to other users. No KVK number, street, contacts or documents. */
async function publicProfile(db, id) {
  const c = await db.one(db, `SELECT id, trade_name, legal_form, city, mode, specialties, since_year, bio, travel_radius_km, verification_status, public_contact_email, created_at
    FROM companies WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!c) fail('company.not_found', 404);
  const checks = await db.many(db, `SELECT kind, label, status, valid_until, public_summary FROM verification_checks WHERE company_id = $1 AND status = 'verified' AND (valid_until IS NULL OR valid_until >= current_date)`, [id]);
  const stats = await db.one(db, `SELECT
      (SELECT count(*) FROM jobs WHERE contractor_company_id = $1 AND status IN ('paid','warranty','closed')) AS completed_as_contractor,
      (SELECT count(*) FROM jobs WHERE company_id = $1 AND status IN ('paid','warranty','closed')) AS completed_as_client`, [id]);
  const ratings = await db.one(db, `SELECT count(*) AS n, round(avg(overall), 2) AS overall, round(avg(quality), 2) AS quality, round(avg(timeliness), 2) AS timeliness,
      round(avg(communication), 2) AS communication, round(avg(payment_reliability), 2) AS payment_reliability
      FROM reviews WHERE target_company_id = $1 AND status = 'published'`, [id]);
  const reviews = await db.many(db, `SELECT r.id, r.job_id, j.title AS job_title, r.author_company_id, a.trade_name AS author_name, r.quality, r.timeliness, r.communication,
      r.payment_reliability, r.overall, r.text, r.photo_ids, r.reply_text, r.reply_at, r.created_at
      FROM reviews r JOIN companies a ON a.id = r.author_company_id JOIN jobs j ON j.id = r.job_id
      WHERE r.target_company_id = $1 AND r.status = 'published' ORDER BY r.created_at DESC LIMIT 50`, [id]);
  const portfolio = await db.many(db, `SELECT id FROM documents WHERE company_id = $1 AND purpose = 'portfolio' AND visibility = 'public' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 40`, [id]);
  const experience = await db.many(db, `SELECT id, partner, start_month, end_month, work, status, job_id FROM experience_entries WHERE company_id = $1 ORDER BY start_month DESC`, [id]);
  const crews = await db.many(db, `SELECT id, name, size, specialties, home_city FROM crews WHERE company_id = $1 AND active ORDER BY created_at`, [id]);
  return { ...c, badges: checks, stats, ratings, reviews, portfolio: portfolio.map((p) => p.id), experience, crews };
}

module.exports = async function routes(app) {
  const { db, config } = app;

  app.post('/companies', body({ ...companyFields, isRepresentative: bool, crewSize: int(1, 999) },
    ['tradeName', 'legalForm', 'kvk', 'street', 'postcode', 'city', 'mode', 'isRepresentative']), async (req) => {
    const user = requireUser(req);
    const b = req.body;
    if (!b.isRepresentative) fail('company.representative_required');
    const geo = await pdok.geocode({ street: b.street, postcode: b.postcode, city: b.city }).catch(() => cityPoint(b.city));
    return db.tx(async (c) => {
      const plan = (await c.query(`SELECT id FROM plans WHERE code = 'free'`)).rows[0];
      const co = (await c.query(`INSERT INTO companies(trade_name, legal_name, legal_form, kvk, btw_id, founded, street, postcode, city, lat, lng, mode, specialties, since_year, bio, travel_radius_km, plan_id, public_contact_email)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [b.tradeName.trim(), b.legalName?.trim() || null, b.legalForm, b.kvk, b.btwId || null, b.founded || null, b.street.trim(), normPostcode(b.postcode), b.city.trim(),
        geo?.lat ?? null, geo?.lng ?? null, b.mode, b.specialties || [], b.sinceYear || null, b.bio || null, b.travelRadiusKm || 50, plan.id, b.publicContactEmail || null])).rows[0];
      await c.query(`INSERT INTO company_members(company_id, user_id, role, is_representative) VALUES ($1,$2,'owner',true)`, [co.id, user.id]);
      await initChecks(c, co);
      if (b.mode !== 'client') {
        await c.query(`INSERT INTO crews(company_id, name, size, specialties, home_city) VALUES ($1,$2,$3,$4,$5)`,
          [co.id, 'Ploeg 1', b.crewSize || 1, b.specialties || [], co.city]);
      }
      await audit(c, { user: user.id, company: co.id, action: 'company.created', entity: 'company', id: co.id, ip: req.ipHash });
      return co;
    });
  });

  app.get('/companies/:id', idParam, async (req) => {
    requireUser(req, { verified: false });
    const own = req.memberships.find((m) => m.company_id === req.params.id);
    if (!own) return publicProfile(db, req.params.id);
    const c = await db.one(db, `SELECT c.*, p.code AS plan_code, p.name AS plan_name FROM companies c LEFT JOIN plans p ON p.id = c.plan_id WHERE c.id = $1`, [req.params.id]);
    delete c.mollie_tokens_enc;
    const checks = await db.many(db, `SELECT id, kind, label, status, source, valid_until, note, document_id, updated_at FROM verification_checks WHERE company_id = $1 ORDER BY created_at`, [c.id]);
    // Effective commission for new deals (plan / individual tariff / promo), shown before quoting.
    return { ...c, checks, fee_pct: await feePctFor(db, c.id), public: await publicProfile(db, c.id) };
  });

  app.get('/companies/:id/public', idParam, async (req) => publicProfile(db, req.params.id));

  app.patch('/companies/:id', { schema: { params: obj({ id: uuid }, ['id']), body: obj(companyFields) } }, async (req) => {
    const ctx = requireCompany(req, 'company');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    const b = req.body;
    return db.tx(async (c) => {
      const old = (await c.query('SELECT * FROM companies WHERE id = $1 FOR UPDATE', [ctx.companyId])).rows[0];
      const map = { tradeName: 'trade_name', legalName: 'legal_name', legalForm: 'legal_form', kvk: 'kvk', btwId: 'btw_id', founded: 'founded', street: 'street',
        postcode: 'postcode', city: 'city', mode: 'mode', specialties: 'specialties', sinceYear: 'since_year', bio: 'bio', travelRadiusKm: 'travel_radius_km', publicContactEmail: 'public_contact_email' };
      const sets = [], vals = [ctx.companyId];
      for (const [k, col] of Object.entries(map)) {
        if (b[k] === undefined) continue;
        vals.push(k === 'postcode' ? normPostcode(b[k]) : b[k] === '' ? null : b[k]);
        sets.push(`${col} = $${vals.length}`);
      }
      if (!sets.length) return old;
      const co = (await c.query(`UPDATE companies SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals)).rows[0];
      // Changing registry data invalidates the corresponding checks.
      const reset = { kvk: ['kvk', 'legal_name', 'legal_form', 'address'], legalName: ['legal_name'], legalForm: ['legal_form'], street: ['address'], postcode: ['address'], city: ['address'], btwId: ['btw'] };
      const kinds = new Set(Object.keys(reset).filter((k) => b[k] !== undefined && String(b[k] ?? '') !== String(old[map[k]] ?? '')).flatMap((k) => reset[k]));
      for (const kind of kinds) {
        const r = await c.query(`UPDATE verification_checks SET status = 'unverified', updated_at = now(), note = 'data changed' WHERE company_id = $1 AND kind = $2`, [co.id, kind]);
        if (!r.rowCount && kind === 'btw' && co.btw_id) await c.query(`INSERT INTO verification_checks(company_id, kind) VALUES ($1,'btw')`, [co.id]);
      }
      if (b.street || b.postcode || b.city) {
        const geo = await pdok.geocode(co).catch(() => cityPoint(co.city));
        if (geo) await c.query('UPDATE companies SET lat = $2, lng = $3 WHERE id = $1', [co.id, geo.lat, geo.lng]);
      }
      await recompute(c, co.id);
      await audit(c, { user: req.user.id, company: co.id, action: 'company.updated', entity: 'company', id: co.id, data: { fields: Object.keys(b), reset: [...kinds] } });
      delete co.mollie_tokens_enc;
      return co;
    });
  });

  // Contractor search for the map and for inviting contractors to a project.
  app.get('/contractors', { schema: { querystring: obj({ lat: { type: 'number' }, lng: { type: 'number' }, radius: int(1, 400), city: str(70), specialty: str(40),
    date: date, people: int(1, 999), verified: bool, q: str(80), limit: int(1, 200) }) } }, async (req) => {
    const q = req.query, p = [], where = [`c.deleted_at IS NULL`, `c.mode IN ('contractor','both')`, `c.verification_status NOT IN ('blocked','rejected')`];
    let distance = 'NULL';
    if (q.lat != null && q.lng != null) {
      p.push(q.lat, q.lng);
      distance = sqlDistance('c.lat', 'c.lng', `$${p.length - 1}`, `$${p.length}`);
      // A contractor is shown if the point is within the contractor's own travel radius (and the optional search radius).
      where.push(`c.lat IS NOT NULL AND ${distance} <= c.travel_radius_km`);
      if (q.radius) { p.push(q.radius); where.push(`${distance} <= $${p.length}`); }
    }
    if (q.city) { p.push(q.city); where.push(`lower(c.city) = lower($${p.length})`); }
    if (q.specialty) { p.push(q.specialty); where.push(`$${p.length} = ANY(c.specialties)`); }
    if (q.verified) where.push(`c.verification_status = 'verified'`);
    if (q.q) { p.push(`%${q.q}%`); where.push(`c.trade_name ILIKE $${p.length}`); }
    p.push(q.limit || 100);
    const rows = await db.many(db, `SELECT c.id, c.trade_name, c.city, c.lat, c.lng, c.specialties, c.travel_radius_km, c.verification_status, c.since_year, ${distance} AS distance_km,
        (SELECT coalesce(sum(size),0) FROM crews WHERE company_id = c.id AND active) AS painters,
        (SELECT round(avg(overall),2) FROM reviews WHERE target_company_id = c.id AND status = 'published') AS rating,
        (SELECT count(*) FROM reviews WHERE target_company_id = c.id AND status = 'published') AS review_count,
        (SELECT count(*) FROM jobs WHERE contractor_company_id = c.id AND status IN ('paid','warranty','closed')) AS completed
      FROM companies c WHERE ${where.join(' AND ')} ORDER BY distance_km NULLS LAST, c.trade_name LIMIT $${p.length}`, p);
    if (q.date) {
      const out = [];
      for (const r of rows) {
        const crews = await db.many(db, 'SELECT id FROM crews WHERE company_id = $1 AND active', [r.id]);
        let free = 0;
        for (const cr of crews) free = Math.max(free, (await availability(db, cr.id, q.date, q.date)).free);
        if (free >= (q.people || 1)) out.push({ ...r, free_on_date: free });
      }
      return out.map(publicPoint);
    }
    return rows.map(publicPoint);
  });
  // Company locations are shown at city level only.
  function publicPoint(r) {
    const cp = cityPoint(r.city);
    // Distances are rounded to 5 km so that several searches cannot be used to triangulate an address.
    const km = r.distance_km == null ? null : Math.max(5, Math.round(r.distance_km / 5) * 5);
    return { ...r, distance_km: km, lat: cp?.lat ?? (r.lat && Math.round(r.lat * 50) / 50), lng: cp?.lng ?? (r.lng && Math.round(r.lng * 50) / 50) };
  }

  // ── Members and limited staff rights ──
  app.get('/companies/:id/members', idParam, async (req) => {
    const ctx = requireCompany(req);
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    const members = await db.many(db, `SELECT u.id, u.name, u.email, m.role, m.permissions, m.is_representative, m.created_at FROM company_members m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 ORDER BY m.created_at`, [ctx.companyId]);
    const invites = ctx.perms.includes('members') ? await db.many(db, `SELECT id, email, role, permissions, expires_at FROM company_invites WHERE company_id = $1 AND accepted_at IS NULL AND expires_at > now()`, [ctx.companyId]) : [];
    return { members, invites, available: COMPANY_PERMISSIONS };
  });

  app.post('/companies/:id/invites', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ email: str(254), role: { type: 'string', enum: ['manager', 'member'] }, permissions: { type: 'array', items: { type: 'string', enum: COMPANY_PERMISSIONS } } }, ['email', 'role']) } }, async (req) => {
    const ctx = requireCompany(req, 'members');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    const token = randomToken(32);
    return db.tx(async (c) => {
      const co = (await c.query(`SELECT c.trade_name, p.max_members, (SELECT count(*) FROM company_members WHERE company_id = c.id) AS n FROM companies c LEFT JOIN plans p ON p.id = c.plan_id WHERE c.id = $1`, [ctx.companyId])).rows[0];
      if (co.max_members && co.n >= co.max_members) fail('plan.limit_members', 402, { max: co.max_members });
      const perms = (req.body.permissions || []).filter((p) => p !== 'members' || ctx.role === 'owner');
      const inv = (await c.query(`INSERT INTO company_invites(company_id, email, role, permissions, token_hash, invited_by, expires_at) VALUES ($1,lower($2),$3,$4,$5,$6, now() + interval '7 days') RETURNING id`,
        [ctx.companyId, req.body.email.trim(), req.body.role, perms, sha256(token), req.user.id])).rows[0];
      const lang = req.user.locale;
      await queueEmail(c, req.body.email.trim(), 'invite', texts.email('invite_subject', lang, { company: co.trade_name }), texts.email('invite_body', lang, { company: co.trade_name, url: `${config.publicUrl}/#invite/${token}` }));
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'member.invited', entity: 'invite', id: inv.id, data: { role: req.body.role, permissions: perms } });
      return { ok: true, id: inv.id };
    });
  });

  app.post('/invites/accept', body({ token: str(100) }, ['token']), async (req) => {
    const user = requireUser(req);
    return db.tx(async (c) => {
      const inv = (await c.query(`UPDATE company_invites SET accepted_at = now() WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now() RETURNING *`, [sha256(req.body.token)])).rows[0];
      if (!inv) fail('auth.token_invalid');
      if (inv.email !== user.email.toLowerCase()) fail('invite.wrong_account', 403);
      await c.query(`INSERT INTO company_members(company_id, user_id, role, permissions) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [inv.company_id, user.id, inv.role, inv.permissions]);
      await audit(c, { user: user.id, company: inv.company_id, action: 'member.joined', entity: 'company', id: inv.company_id });
      return { ok: true, companyId: inv.company_id };
    });
  });

  app.patch('/companies/:id/members/:userId', { schema: { params: obj({ id: uuid, userId: uuid }, ['id', 'userId']), body: obj({ role: { type: 'string', enum: ['manager', 'member'] }, permissions: { type: 'array', items: { type: 'string', enum: COMPANY_PERMISSIONS } }, isRepresentative: bool }) } }, async (req) => {
    const ctx = requireCompany(req, 'members');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    await db.tx(async (c) => {
      const m = (await c.query('SELECT role FROM company_members WHERE company_id = $1 AND user_id = $2', [ctx.companyId, req.params.userId])).rows[0];
      if (!m || m.role === 'owner') fail('auth.forbidden', 403);
      const perms = req.body.permissions?.filter((p) => p !== 'members' || ctx.role === 'owner');
      await c.query(`UPDATE company_members SET role = coalesce($3, role), permissions = coalesce($4, permissions), is_representative = coalesce($5, is_representative) WHERE company_id = $1 AND user_id = $2`,
        [ctx.companyId, req.params.userId, req.body.role ?? null, perms ?? null, req.body.isRepresentative ?? null]);
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'member.updated', entity: 'user', id: req.params.userId, data: req.body });
    });
    return { ok: true };
  });

  app.delete('/companies/:id/members/:userId', { schema: { params: obj({ id: uuid, userId: uuid }, ['id', 'userId']) } }, async (req) => {
    const ctx = requireCompany(req, 'members');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    await db.tx(async (c) => {
      const r = await c.query(`DELETE FROM company_members WHERE company_id = $1 AND user_id = $2 AND role <> 'owner'`, [ctx.companyId, req.params.userId]);
      if (!r.rowCount) fail('auth.forbidden', 403);
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'member.removed', entity: 'user', id: req.params.userId });
    });
    return { ok: true };
  });

  // ── Portfolio and experience (CV) ──
  app.post('/companies/:id/portfolio', idParam, async (req) => {
    const ctx = requireCompany(req, 'company');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    const { file } = await readUpload(req);
    return db.tx(async (c) => {
      const d = await saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'portfolio', companyId: ctx.companyId, userId: req.user.id, visibility: 'public' });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'portfolio.added', entity: 'document', id: d.id });
      return d;
    });
  });
  app.delete('/companies/:id/portfolio/:docId', { schema: { params: obj({ id: uuid, docId: uuid }, ['id', 'docId']) } }, async (req) => {
    const ctx = requireCompany(req, 'company');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    const r = await db.query(`UPDATE documents SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND purpose = 'portfolio'`, [req.params.docId, ctx.companyId]);
    if (!r.rowCount) fail('not_found', 404);
    return { ok: true };
  });

  app.post('/companies/:id/experience', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ partner: str(90, { minLength: 2 }), startMonth: str(7, { pattern: '^\\d{4}-\\d{2}$' }), endMonth: str(7, { pattern: '^(\\d{4}-\\d{2})?$' }), work: str(1000, { minLength: 3 }) }, ['partner', 'startMonth', 'work']) } }, async (req) => {
    const ctx = requireCompany(req, 'company');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    const b = req.body;
    if (b.endMonth && b.endMonth < b.startMonth) fail('experience.period_invalid');
    return (await db.query(`INSERT INTO experience_entries(company_id, partner, start_month, end_month, work) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [ctx.companyId, b.partner, b.startMonth, b.endMonth || null, b.work])).rows[0];
  });

  // Proof of an earlier collaboration (e.g. an invoice) — visible to moderators only.
  app.post('/experience/:id/proof', idParam, async (req) => {
    const ctx = requireCompany(req, 'company');
    const { file } = await readUpload(req);
    return db.tx(async (c) => {
      const e = (await c.query('SELECT * FROM experience_entries WHERE id = $1 AND company_id = $2', [req.params.id, ctx.companyId])).rows[0];
      if (!e) fail('not_found', 404);
      const d = await saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'verification', companyId: ctx.companyId, userId: req.user.id, visibility: 'staff', retentionDays: 1095 });
      await c.query(`UPDATE experience_entries SET status = 'pending', document_id = $2 WHERE id = $1`, [e.id, d.id]);
      await notify(c, { staff: 'verify' }, 'staff_verification', {});
      return { ok: true };
    });
  });

  app.post('/companies/:id/promo', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ code: str(40) }, ['code']) } }, async (req) => {
    const ctx = requireCompany(req, 'finance');
    if (ctx.companyId !== req.params.id) fail('auth.forbidden', 403);
    return db.tx(async (c) => {
      const p = (await c.query(`SELECT * FROM promo_codes WHERE upper(code) = upper($1) AND active AND (valid_from IS NULL OR valid_from <= current_date)
          AND (valid_until IS NULL OR valid_until >= current_date) AND (max_uses IS NULL OR used < max_uses) FOR UPDATE`, [req.body.code.trim()])).rows[0];
      if (!p || p.kind !== 'fee_discount_pct') fail('promo.invalid');
      await c.query('UPDATE promo_codes SET used = used + 1 WHERE code = $1', [p.code]);
      await c.query('UPDATE companies SET fee_promo_code = $2, fee_promo_until = $3 WHERE id = $1', [ctx.companyId, p.code, p.valid_until]);
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'promo.applied', entity: 'promo', id: p.code });
      return { ok: true, discountPct: p.value, validUntil: p.valid_until };
    });
  });
};

module.exports.publicProfile = publicProfile;
module.exports.LEGAL_FORMS = LEGAL_FORMS;
