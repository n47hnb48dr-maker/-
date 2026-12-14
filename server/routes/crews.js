'use strict';
// Crews belong to a company. Availability is a planning tool for the contractor's own
// organisation; clients see only whether dates can be booked, never who works when.
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { str, int, date, uuid, bool, obj, idParam } = require('../lib/http');
const { requireCompany } = require('../lib/permissions');
const { availability, dailyUsage, peakUsed } = require('../lib/booking');

const crewBody = { name: str(60, { minLength: 1 }), size: int(1, 999), specialties: { type: 'array', items: str(40), maxItems: 10 }, homeCity: str(70), worksWeekends: bool, active: bool };

module.exports = async function routes(app) {
  const { db } = app;

  app.get('/crews', async (req) => {
    const ctx = requireCompany(req);
    return db.many(db, `SELECT c.*, (SELECT count(*) FROM bookings b WHERE b.crew_id = c.id AND b.status = 'active' AND b.end_date >= current_date) AS upcoming
      FROM crews c WHERE company_id = $1 ORDER BY active DESC, created_at`, [ctx.companyId]);
  });

  app.post('/crews', { schema: { body: obj(crewBody, ['name', 'size']) } }, async (req) => {
    const ctx = requireCompany(req, 'crews');
    return db.tx(async (c) => {
      const lim = (await c.query(`SELECT p.max_crews, (SELECT count(*) FROM crews WHERE company_id = $1 AND active) AS n FROM companies co LEFT JOIN plans p ON p.id = co.plan_id WHERE co.id = $1`, [ctx.companyId])).rows[0];
      if (lim.max_crews && lim.n >= lim.max_crews) fail('plan.limit_crews', 402, { max: lim.max_crews });
      const b = req.body;
      const crew = (await c.query(`INSERT INTO crews(company_id, name, size, specialties, home_city, works_weekends) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [ctx.companyId, b.name, b.size, b.specialties || [], b.homeCity || null, !!b.worksWeekends])).rows[0];
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'crew.created', entity: 'crew', id: crew.id });
      return crew;
    });
  });

  app.patch('/crews/:id', { schema: { params: obj({ id: uuid }, ['id']), body: obj(crewBody) } }, async (req) => {
    const ctx = requireCompany(req, 'crews');
    return db.tx(async (c) => {
      const crew = (await c.query('SELECT * FROM crews WHERE id = $1 AND company_id = $2 FOR UPDATE', [req.params.id, ctx.companyId])).rows[0];
      if (!crew) fail('crew.not_found', 404);
      const b = req.body;
      if (b.size != null && b.size < crew.size) {
        const peak = await peakUsed(c, crew.id, new Date().toISOString().slice(0, 10), '2100-01-01', crew.size);
        if (b.size < peak) fail('crew.size_below_bookings', 409, { booked: peak });
      }
      if (b.active === false && Number((await c.query(`SELECT count(*) AS n FROM bookings WHERE crew_id = $1 AND status = 'active' AND end_date >= current_date`, [crew.id])).rows[0].n)) {
        fail('crew.has_bookings', 409);
      }
      const out = (await c.query(`UPDATE crews SET name = coalesce($2,name), size = coalesce($3,size), specialties = coalesce($4,specialties), home_city = coalesce($5,home_city),
        works_weekends = coalesce($6,works_weekends), active = coalesce($7,active) WHERE id = $1 RETURNING *`,
      [crew.id, b.name ?? null, b.size ?? null, b.specialties ?? null, b.homeCity ?? null, b.worksWeekends ?? null, b.active ?? null])).rows[0];
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'crew.updated', entity: 'crew', id: crew.id, data: b });
      return out;
    });
  });

  app.get('/crews/:id/availability', { schema: { params: obj({ id: uuid }, ['id']), querystring: obj({ start: date, end: date }, ['start', 'end']) } }, async (req) => {
    const ctx = requireCompany(req);
    const crew = await db.one(db, 'SELECT id FROM crews WHERE id = $1 AND company_id = $2', [req.params.id, ctx.companyId]);
    if (!crew) fail('crew.not_found', 404);
    if (req.query.end < req.query.start) fail('dates.invalid');
    return availability(db, crew.id, req.query.start, req.query.end);
  });

  app.post('/crews/:id/unavailability', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ kind: { type: 'string', enum: ['vacation', 'holiday', 'blocked'] }, start: date, end: date, people: int(1, 999), note: str(200) }, ['kind', 'start', 'end']) } }, async (req) => {
    const ctx = requireCompany(req, 'crews');
    const b = req.body;
    if (b.end < b.start) fail('dates.invalid');
    return db.tx(async (c) => {
      const crew = (await c.query('SELECT * FROM crews WHERE id = $1 AND company_id = $2 FOR UPDATE', [req.params.id, ctx.companyId])).rows[0];
      if (!crew) fail('crew.not_found', 404);
      // Blocking may not take away painters that are already booked.
      const free = crew.size - await peakUsed(c, crew.id, b.start, b.end, crew.size);
      const need = b.people || crew.size;
      if (need > free) fail('booking.conflict', 409, { free, needed: need });
      const row = (await c.query(`INSERT INTO crew_unavailability(crew_id, kind, start_date, end_date, people, note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [crew.id, b.kind, b.start, b.end, b.people || null, b.note || null])).rows[0];
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'crew.unavailable', entity: 'crew', id: crew.id, data: b });
      return row;
    });
  });

  app.delete('/unavailability/:id', idParam, async (req) => {
    const ctx = requireCompany(req, 'crews');
    const r = await db.query(`DELETE FROM crew_unavailability u USING crews c WHERE u.id = $1 AND c.id = u.crew_id AND c.company_id = $2`, [req.params.id, ctx.companyId]);
    if (!r.rowCount) fail('not_found', 404);
    return { ok: true };
  });

  // Company calendar: bookings of own crews (as contractor), own projects (as client), blocks.
  app.get('/calendar', { schema: { querystring: obj({ from: date, to: date }, ['from', 'to']) } }, async (req) => {
    const ctx = requireCompany(req);
    const { from, to } = req.query;
    if (to < from || Date.parse(to) - Date.parse(from) > 400 * 864e5) fail('dates.invalid');
    const crews = await db.many(db, 'SELECT id, name, size, active, works_weekends FROM crews WHERE company_id = $1 ORDER BY created_at', [ctx.companyId]);
    const bookings = await db.many(db, `SELECT b.id, b.crew_id, b.job_id, b.start_date, b.end_date, b.people, j.title, j.city, j.number, j.status, j.location_type
      FROM bookings b JOIN jobs j ON j.id = b.job_id JOIN crews c ON c.id = b.crew_id
      WHERE c.company_id = $1 AND b.status = 'active' AND b.start_date <= $3 AND b.end_date >= $2 ORDER BY b.start_date`, [ctx.companyId, from, to]);
    const projects = await db.many(db, `SELECT id AS job_id, title, city, number, status, start_date, end_date, location_type FROM jobs
      WHERE company_id = $1 AND status NOT IN ('draft','cancelled') AND start_date <= $3 AND end_date >= $2 ORDER BY start_date`, [ctx.companyId, from, to]);
    const blocks = await db.many(db, `SELECT u.* FROM crew_unavailability u JOIN crews c ON c.id = u.crew_id WHERE c.company_id = $1 AND u.start_date <= $3 AND u.end_date >= $2`, [ctx.companyId, from, to]);
    const usage = {};
    for (const cr of crews) usage[cr.id] = await dailyUsage(db, cr.id, from, to);
    const pending = await db.many(db, `SELECT s.*, j.title FROM schedule_changes s JOIN jobs j ON j.id = s.job_id
      WHERE s.status = 'proposed' AND (j.company_id = $1 OR j.contractor_company_id = $1)`, [ctx.companyId]);
    return { crews, bookings, projects, blocks, usage, pendingChanges: pending };
  });
};
