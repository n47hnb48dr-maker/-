'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { str, int, date, uuid, bool, obj, idParam, today, readUpload } = require('../lib/http');
const { requireCompany, effectivePermissions } = require('../lib/permissions');
const { setStatus, loadJob, OPEN, ADDRESS_VISIBLE_FROM, event } = require('../lib/jobs');
const { saveDocument } = require('../lib/storage');
const { approximate, inNL, sqlDistance } = require('../lib/geo');
const { getSetting } = require('../lib/settings');
const pdok = require('../integrations/pdok');
const weather = require('../integrations/weather');

const LIST = { type: 'array', items: str(40), maxItems: 12 };
const WHO = { type: 'string', enum: ['client', 'contractor', 'shared'] };
const FIELDS = {
  title: str(100, { minLength: 3 }), description: str(5000), categoryCode: str(40), buildingType: str(40),
  sector: { type: 'string', enum: ['residential', 'commercial'] }, street: str(120), postcode: str(7, { pattern: '^([1-9][0-9]{3} ?[A-Za-z]{2})?$' }), city: str(70),
  hideAddress: bool, startDate: date, endDate: date, wallAreaM2: { type: 'number', minimum: 0, maximum: 1e6 }, ceilingAreaM2: { type: 'number', minimum: 0, maximum: 1e6 },
  surfaces: LIST, locationType: { type: 'string', enum: ['interior', 'exterior', 'both'] }, prepWork: str(1000), filler: bool, sanding: bool, primer: bool,
  coats: int(0, 10), paintType: str(80), paintColor: str(80), scaffolding: bool, lift: bool, materialsBy: WHO, equipmentBy: WHO,
  budgetCents: int(0, 1e11), budgetVat: { type: 'string', enum: ['excl', 'incl'] }, peopleNeeded: int(1, 999), qualifications: str(1000),
  warrantyTerms: str(1000), paymentTerms: str(1000),
};
const COLS = {
  title: 'title', description: 'description', categoryCode: 'category_code', buildingType: 'building_type', sector: 'sector', street: 'street', postcode: 'postcode',
  city: 'city', hideAddress: 'hide_address', startDate: 'start_date', endDate: 'end_date', wallAreaM2: 'wall_area_m2', ceilingAreaM2: 'ceiling_area_m2', surfaces: 'surfaces',
  locationType: 'location_type', prepWork: 'prep_work', filler: 'filler', sanding: 'sanding', primer: 'primer', coats: 'coats', paintType: 'paint_type', paintColor: 'paint_color',
  scaffolding: 'scaffolding', lift: 'lift', materialsBy: 'materials_by', equipmentBy: 'equipment_by', budgetCents: 'budget_cents', budgetVat: 'budget_vat',
  peopleNeeded: 'people_needed', qualifications: 'qualifications', warrantyTerms: 'warranty_terms', paymentTerms: 'payment_terms',
};
const REQUIRED_TO_PUBLISH = ['title', 'description', 'street', 'postcode', 'city', 'start_date', 'end_date', 'location_type', 'materials_by', 'equipment_by', 'sector'];
const COPYABLE = Object.values(COLS).filter((c) => !['start_date', 'end_date'].includes(c));

/** Removes what the viewer may not see. Exact addresses only for deal participants. */
function present(job, { side, viewerCompanies = [] }) {
  const exact = side === 'client' || (side === 'contractor' && ADDRESS_VISIBLE_FROM.includes(job.status)) || (!job.hide_address && viewerCompanies.length > 0);
  const out = { ...job, side, address_visible: exact };
  if (!exact) { delete out.street; delete out.lat; delete out.lng; out.postcode = job.postcode ? job.postcode.slice(0, 4) : null; }
  return out;
}

async function geocodeJob(job) {
  const g = await pdok.geocode({ street: job.street, postcode: job.postcode, city: job.city }).catch(() => null);
  if (!g || !inNL(g.lat, g.lng)) fail('job.address_not_found');
  const a = approximate(g.lat, g.lng, job.id);
  return { lat: g.lat, lng: g.lng, approx_lat: a.lat, approx_lng: a.lng, approximate: !!g.approximate };
}

