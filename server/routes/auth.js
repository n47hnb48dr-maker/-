'use strict';
const { hashPassword, verifyPassword, DUMMY_HASH, randomToken, sha256, encrypt, decrypt, verifyTotp, newTotpSecret } = require('../lib/crypto');
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { queueEmail } = require('../lib/notify');
const { requireUser, str, bool, body } = require('../lib/http');
const { staffPerms, effectivePermissions } = require('../lib/permissions');
const texts = require('../../shared/texts');

const LOCALES = texts.LANGS;
const DISPOSABLE = new Set(['mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com', 'yopmail.com', 'trashmail.com', 'sharklasers.com', 'getnada.com', 'dispostable.com', 'maildrop.cc']);
const COMMON = new Set(['password123', 'wachtwoord1', 'qwerty12345', '1234567890', 'welkom12345', 'password1234', 'davylen123']);
const TERMS_VERSION = '2026-12-concept';

function checkPassword(pw, email) {
  if (typeof pw !== 'string' || pw.length < 10 || pw.length > 200) fail('auth.password_weak');
  if (COMMON.has(pw.toLowerCase()) || /^(.)\1+$/.test(pw)) fail('auth.password_weak');
  const local = String(email || '').split('@')[0].toLowerCase();
  if (local.length >= 4 && pw.toLowerCase().includes(local)) fail('auth.password_weak');
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 2) fail('auth.password_weak');
}

async function verifyCaptcha(config, token, ip) {
  if (!config.turnstile.secret) return true; // not configured: rely on honeypot, timing and rate limits
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body: new URLSearchParams({ secret: config.turnstile.secret, response: token || '', remoteip: ip }),
    });
    return (await res.json()).success === true;
  } catch { return false; }
}

async function createSession(c, reply, app, user, req, mfaPassed) {
  const token = randomToken(32), csrf = randomToken(24);
  const days = app.config.sessionDays;
  await c.query(`INSERT INTO sessions(user_id, token_hash, csrf_token, mfa_passed, device, ip_hash, expires_at)
    VALUES ($1,$2,$3,$4,$5,$6, now() + ($7 || ' days')::interval)`,
  [user.id, sha256(token), csrf, mfaPassed, String(req.headers['user-agent'] || '').slice(0, 200), req.ipHash, String(days)]);
  reply.setCookie(app.sessionCookie, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: app.config.isProd, maxAge: days * 86400 });
  return csrf;
}

async function emailToken(c, userId, purpose, hours) {
  const token = randomToken(32);
  await c.query(`INSERT INTO email_tokens(user_id, purpose, token_hash, expires_at) VALUES ($1,$2,$3, now() + ($4 || ' hours')::interval)`,
    [userId, purpose, sha256(token), String(hours)]);
  return token;
}

async function useToken(c, token, purpose) {
  const t = (await c.query(`UPDATE email_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
      RETURNING user_id`, [sha256(String(token || '')), purpose])).rows[0];
  if (!t) fail('auth.token_invalid');
  return t.user_id;
}

