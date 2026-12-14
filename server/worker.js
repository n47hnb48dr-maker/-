'use strict';
// Background jobs. Run as a separate process (`npm run worker`) — several app servers can run
// next to one worker. A PostgreSQL advisory lock makes sure only one worker runs a cycle.
const db = require('./db');
const config = require('./config');
const mailer = require('./lib/mailer');
const storage = require('./lib/storage');
const { notify } = require('./lib/notify');
const { recompute } = require('./lib/verification');
const { audit } = require('./lib/audit');
const webpush = require('./integrations/webpush');
const weather = require('./integrations/weather');
const texts = require('../shared/texts');
const { processRefunds, syncPayment } = require('./routes/payments');

const day = (n = 0) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

async function once(c, key) {
  const r = await c.query('INSERT INTO reminders_sent(key) VALUES ($1) ON CONFLICT DO NOTHING', [key]);
  return r.rowCount === 1;
}

async function reminders() {
  await db.tx(async (c) => {
    for (const j of (await c.query(`SELECT id, title, company_id, contractor_company_id FROM jobs WHERE status = 'booked' AND start_date = $1`, [day(1)])).rows) {
      if (!(await once(c, `start:${j.id}:${day(1)}`))) continue;
      for (const co of [j.company_id, j.contractor_company_id]) await notify(c, { company: co }, 'reminder_start', { jobId: j.id, job: j.title });
    }
    for (const j of (await c.query(`SELECT id, title, company_id, contractor_company_id FROM jobs WHERE status IN ('started','in_progress','revision_requested') AND end_date = $1`, [day(1)])).rows) {
      if (!(await once(c, `end:${j.id}:${day(1)}`))) continue;
      for (const co of [j.company_id, j.contractor_company_id]) await notify(c, { company: co }, 'reminder_end', { jobId: j.id, job: j.title });
    }
  });
  // Weather for exterior work starting within two days.
  if (weather.enabled()) {
    const jobs = await db.many(db, `SELECT id, title, approx_lat, approx_lng, start_date, end_date, company_id, contractor_company_id FROM jobs
      WHERE status = 'booked' AND location_type IN ('exterior','both') AND start_date BETWEEN $1 AND $2`, [day(0), day(2)]);
    for (const j of jobs) {
      try {
        const end = j.end_date < day(14) ? j.end_date : day(14);
        const days = await weather.forecast(j.approx_lat, j.approx_lng, j.start_date, end);
        if (!days.some((d) => d.risks.length)) continue;
        await db.tx(async (c) => {
          if (!(await once(c, `weather:${j.id}:${j.start_date}`))) return;
          for (const co of [j.company_id, j.contractor_company_id]) await notify(c, { company: co }, 'weather_warning', { jobId: j.id, job: j.title, days: days.filter((d) => d.risks.length).map((d) => d.day) });
        });
      } catch { /* weather is advisory only */ }
    }
  }
}

async function documentExpiry() {
  await db.tx(async (c) => {
    const soon = (await c.query(`SELECT id, company_id, kind, label, valid_until FROM verification_checks WHERE status = 'verified' AND valid_until BETWEEN $1 AND $2 AND expiry_notified_at IS NULL`, [day(0), day(30)])).rows;
    for (const v of soon) {
      await c.query('UPDATE verification_checks SET expiry_notified_at = now() WHERE id = $1', [v.id]);
      await notify(c, { company: v.company_id, perm: 'company' }, 'document_expiring', { kind: v.kind, label: v.label, until: v.valid_until });
    }
    const expired = (await c.query(`UPDATE verification_checks SET status = 'update_required', note = 'expired', updated_at = now() WHERE status = 'verified' AND valid_until < $1 RETURNING company_id, kind, label`, [day(0)])).rows;
    for (const v of expired) {
      await notify(c, { company: v.company_id, perm: 'company' }, 'document_expired', { kind: v.kind, label: v.label });
      await recompute(c, v.company_id);
    }
  });
}

