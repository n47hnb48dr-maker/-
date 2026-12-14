'use strict';
// Notifications: stored in the database (in-app list), published in real time via
// PostgreSQL NOTIFY (delivered on COMMIT, works across several app servers), and queued
// for e-mail through a transactional outbox. Push is sent by the worker.
const texts = require('../../shared/texts');
const config = require('../config');

const EMAIL_TYPES = new Set(['offer_received', 'contractor_selected', 'job_invitation', 'contract_ready', 'booked', 'schedule_proposed',
  'cancel_requested', 'work_submitted', 'revision_requested', 'work_accepted', 'payment_due', 'payment_received', 'payment_failed',
  'refund_update', 'change_order_proposed', 'dispute_opened', 'dispute_update', 'warranty_claim', 'verification_update',
  'document_expiring', 'document_expired', 'reminder_start', 'weather_warning', 'new_message']);

async function queueEmail(c, to, template, subject, body) {
  await c.query('INSERT INTO email_outbox(to_email, template, subject, body) VALUES ($1,$2,$3,$4)', [to, template, subject, body]);
}

/** Notifies users. `to` is { users: [ids] } or { company: id, perm?: 'jobs' } or { staff: 'disputes' }. */
async function notify(c, to, type, data = {}) {
  let users;
  if (to.users) {
    users = (await c.query(`SELECT id, email, locale, notify_email FROM users WHERE id = ANY($1) AND status = 'active'`, [to.users])).rows;
  } else if (to.company) {
    users = (await c.query(
      `SELECT u.id, u.email, u.locale, u.notify_email, m.role, m.permissions FROM company_members m JOIN users u ON u.id = m.user_id
       WHERE m.company_id = $1 AND u.status = 'active'`, [to.company])).rows;
    if (to.perm) {
      const { effectivePermissions } = require('./permissions');
      users = users.filter((u) => effectivePermissions(u).includes(to.perm));
    }
  } else if (to.staff) {
    const { staffPerms } = require('./permissions');
    users = (await c.query(`SELECT id, email, locale, notify_email, platform_role, staff_permissions FROM users WHERE platform_role IS NOT NULL AND status = 'active'`)).rows
      .filter((u) => staffPerms(u).includes(to.staff));
  }
  for (const u of users || []) {
    if (to.exceptUser && u.id === to.exceptUser) continue;
    const { rows } = await c.query('INSERT INTO notifications(user_id, type, data) VALUES ($1,$2,$3) RETURNING id', [u.id, type, data]);
    await c.query('SELECT pg_notify($1, $2)', ['davylen_events', JSON.stringify({ u: u.id, t: 'notification', id: rows[0].id })]);
    if (u.notify_email && (EMAIL_TYPES.has(type) || to.staff)) {
      const title = texts.notification(type, u.locale, data);
      const url = `${config.publicUrl}/${data.jobId ? `#job/${data.jobId}` : ''}`;
      await queueEmail(c, u.email, `notify:${type}`, `Davylen · ${title}`, texts.email('notify_body', u.locale, { title, url }));
    }
  }
}

/** Real-time event without a stored notification (chat messages, read receipts). */
async function publish(c, userIds, event) {
  for (const u of userIds) await c.query('SELECT pg_notify($1, $2)', ['davylen_events', JSON.stringify({ u, ...event })]);
}

async function companyUserIds(c, companyId) {
  return (await c.query('SELECT user_id FROM company_members WHERE company_id = $1', [companyId])).rows.map((r) => r.user_id);
}

module.exports = { notify, publish, queueEmail, companyUserIds };