module.exports = async function routes(app) {
  const { db, config } = app;
  const strict = { rateLimit: { max: config.rateLimit.authMax, timeWindow: '15 minutes' } };

  app.post('/auth/register', {
    config: strict,
    ...body({ email: str(254, { format: 'email' }), password: str(200), name: str(100, { minLength: 2 }), locale: str(2), acceptTerms: bool,
      website: str(200), startedAt: { type: 'integer' }, captchaToken: str(4000) }, ['email', 'password', 'name', 'acceptTerms']),
  }, async (req) => {
    const b = req.body;
    // Bot protection: honeypot, minimum fill time, optional CAPTCHA, disposable domains, rate limit.
    if (b.website) fail('auth.bot_suspected');
    if (b.startedAt && Date.now() - b.startedAt < 2500) fail('auth.bot_suspected');
    if (!(await verifyCaptcha(config, b.captchaToken, req.ip))) fail('auth.captcha_failed');
    if (!b.acceptTerms) fail('auth.terms_required');
    const email = b.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail('validation');
    if (DISPOSABLE.has(email.split('@')[1])) fail('auth.email_disposable');
    checkPassword(b.password, email);
    const locale = LOCALES.includes(b.locale) ? b.locale : 'nl';
    await db.tx(async (c) => {
      const existing = (await c.query(`SELECT id FROM users WHERE lower(email) = $1 AND status <> 'deleted'`, [email])).rows[0];
      if (existing) {
        // Same response as for a new account (no account enumeration); tell the owner by e-mail.
        await queueEmail(c, email, 'reset', texts.email('reset_subject', locale), texts.email('reset_body', locale, { url: `${config.publicUrl}/#forgot` }));
        return;
      }
      const u = (await c.query(`INSERT INTO users(email, password_hash, name, locale, terms_version, terms_accepted_at) VALUES ($1,$2,$3,$4,$5, now()) RETURNING id`,
        [email, hashPassword(b.password), b.name.trim(), locale, TERMS_VERSION])).rows[0];
      const token = await emailToken(c, u.id, 'verify', 24);
      await queueEmail(c, email, 'verify', texts.email('verify_subject', locale), texts.email('verify_body', locale, { url: `${config.publicUrl}/#verify/${token}` }));
      await audit(c, { user: u.id, action: 'user.register', entity: 'user', id: u.id, ip: req.ipHash });
    });
    return { ok: true, needsVerification: true };
  });

  app.post('/auth/verify-email', { config: strict, ...body({ token: str(100) }, ['token']) }, async (req) => {
    await db.tx(async (c) => {
      const userId = await useToken(c, req.body.token, 'verify');
      await c.query('UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [userId]);
      await audit(c, { user: userId, action: 'user.email_verified', entity: 'user', id: userId, ip: req.ipHash });
    });
    return { ok: true };
  });

  app.post('/auth/resend-verification', { config: strict, ...body({ email: str(254) }, ['email']) }, async (req) => {
    await db.tx(async (c) => {
      const u = (await c.query(`SELECT id, email, locale FROM users WHERE lower(email) = lower($1) AND status = 'active' AND email_verified_at IS NULL`, [req.body.email])).rows[0];
      if (!u) return;
      const token = await emailToken(c, u.id, 'verify', 24);
      await queueEmail(c, u.email, 'verify', texts.email('verify_subject', u.locale), texts.email('verify_body', u.locale, { url: `${config.publicUrl}/#verify/${token}` }));
    });
    return { ok: true };
  });

  app.post('/auth/login', { config: strict, ...body({ email: str(254), password: str(200) }, ['email', 'password']) }, async (req, reply) => {
    // The failed-attempt counter is committed in its own transaction, so that the
    // error response below does not roll it back.
    const failed = await db.tx(async (c) => {
      const u = (await c.query(`SELECT * FROM users WHERE lower(email) = lower($1) AND status <> 'deleted'`, [req.body.email.trim()])).rows[0];
      const ok = verifyPassword(req.body.password, u ? u.password_hash : DUMMY_HASH);
      if (u && u.locked_until && new Date(u.locked_until) > new Date()) return 'locked';
      if (u && ok) return null;
      if (u) {
        await c.query(`UPDATE users SET failed_logins = failed_logins + 1,
            locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id = $1`, [u.id]);
        await audit(c, { user: u.id, action: 'auth.login_failed', entity: 'user', id: u.id, ip: req.ipHash });
      }
      return 'invalid';
    });
    if (failed === 'locked') fail('auth.locked', 429);
    if (failed) fail('auth.invalid_credentials', 401);
    return db.tx(async (c) => {
      const u = (await c.query(`SELECT * FROM users WHERE lower(email) = lower($1) AND status <> 'deleted'`, [req.body.email.trim()])).rows[0];
      if (u.status === 'blocked') fail('auth.blocked', 403);
      if (!u.email_verified_at) fail('auth.email_not_verified', 403);
      await c.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id]);
      const csrf = await createSession(c, reply, app, u, req, !u.totp_enabled);
      await audit(c, { user: u.id, action: 'auth.login', entity: 'user', id: u.id, ip: req.ipHash, data: { mfa: u.totp_enabled } });
      return { ok: true, mfaRequired: u.totp_enabled, csrf };
    });
  });

  app.post('/auth/2fa/login', { config: strict, ...body({ code: str(20), recoveryCode: str(40) }) }, async (req) => {
    const s = req.session;
    if (!s || s.mfa_passed) fail('auth.required', 401);
    return db.tx(async (c) => {
      const u = (await c.query('SELECT id, totp_secret_enc, recovery_codes_hash FROM users WHERE id = $1 FOR UPDATE', [s.user_id])).rows[0];
      let ok = false;
      if (req.body.code) ok = verifyTotp(decrypt(u.totp_secret_enc), req.body.code);
      else if (req.body.recoveryCode) {
        const h = sha256(req.body.recoveryCode.trim().toUpperCase());
        if (u.recovery_codes_hash.includes(h)) {
          ok = true;
          await c.query('UPDATE users SET recovery_codes_hash = array_remove(recovery_codes_hash, $2) WHERE id = $1', [u.id, h]);
        }
      }
      if (!ok) {
        await audit(c, { user: u.id, action: 'auth.2fa_failed', entity: 'user', id: u.id, ip: req.ipHash });
        fail('auth.2fa_invalid', 401);
      }
      await c.query('UPDATE sessions SET mfa_passed = true WHERE id = $1', [s.id]);
      await audit(c, { user: u.id, action: 'auth.2fa_passed', entity: 'user', id: u.id, ip: req.ipHash });
      return { ok: true };
    });
  });

  app.post('/auth/logout', async (req, reply) => {
    if (req.session) await db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [req.session.id]);
    reply.clearCookie(app.sessionCookie, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    if (!req.user) return { user: null, mfaPending: !!(req.session && !req.session.mfa_passed), csrf: req.session?.csrf_token || null, env: config.env };
    return {
      user: req.user,
      staff: staffPerms(req.user),
      memberships: req.memberships.map((m) => ({ ...m, permissions: effectivePermissions(m) })),
      csrf: req.session.csrf_token,
      env: config.env,
    };
  });

  app.post('/auth/password/forgot', { config: strict, ...body({ email: str(254) }, ['email']) }, async (req) => {
    await db.tx(async (c) => {
      const u = (await c.query(`SELECT id, email, locale FROM users WHERE lower(email) = lower($1) AND status = 'active'`, [req.body.email.trim()])).rows[0];
      if (!u) return;
      const token = await emailToken(c, u.id, 'reset', 1);
      await queueEmail(c, u.email, 'reset', texts.email('reset_subject', u.locale), texts.email('reset_body', u.locale, { url: `${config.publicUrl}/#reset/${token}` }));
      await audit(c, { user: u.id, action: 'auth.reset_requested', entity: 'user', id: u.id, ip: req.ipHash });
    });
    return { ok: true };
  });

  app.post('/auth/password/reset', { config: strict, ...body({ token: str(100), password: str(200) }, ['token', 'password']) }, async (req) => {
    await db.tx(async (c) => {
      const userId = await useToken(c, req.body.token, 'reset');
      const u = (await c.query('SELECT email FROM users WHERE id = $1', [userId])).rows[0];
      checkPassword(req.body.password, u.email);
      await c.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL, email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [userId, hashPassword(req.body.password)]);
      await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await audit(c, { user: userId, action: 'auth.password_reset', entity: 'user', id: userId, ip: req.ipHash });
    });
    return { ok: true };
  });

  app.post('/auth/password/change', body({ current: str(200), password: str(200) }, ['current', 'password']), async (req) => {
    const user = requireUser(req, { verified: false });
    await db.tx(async (c) => {
      const u = (await c.query('SELECT password_hash FROM users WHERE id = $1', [user.id])).rows[0];
      if (!verifyPassword(req.body.current, u.password_hash)) fail('auth.invalid_credentials', 401);
      checkPassword(req.body.password, user.email);
      await c.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, hashPassword(req.body.password)]);
      await c.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [user.id, req.session.id]);
      await audit(c, { user: user.id, action: 'auth.password_changed', entity: 'user', id: user.id, ip: req.ipHash });
    });
    return { ok: true };
  });

  // ── Two-factor authentication (TOTP) ──
  app.post('/auth/2fa/setup', async (req) => {
    const user = requireUser(req, { verified: false });
    if (user.totp_enabled) fail('auth.2fa_already_enabled');
    const secret = newTotpSecret();
    await db.query('UPDATE users SET totp_secret_enc = $2 WHERE id = $1', [user.id, encrypt(secret)]);
    const label = encodeURIComponent(`Davylen:${user.email}`);
    const otpauth = `otpauth://totp/${label}?secret=${secret}&issuer=Davylen&algorithm=SHA1&digits=6&period=30`;
    // QR code rendered on the server (no third-party QR service sees the secret).
    const qrSvg = await require('qrcode').toString(otpauth, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { secret, otpauth, qrSvg };
  });

  app.post('/auth/2fa/enable', body({ code: str(10) }, ['code']), async (req) => {
    const user = requireUser(req, { verified: false });
    return db.tx(async (c) => {
      const u = (await c.query('SELECT totp_secret_enc, totp_enabled FROM users WHERE id = $1 FOR UPDATE', [user.id])).rows[0];
      if (u.totp_enabled || !u.totp_secret_enc) fail('auth.2fa_setup_missing');
      if (!verifyTotp(decrypt(u.totp_secret_enc), req.body.code)) fail('auth.2fa_invalid');
      const codes = Array.from({ length: 10 }, () => randomToken(6).replace(/[-_]/g, 'X').slice(0, 8).toUpperCase());
      await c.query('UPDATE users SET totp_enabled = true, recovery_codes_hash = $2 WHERE id = $1', [user.id, codes.map(sha256)]);
      await c.query('UPDATE sessions SET mfa_passed = true WHERE id = $1', [req.session.id]);
      await audit(c, { user: user.id, action: 'auth.2fa_enabled', entity: 'user', id: user.id, ip: req.ipHash });
      return { ok: true, recoveryCodes: codes };
    });
  });

  app.post('/auth/2fa/disable', body({ password: str(200), code: str(10) }, ['password', 'code']), async (req) => {
    const user = requireUser(req, { verified: false });
    if (user.platform_role && config.requireStaff2fa) fail('auth.staff_2fa_required', 403);
    await db.tx(async (c) => {
      const u = (await c.query('SELECT password_hash, totp_secret_enc FROM users WHERE id = $1', [user.id])).rows[0];
      if (!verifyPassword(req.body.password, u.password_hash) || !verifyTotp(decrypt(u.totp_secret_enc), req.body.code)) fail('auth.invalid_credentials', 401);
      await c.query(`UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, recovery_codes_hash = '{}' WHERE id = $1`, [user.id]);
      await audit(c, { user: user.id, action: 'auth.2fa_disabled', entity: 'user', id: user.id, ip: req.ipHash });
    });
    return { ok: true };
  });

  // ── Active sessions ──
  app.get('/auth/sessions', async (req) => {
    const user = requireUser(req, { verified: false });
    const rows = await db.many(db, `SELECT id, device, created_at, last_seen_at, expires_at FROM sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [user.id]);
    return rows.map((r) => ({ ...r, current: r.id === req.session.id }));
  });
  app.delete('/auth/sessions/:id', async (req) => {
    const user = requireUser(req, { verified: false });
    await db.tx(async (c) => {
      const r = await c.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL', [req.params.id, user.id]);
      if (!r.rowCount) fail('not_found', 404);
      await audit(c, { user: user.id, action: 'auth.session_revoked', entity: 'session', id: req.params.id, ip: req.ipHash });
    });
    return { ok: true };
  });
  app.post('/auth/sessions/revoke-others', async (req) => {
    const user = requireUser(req, { verified: false });
    const r = await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [user.id, req.session.id]);
    return { ok: true, revoked: r.rowCount };
  });
};

module.exports.checkPassword = checkPassword;
module.exports.TERMS_VERSION = TERMS_VERSION;