async function expireAndClose() {
  await db.tx(async (c) => {
    await c.query(`UPDATE offers o SET status = 'expired', updated_at = now() FROM offer_versions v
      WHERE v.offer_id = o.id AND v.version = o.current_version AND o.status IN ('submitted','countered') AND v.valid_until < $1`, [day(0)]);
    const done = (await c.query(`UPDATE jobs SET status = 'closed', updated_at = now() WHERE status = 'warranty' AND warranty_until < $1 RETURNING id`, [day(0)])).rows;
    for (const j of done) await c.query(`INSERT INTO job_events(job_id, from_status, to_status, kind) VALUES ($1,'warranty','closed','status')`, [j.id]);
  });
}

async function retention() {
  await db.query(`UPDATE messages SET body = NULL, deleted_at = coalesce(deleted_at, now()) WHERE retention_until < current_date AND body IS NOT NULL`);
  const docs = await db.many(db, `SELECT id, storage_key FROM documents WHERE retention_until < current_date AND deleted_at IS NULL LIMIT 200`);
  for (const d of docs) {
    await storage.remove(d.storage_key);
    await db.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [d.id]);
  }
  await db.query(`DELETE FROM sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'`);
  await db.query(`DELETE FROM email_tokens WHERE expires_at < now() - interval '7 days'`);
  await db.query(`DELETE FROM oauth_states WHERE expires_at < now()`);
  await db.query(`DELETE FROM email_outbox WHERE created_at < now() - interval '90 days'`);
  await db.query(`DELETE FROM notifications WHERE created_at < now() - interval '365 days'`);
  if (docs.length) await db.tx((c) => audit(c, { action: 'retention.purged', entity: 'documents', data: { count: docs.length } }));
}

async function push() {
  if (!webpush.enabled()) { await db.query(`UPDATE notifications SET push_done = true WHERE push_done = false`); return; }
  const rows = await db.many(db, `SELECT n.id, n.user_id, n.type, n.data, u.locale FROM notifications n JOIN users u ON u.id = n.user_id
    WHERE n.push_done = false AND n.created_at > now() - interval '1 day' AND u.notify_push ORDER BY n.created_at LIMIT 100`);
  for (const n of rows) {
    const subs = await db.many(db, 'SELECT * FROM push_subscriptions WHERE user_id = $1', [n.user_id]);
    for (const s of subs) {
      try {
        await webpush.send(s, { title: 'Davylen', body: texts.notification(n.type, n.locale, n.data), url: n.data.jobId ? `/#job/${n.data.jobId}` : '/' });
      } catch (e) {
        if ([404, 410].includes(e.statusCode)) await db.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]);
      }
    }
    await db.query('UPDATE notifications SET push_done = true WHERE id = $1', [n.id]);
  }
  await db.query(`UPDATE notifications SET push_done = true WHERE push_done = false AND created_at <= now() - interval '1 day'`);
}

// Recovery: if a webhook was lost, ask the provider for open payments.
async function reconcilePayments() {
  const open = await db.many(db, `SELECT id FROM payments WHERE status IN ('open','pending') AND provider_ref IS NOT NULL AND updated_at < now() - interval '10 minutes' LIMIT 50`);
  for (const p of open) { try { await syncPayment(p.id); } catch { /* retried next cycle */ } }
}

async function cycle({ daily = true } = {}) {
  const c = await db.pool.connect();
  try {
    const { rows } = await c.query('SELECT pg_try_advisory_lock(777001) AS ok');
    if (!rows[0].ok) return false;
    try {
      await mailer.sendQueued(db);
      await processRefunds();
      await push();
      await reconcilePayments();
      if (daily) { await reminders(); await documentExpiry(); await expireAndClose(); await retention(); }
    } finally { await c.query('SELECT pg_advisory_unlock(777001)'); }
    return true;
  } finally { c.release(); }
}

function start(log = console) {
  let n = 0;
  const tick = () => cycle({ daily: n++ % 60 === 0 }).catch((e) => log.error?.(e, 'worker cycle failed'));
  tick();
  return setInterval(tick, 60_000);
}

if (require.main === module) {
  db.migrate().then(() => { console.log(`Davylen worker (${config.env}) started`); start(); });
}

module.exports = { cycle, start, reminders, documentExpiry, expireAndClose, retention, push, reconcilePayments };