module.exports = async function routes(app) {
  const { db } = app;

  async function writeFields(c, id, b) {
    const sets = [], vals = [id];
    for (const [k, col] of Object.entries(COLS)) {
      if (b[k] === undefined) continue;
      vals.push(b[k] === '' ? null : k === 'postcode' && b[k] ? b[k].toUpperCase().replace(/\s/g, '').replace(/^(\d{4})/, '$1 ') : b[k]);
      sets.push(`${col} = $${vals.length}`);
    }
    if (sets.length) await c.query(`UPDATE jobs SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
  }

  app.post('/jobs', { schema: { body: obj(FIELDS, ['title']) } }, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    if (ctx.mode === 'contractor') fail('company.mode_client_required', 403);
    return db.tx(async (c) => {
      const n = (await c.query(`SELECT nextval('job_number_seq') AS n`)).rows[0].n;
      const job = (await c.query(`INSERT INTO jobs(number, company_id, created_by, title) VALUES ($1,$2,$3,$4) RETURNING id`,
        [`DV-${new Date().getFullYear()}-${String(n).padStart(6, '0')}`, ctx.companyId, req.user.id, req.body.title])).rows[0];
      await writeFields(c, job.id, req.body);
      await event(c, job, 'created', { user: req.user.id, company: ctx.companyId });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'job.draft_created', entity: 'job', id: job.id });
      return (await c.query('SELECT * FROM jobs WHERE id = $1', [job.id])).rows[0];
    });
  });

  app.patch('/jobs/:id', { schema: { params: obj({ id: uuid }, ['id']), body: obj(FIELDS) } }, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId, { lock: true });
      if (side !== 'client') fail('auth.forbidden', 403);
      if (!['draft', ...OPEN].includes(job.status)) fail('job.locked', 409);
      await writeFields(c, job.id, req.body);
      const updated = (await c.query('SELECT * FROM jobs WHERE id = $1', [job.id])).rows[0];
      if (job.status !== 'draft') {
        if (['street', 'postcode', 'city'].some((k) => req.body[k] !== undefined)) {
          const g = await geocodeJob(updated);
          await c.query('UPDATE jobs SET lat=$2,lng=$3,approx_lat=$4,approx_lng=$5 WHERE id=$1', [job.id, g.lat, g.lng, g.approx_lat, g.approx_lng]);
        }
        const bidders = (await c.query(`SELECT company_id FROM offers WHERE job_id = $1 AND status IN ('submitted','countered')`, [job.id])).rows;
        for (const b of bidders) await notify(c, { company: b.company_id }, 'status_changed', { jobId: job.id, job: updated.title });
      }
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'job.updated', entity: 'job', id: job.id, data: { fields: Object.keys(req.body) } });
      return updated;
    });
  });

  app.post('/jobs/:id/publish', idParam, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    if (!req.user.email_verified) fail('auth.email_not_verified', 403);
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId, { lock: true });
      if (side !== 'client') fail('auth.forbidden', 403);
      const missing = REQUIRED_TO_PUBLISH.filter((k) => job[k] == null || job[k] === '');
      if (job.wall_area_m2 == null && job.ceiling_area_m2 == null) missing.push('area');
      if (missing.length) fail('job.incomplete', 400, { missing });
      if (job.end_date < job.start_date) fail('dates.invalid');
      if (job.start_date < today()) fail('job.start_in_past');
      const g = await geocodeJob(job);
      await c.query('UPDATE jobs SET lat=$2,lng=$3,approx_lat=$4,approx_lng=$5,published_at=now() WHERE id=$1', [job.id, g.lat, g.lng, g.approx_lat, g.approx_lng]);
      await setStatus(c, job, 'published', { user: req.user.id, company: ctx.companyId, ip: req.ipHash });
      const invited = (await c.query('SELECT company_id FROM job_invitations WHERE job_id = $1', [job.id])).rows;
      for (const i of invited) await notify(c, { company: i.company_id, perm: 'offers' }, 'job_invitation', { jobId: job.id, job: job.title });
      return { ok: true, approximate: g.approximate };
    });
  });

  app.post('/jobs/:id/copy', idParam, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId);
      if (side !== 'client') fail('auth.forbidden', 403);
      const n = (await c.query(`SELECT nextval('job_number_seq') AS n`)).rows[0].n;
      const copy = (await c.query(`INSERT INTO jobs(number, company_id, created_by, title, copied_from, ${COPYABLE.filter((x) => x !== 'title').join(',')})
        SELECT $2, company_id, $3, title, id, ${COPYABLE.filter((x) => x !== 'title').join(',')} FROM jobs WHERE id = $1 RETURNING *`,
      [job.id, `DV-${new Date().getFullYear()}-${String(n).padStart(6, '0')}`, req.user.id])).rows[0];
      await event(c, copy, 'created', { user: req.user.id, company: ctx.companyId, data: { copiedFrom: job.number } });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'job.copied', entity: 'job', id: copy.id, data: { from: job.id } });
      return copy;
    });
  });

  app.post('/jobs/:id/cancel', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ reason: str(500) }) } }, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId, { lock: true });
      if (side !== 'client') fail('auth.forbidden', 403);
      if (!['draft', ...OPEN, 'contractor_selected'].includes(job.status)) fail('job.cancel_needs_agreement', 409);
      const bidders = (await c.query(`UPDATE offers SET status = 'declined', updated_at = now() WHERE job_id = $1 AND status IN ('submitted','countered','accepted') RETURNING company_id`, [job.id])).rows;
      await c.query(`UPDATE contracts SET status = 'cancelled' WHERE job_id = $1 AND status = 'pending_signatures'`, [job.id]);
      await setStatus(c, job, 'cancelled', { user: req.user.id, company: ctx.companyId, note: req.body?.reason, ip: req.ipHash });
      for (const b of bidders) await notify(c, { company: b.company_id }, 'status_changed', { jobId: job.id, job: job.title });
      return { ok: true };
    });
  });

  app.post('/jobs/:id/invite', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ companyId: uuid }, ['companyId']) } }, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId);
      if (side !== 'client') fail('auth.forbidden', 403);
      if (!['draft', ...OPEN].includes(job.status)) fail('job.locked', 409);
      if (req.body.companyId === ctx.companyId) fail('validation');
      const target = (await c.query(`SELECT id, mode FROM companies WHERE id = $1 AND deleted_at IS NULL AND verification_status NOT IN ('blocked','rejected')`, [req.body.companyId])).rows[0];
      if (!target || target.mode === 'client') fail('company.not_found', 404);
      const lim = (await c.query(`SELECT (p.features->>'invites_per_job')::int AS max, (SELECT count(*) FROM job_invitations WHERE job_id = $2) AS n
        FROM companies co LEFT JOIN plans p ON p.id = co.plan_id WHERE co.id = $1`, [ctx.companyId, job.id])).rows[0];
      if (lim.max && lim.n >= lim.max) fail('plan.limit_invites', 402, { max: lim.max });
      const r = await c.query(`INSERT INTO job_invitations(job_id, company_id, invited_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [job.id, target.id, req.user.id]);
      if (r.rowCount && job.status !== 'draft') await notify(c, { company: target.id, perm: 'offers' }, 'job_invitation', { jobId: job.id, job: job.title });
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'job.invited', entity: 'job', id: job.id, data: { company: target.id } });
      return { ok: true };
    });
  });

  app.post('/jobs/:id/invitation/decline', idParam, async (req) => {
    const ctx = requireCompany(req, 'offers');
    const r = await db.query('UPDATE job_invitations SET declined_at = now() WHERE job_id = $1 AND company_id = $2 AND declined_at IS NULL', [req.params.id, ctx.companyId]);
    if (!r.rowCount) fail('not_found', 404);
    return { ok: true };
  });

  app.post('/jobs/:id/media', idParam, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    const { file, fields } = await readUpload(req);
    const kind = ['photo', 'video', 'drawing', 'document'].includes(fields.kind) ? fields.kind : 'photo';
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId);
      if (side !== 'client') fail('auth.forbidden', 403);
      const days = Number(await getSetting(c, 'document_retention_days', 2555));
      const d = await saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'job_media', companyId: ctx.companyId, userId: req.user.id, jobId: job.id, visibility: 'deal', retentionDays: days });
      const isPublic = fields.public === 'true' && ['photo', 'video'].includes(kind) && d.mime !== 'application/pdf';
      await c.query('INSERT INTO job_media(job_id, document_id, kind, public) VALUES ($1,$2,$3,$4)', [job.id, d.id, kind, isPublic]);
      return { ...d, kind, public: isPublic };
    });
  });

  app.delete('/jobs/:id/media/:docId', { schema: { params: obj({ id: uuid, docId: uuid }, ['id', 'docId']) } }, async (req) => {
    const ctx = requireCompany(req, 'jobs');
    return db.tx(async (c) => {
      const { job, side } = await loadJob(c, req.params.id, ctx.companyId);
      if (side !== 'client' || !['draft', ...OPEN].includes(job.status)) fail('auth.forbidden', 403);
      await c.query('DELETE FROM job_media WHERE job_id = $1 AND document_id = $2', [job.id, req.params.docId]);
      await c.query('UPDATE documents SET deleted_at = now() WHERE id = $1 AND job_id = $2', [req.params.docId, job.id]);
      return { ok: true };
    });
  });

  // Public map / list. Only open projects, only approximate positions.
  app.get('/jobs', { schema: { querystring: obj({ lat: { type: 'number' }, lng: { type: 'number' }, radius: int(1, 400), city: str(70), minBudget: int(0, 1e11), maxBudget: int(0, 1e11),
    category: str(40), from: date, to: date, locationType: { type: 'string', enum: ['interior', 'exterior', 'both'] }, sector: { type: 'string', enum: ['residential', 'commercial'] },
    q: str(80), withinMyRadius: bool, limit: int(1, 500) }) } }, async (req) => {
    const q = req.query, p = [OPEN], where = ['j.status = ANY($1)'];
    let distance = 'NULL';
    let center = q.lat != null && q.lng != null ? { lat: q.lat, lng: q.lng } : null;
    let maxKm = q.radius || null;
    if (q.withinMyRadius && req.user) {
      const ctx = requireCompany(req);
      const co = await db.one(db, 'SELECT lat, lng, travel_radius_km FROM companies WHERE id = $1', [ctx.companyId]);
      if (co?.lat) { center = { lat: co.lat, lng: co.lng }; maxKm = co.travel_radius_km; }
    }
    if (center) {
      p.push(center.lat, center.lng);
      distance = sqlDistance('j.approx_lat', 'j.approx_lng', `$${p.length - 1}`, `$${p.length}`);
      if (maxKm) { p.push(maxKm); where.push(`${distance} <= $${p.length}`); }
    }
    if (q.city) { p.push(q.city); where.push(`lower(j.city) = lower($${p.length})`); }
    if (q.minBudget != null) { p.push(q.minBudget); where.push(`j.budget_cents >= $${p.length}`); }
    if (q.maxBudget != null) { p.push(q.maxBudget); where.push(`j.budget_cents <= $${p.length}`); }
    if (q.category) { p.push(q.category); where.push(`j.category_code = $${p.length}`); }
    if (q.from) { p.push(q.from); where.push(`j.end_date >= $${p.length}`); }
    if (q.to) { p.push(q.to); where.push(`j.start_date <= $${p.length}`); }
    if (q.locationType) { p.push(q.locationType); where.push(`(j.location_type = $${p.length} OR j.location_type = 'both')`); }
    if (q.sector) { p.push(q.sector); where.push(`j.sector = $${p.length}`); }
    if (q.q) { p.push(`%${q.q}%`); where.push(`(j.title ILIKE $${p.length} OR j.city ILIKE $${p.length})`); }
    p.push(q.limit || 300);
    return db.many(db, `SELECT j.id, j.number, j.title, j.city, j.status, j.approx_lat AS lat, j.approx_lng AS lng, j.start_date, j.end_date, j.budget_cents, j.budget_vat,
        j.wall_area_m2, j.ceiling_area_m2, j.people_needed, j.location_type, j.sector, j.category_code, j.company_id, c.trade_name AS client_name,
        c.verification_status AS client_verification, ${distance} AS distance_km,
        (SELECT count(*) FROM offers o WHERE o.job_id = j.id AND o.status IN ('submitted','countered')) AS offer_count,
        (SELECT m.document_id FROM job_media m WHERE m.job_id = j.id AND m.public AND m.kind = 'photo' ORDER BY m.created_at LIMIT 1) AS cover
      FROM jobs j JOIN companies c ON c.id = j.company_id WHERE ${where.join(' AND ')}
      ORDER BY ${center ? 'distance_km' : 'j.published_at DESC'} LIMIT $${p.length}`, p);
  });

  // Jobs where the active company is a party: as client, as contractor, as bidder or invitee.
  app.get('/jobs/mine', async (req) => {
    const ctx = requireCompany(req);
    return db.many(db, `SELECT j.id, j.number, j.title, j.city, j.status, j.start_date, j.end_date, j.budget_cents, j.updated_at,
        CASE WHEN j.company_id = $1 THEN 'client' WHEN j.contractor_company_id = $1 THEN 'contractor' WHEN o.id IS NOT NULL THEN 'bidder' ELSE 'invited' END AS relation,
        o.status AS offer_status, (SELECT m.document_id FROM job_media m WHERE m.job_id = j.id AND m.kind = 'photo' ORDER BY m.created_at LIMIT 1) AS cover
      FROM jobs j LEFT JOIN offers o ON o.job_id = j.id AND o.company_id = $1 LEFT JOIN job_invitations i ON i.job_id = j.id AND i.company_id = $1 AND i.declined_at IS NULL
      WHERE j.company_id = $1 OR j.contractor_company_id = $1 OR o.id IS NOT NULL OR (i.job_id IS NOT NULL AND j.status <> 'draft')
      ORDER BY j.updated_at DESC LIMIT 500`, [ctx.companyId]);
  });

  app.get('/jobs/:id', idParam, async (req) => {
    const mine = req.memberships?.map((m) => m.company_id) || [];
    const active = req.headers['x-company-id'] && mine.includes(req.headers['x-company-id']) ? req.headers['x-company-id'] : mine[0];
    const job = await db.one(db, `SELECT j.*, c.trade_name AS client_name, c.verification_status AS client_verification, k.trade_name AS contractor_name
      FROM jobs j JOIN companies c ON c.id = j.company_id LEFT JOIN companies k ON k.id = j.contractor_company_id WHERE j.id = $1`, [req.params.id]);
    if (!job) fail('job.not_found', 404);
    const side = job.company_id === active ? 'client' : job.contractor_company_id && job.contractor_company_id === active ? 'contractor' : null;
    const invited = active ? !!(await db.one(db, 'SELECT 1 FROM job_invitations WHERE job_id = $1 AND company_id = $2 AND declined_at IS NULL', [job.id, active])) : false;
    const myOffer = active ? await db.one(db, 'SELECT id, status, current_version FROM offers WHERE job_id = $1 AND company_id = $2', [job.id, active]) : null;
    if (job.status === 'draft' && side !== 'client') fail('job.not_found', 404);
    if (!OPEN.includes(job.status) && !side && !myOffer && !invited && job.status !== 'draft') {
      // Closed deals are visible only to their parties.
      fail('job.not_found', 404);
    }
    const out = present(job, { side, viewerCompanies: mine });
    const party = !!side;
    out.media = await db.many(db, `SELECT m.document_id AS id, m.kind, m.public, d.mime, d.filename FROM job_media m JOIN documents d ON d.id = m.document_id
      WHERE m.job_id = $1 AND d.deleted_at IS NULL ${party || myOffer || invited ? '' : 'AND m.public'} ORDER BY m.created_at`, [job.id]);
    out.offer_count = Number((await db.one(db, `SELECT count(*) AS n FROM offers WHERE job_id = $1 AND status IN ('submitted','countered','accepted')`, [job.id])).n);
    out.my_offer = myOffer;
    out.invited = invited;
    if (party) {
      out.events = await db.many(db, `SELECT e.kind, e.from_status, e.to_status, e.note, e.data, e.created_at, u.name AS actor FROM job_events e LEFT JOIN users u ON u.id = e.actor_user WHERE e.job_id = $1 ORDER BY e.id`, [job.id]);
      out.contract = await db.one(db, `SELECT id, number, status, current_version FROM contracts WHERE job_id = $1 AND status IN ('pending_signatures','signed') ORDER BY created_at DESC LIMIT 1`, [job.id]);
      out.booking = await db.one(db, `SELECT b.id, b.start_date, b.end_date, b.people, b.status, c.name AS crew_name FROM bookings b JOIN crews c ON c.id = b.crew_id WHERE b.job_id = $1 ORDER BY b.created_at DESC LIMIT 1`, [job.id]);
      out.booking_history = await db.many(db, `SELECT b.start_date, b.end_date, b.people, b.status, b.cancel_reason, b.created_at, k.trade_name AS contractor FROM bookings b JOIN crews c ON c.id = b.crew_id JOIN companies k ON k.id = c.company_id WHERE b.job_id = $1 AND b.status = 'cancelled' ORDER BY b.created_at`, [job.id]);
      out.payments = await db.many(db, `SELECT id, kind, label, amount_cents, fee_cents, status, due_on, method, provider_mode, paid_at, refunded_cents, seq, change_order_id FROM payments WHERE job_id = $1 ORDER BY seq, created_at`, [job.id]);
      out.schedule_changes = await db.many(db, 'SELECT * FROM schedule_changes WHERE job_id = $1 ORDER BY created_at DESC', [job.id]);
      out.change_orders = await db.many(db, 'SELECT * FROM change_orders WHERE job_id = $1 ORDER BY created_at DESC', [job.id]);
      out.cancellations = await db.many(db, 'SELECT * FROM cancellation_requests WHERE job_id = $1 ORDER BY created_at DESC', [job.id]);
      out.reports = await db.many(db, `SELECT r.id, r.kind, r.text, r.document_ids, r.created_at, u.name AS author FROM progress_reports r LEFT JOIN users u ON u.id = r.author_user WHERE r.job_id = $1 ORDER BY r.created_at`, [job.id]);
      out.acceptance = await db.many(db, 'SELECT id, decision, checklist, remarks, signer_name, content_hash, created_at FROM acceptance_protocols WHERE job_id = $1 ORDER BY created_at', [job.id]);
      out.disputes = await db.many(db, 'SELECT id, kind, status, reason, created_at FROM disputes WHERE job_id = $1 ORDER BY created_at DESC', [job.id]);
      out.reviews = await db.many(db, 'SELECT id, author_company_id, target_company_id, overall, status FROM reviews WHERE job_id = $1', [job.id]);
      out.invitations = side === 'client' ? await db.many(db, 'SELECT i.company_id, c.trade_name, i.declined_at FROM job_invitations i JOIN companies c ON c.id = i.company_id WHERE i.job_id = $1', [job.id]) : [];
    }
    return out;
  });

  app.get('/jobs/:id/weather', idParam, async (req) => {
    const job = await db.one(db, 'SELECT approx_lat, approx_lng, start_date, end_date, location_type FROM jobs WHERE id = $1', [req.params.id]);
    if (!job) fail('job.not_found', 404);
    if (job.location_type === 'interior') return { relevant: false, days: [] };
    if (!weather.enabled()) return { relevant: true, available: false, days: [] };
    const start = job.start_date > today() ? job.start_date : today();
    const limit = new Date(Date.now() + 15 * 864e5).toISOString().slice(0, 10);
    const end = job.end_date < limit ? job.end_date : limit;
    if (end < start) return { relevant: true, available: true, days: [], outOfRange: true };
    try {
      return { relevant: true, available: true, days: await weather.forecast(job.approx_lat, job.approx_lng, start, end) };
    } catch { return { relevant: true, available: false, days: [] }; }
  });
};

module.exports.present = present;
module.exports.effectivePermissions = effectivePermissions;
