'use strict';
const { verifyPassword, verifyTotp, decrypt, hashPassword, randomToken } = require('../lib/crypto');
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { queueEmail } = require('../lib/notify');
const { requireUser, str, bool, body } = require('../lib/http');
const texts = require('../../shared/texts');

const ACTIVE_DEAL = ['contractor_selected', 'contract_confirmed', 'booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted'];

module.exports = async function routes(app) {
  const { db } = app;

  app.patch('/account', body({ name: str(100, { minLength: 2 }), phone: str(30), locale: str(2), notifyEmail: bool, notifyPush: bool }), async (req) => {
    const user = requireUser(req, { verified: false });
    const b = req.body;
    if (b.locale && !texts.LANGS.includes(b.locale)) fail('validation');
    await db.tx(async (c) => {
      await c.query(`UPDATE users SET name = coalesce($2, name), phone = coalesce($3, phone), locale = coalesce($4, locale),
          notify_email = coalesce($5, notify_email), notify_push = coalesce($6, notify_push) WHERE id = $1`,
      [user.id, b.name ?? null, b.phone ?? null, b.locale ?? null, b.notifyEmail ?? null, b.notifyPush ?? null]);
      await audit(c, { user: user.id, action: 'user.updated', entity: 'user', id: user.id, data: { fields: Object.keys(b) } });
    });
    return { ok: true };
  });

  // GDPR art. 15/20: machine-readable copy of the personal data we hold about the user.
  app.get('/account/export', async (req, reply) => {
    const user = requireUser(req, { verified: false });
    const q = (sql, p = [user.id]) => db.many(db, sql, p);
    const data = {
      generated_at: new Date().toISOString(),
      user: (await q('SELECT id, email, name, phone, locale, email_verified_at, totp_enabled, notify_email, notify_push, terms_version, terms_accepted_at, created_at FROM users WHERE id = $1'))[0],
      memberships: await q('SELECT m.company_id, c.trade_name, m.role, m.permissions, m.created_at FROM company_members m JOIN companies c ON c.id = m.company_id WHERE m.user_id = $1'),
      sessions: await q('SELECT device, created_at, last_seen_at, expires_at, revoked_at FROM sessions WHERE user_id = $1'),
      notifications: await q('SELECT type, data, read_at, created_at FROM notifications WHERE user_id = $1'),
      messages_sent: await q('SELECT conversation_id, kind, body, created_at FROM messages WHERE sender_user = $1 AND deleted_at IS NULL'),
      reviews_written: await q('SELECT job_id, overall, text, created_at FROM reviews WHERE author_user = $1'),
      contract_signatures: await q('SELECT contract_version_id, signer_name, signed_at FROM contract_signatures WHERE user_id = $1'),
      consents: await q('SELECT categories, policy_version, created_at FROM consent_records WHERE user_id = $1'),
      reports_filed: await q('SELECT target_type, reason, text, status, created_at FROM abuse_reports WHERE reporter_user = $1'),
      audit_trail: await q('SELECT at, action, entity_type, entity_id FROM audit_log WHERE actor_user = $1 ORDER BY id'),
    };
    await db.tx(async (c) => {
      await c.query(`INSERT INTO data_requests(user_id, kind, status, completed_at) VALUES ($1,'export','completed', now())`, [user.id]);
      await audit(c, { user: user.id, action: 'gdpr.export', entity: 'user', id: user.id, ip: req.ipHash });
    });
    reply.header('Content-Disposition', 'attachment; filename="davylen-mijn-gegevens.json"');
    return data;
  });

  // GDPR art. 17: deletion. Personal data is anonymised; records with a legal retention duty
  // (contracts, invoices, payments) stay, linked to the anonymised account.
  app.post('/account/delete', body({ password: str(200), code: str(10), confirm: bool }, ['password', 'confirm']), async (req, reply) => {
    const user = requireUser(req, { verified: false });
    if (!req.body.confirm) fail('validation');
    await db.tx(async (c) => {
      const u = (await c.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [user.id])).rows[0];
      if (!verifyPassword(req.body.password, u.password_hash)) fail('auth.invalid_credentials', 401);
      if (u.totp_enabled && !verifyTotp(decrypt(u.totp_secret_enc), req.body.code)) fail('auth.2fa_invalid', 401);
      const owned = (await c.query(`SELECT company_id FROM company_members m WHERE user_id = $1 AND role = 'owner'
          AND NOT EXISTS (SELECT 1 FROM company_members o WHERE o.company_id = m.company_id AND o.role = 'owner' AND o.user_id <> $1)`, [user.id])).rows.map((r) => r.company_id);
      if (owned.length) {
        const busy = (await c.query(`SELECT 1 FROM jobs WHERE (company_id = ANY($1) OR contractor_company_id = ANY($1)) AND status = ANY($2) LIMIT 1`, [owned, ACTIVE_DEAL])).rows.length
          || (await c.query(`SELECT 1 FROM disputes d JOIN jobs j ON j.id = d.job_id WHERE (j.company_id = ANY($1) OR j.contractor_company_id = ANY($1)) AND d.status NOT IN ('resolved','closed') LIMIT 1`, [owned])).rows.length;
        if (busy) fail('account.active_deals', 409);
        await c.query(`UPDATE companies SET deleted_at = now(), mollie_tokens_enc = NULL, bio = NULL WHERE id = ANY($1)`, [owned]);
        await c.query(`UPDATE jobs SET status = 'cancelled' WHERE company_id = ANY($1) AND status IN ('draft','published','offers_received')`, [owned]);
      }
      await queueEmail(c, u.email, 'deleted', texts.email('deleted_subject', u.locale), texts.email('deleted_body', u.locale));
      await c.query('DELETE FROM company_members WHERE user_id = $1', [user.id]);
      await c.query('DELETE FROM push_subscriptions WHERE user_id = $1', [user.id]);
      await c.query('DELETE FROM notifications WHERE user_id = $1', [user.id]);
      await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1', [user.id]);
      await c.query(`UPDATE users SET status = 'deleted', deleted_at = now(), email = $2, name = 'Verwijderde gebruiker', phone = NULL,
          password_hash = $3, totp_secret_enc = NULL, totp_enabled = false, recovery_codes_hash = '{}' WHERE id = $1`,
      [user.id, `deleted+${user.id}@invalid.davylen`, hashPassword(randomToken(24))]);
      await c.query(`INSERT INTO data_requests(user_id, kind, status, completed_at) VALUES ($1,'delete','completed', now())`, [user.id]);
      await audit(c, { user: user.id, action: 'gdpr.delete', entity: 'user', id: user.id, ip: req.ipHash, data: { companies: owned } });
    });
    reply.clearCookie(app.sessionCookie, { path: '/' });
    return { ok: true };
  });

  // Cookie consent is stored in the browser; a copy is recorded for accountability.
  app.post('/consent', body({ categories: { type: 'array', items: str(20), maxItems: 5 }, policyVersion: str(30), anonId: str(64) }, ['categories', 'policyVersion']), async (req) => {
    await db.query('INSERT INTO consent_records(user_id, anon_id, categories, policy_version) VALUES ($1,$2,$3,$4)',
      [req.user?.id || null, req.body.anonId || null, req.body.categories.filter((x) => ['necessary', 'preferences', 'analytics'].includes(x)), req.body.policyVersion]);
    return { ok: true };
  });

  app.post('/push/subscribe', body({ endpoint: str(1000), keys: { type: 'object', properties: { p256dh: str(200), auth: str(100) }, required: ['p256dh', 'auth'] } }, ['endpoint', 'keys']), async (req) => {
    const user = requireUser(req, { verified: false });
    if (!/^https:\/\//.test(req.body.endpoint)) fail('validation');
    await db.query(`INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4)
      ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
    [user.id, req.body.endpoint, req.body.keys.p256dh, req.body.keys.auth]);
    return { ok: true };
  });
  app.post('/push/unsubscribe', body({ endpoint: str(1000) }, ['endpoint']), async (req) => {
    const user = requireUser(req, { verified: false });
    await db.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [user.id, req.body.endpoint]);
    return { ok: true };
  });
};
