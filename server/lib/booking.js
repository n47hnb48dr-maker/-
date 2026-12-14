'use strict';
// Crew capacity. A crew has `size` painters; bookings may reserve part of the crew (partial
// booking); vacations, holidays and manual blocks reduce capacity. Double booking is prevented
// on the server: the crew row is locked (SELECT … FOR UPDATE) while capacity is checked and the
// booking written, so two parallel confirmations for the same crew are serialised.
const { fail } = require('./errors');

async function peakUsed(c, crewId, start, end, size, excludeBookingId = null) {
  const r = await c.query(`
    SELECT coalesce(max(used), 0) AS peak FROM (
      SELECT d,
        (SELECT coalesce(sum(b.people), 0) FROM bookings b
          WHERE b.crew_id = $1 AND b.status = 'active' AND d BETWEEN b.start_date AND b.end_date
            AND ($5::uuid IS NULL OR b.id <> $5::uuid))
      + (SELECT coalesce(sum(coalesce(u.people, $4)), 0) FROM crew_unavailability u
          WHERE u.crew_id = $1 AND d BETWEEN u.start_date AND u.end_date) AS used
      FROM generate_series($2::date, $3::date, interval '1 day') AS d) x`, [crewId, start, end, size, excludeBookingId]);
  return Math.min(size, Number(r.rows[0].peak));
}

async function availability(c, crewId, start, end, excludeBookingId = null) {
  const crew = (await c.query('SELECT id, size, active FROM crews WHERE id = $1', [crewId])).rows[0];
  if (!crew) fail('crew.not_found', 404);
  const used = await peakUsed(c, crewId, start, end, crew.size, excludeBookingId);
  return { total: crew.size, free: crew.active ? crew.size - used : 0 };
}

/** Day-by-day occupation for the calendar. */
async function dailyUsage(c, crewId, start, end) {
  return (await c.query(`
    SELECT to_char(d, 'YYYY-MM-DD') AS day,
      (SELECT coalesce(sum(b.people), 0) FROM bookings b WHERE b.crew_id = $1 AND b.status = 'active' AND d BETWEEN b.start_date AND b.end_date) AS booked,
      (SELECT coalesce(sum(coalesce(u.people, cr.size)), 0) FROM crew_unavailability u WHERE u.crew_id = $1 AND d BETWEEN u.start_date AND u.end_date) AS blocked
    FROM generate_series($2::date, $3::date, interval '1 day') d, crews cr WHERE cr.id = $1`, [crewId, start, end])).rows;
}

/** Creates (or moves, when bookingId is given) a booking after checking capacity under a row lock. */
async function reserve(c, { crewId, jobId, start, end, people, bookingId = null }) {
  const crew = (await c.query('SELECT id, size, active FROM crews WHERE id = $1 FOR UPDATE', [crewId])).rows[0];
  if (!crew || !crew.active) fail('crew.not_found', 404);
  const used = await peakUsed(c, crewId, start, end, crew.size, bookingId);
  const free = crew.size - used;
  if (free < people) fail('booking.conflict', 409, { free, needed: people });
  if (bookingId) {
    await c.query('UPDATE bookings SET start_date = $2, end_date = $3 WHERE id = $1', [bookingId, start, end]);
    return bookingId;
  }
  return (await c.query(`INSERT INTO bookings(job_id, crew_id, start_date, end_date, people) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [jobId, crewId, start, end, people])).rows[0].id;
}

module.exports = { availability, dailyUsage, reserve, peakUsed };
