'use strict';
const path = require('node:path');
const Fastify = require('fastify');
const config = require('./config');
const db = require('./db');
const { sha256, hmac } = require('./lib/crypto');
const { AppError } = require('./lib/errors');

const SESSION_COOKIE = config.isProd ? '__Host-dv_sid' : 'dv_sid';

async function loadSession(req) {
  req.user = null; req.session = null; req.memberships = [];
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return;
  const s = await db.one(db, `SELECT s.*, u.email, u.name, u.locale, u.status, u.email_verified_at, u.totp_enabled, u.platform_role, u.staff_permissions, u.phone, u.notify_email, u.notify_push
      FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [sha256(token)]);
  if (!s || s.status !== 'active') return;
  if (Date.now() - new Date(s.last_seen_at).getTime() > 5 * 60_000) {
    await db.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [s.id]);
  }
  req.session = s;
  if (!s.mfa_passed && s.totp_enabled) return; // half-authenticated: only 2FA endpoints work
  req.user = {
    id: s.user_id, email: s.email, name: s.name, locale: s.locale, email_verified: !!s.email_verified_at, totp_enabled: s.totp_enabled,
    platform_role: s.platform_role, staff_permissions: s.staff_permissions, phone: s.phone, notify_email: s.notify_email, notify_push: s.notify_push,
  };
  req.memberships = await db.many(db, `SELECT m.company_id, m.role, m.permissions, c.trade_name, c.mode AS company_mode, c.verification_status AS company_status
      FROM company_members m JOIN companies c ON c.id = m.company_id WHERE m.user_id = $1 AND c.deleted_at IS NULL ORDER BY m.created_at`, [s.user_id]);
}

async function build(opts = {}) {
  const app = Fastify({
    logger: opts.logger ?? (config.isTest ? false : { level: config.isProd ? 'info' : 'warn', redact: ['req.headers.cookie', 'req.headers.authorization'] }),
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  });

  app.decorateRequest('user', null);
  app.decorateRequest('session', null);
  app.decorateRequest('memberships', null);
  app.decorate('config', config);
  app.decorate('db', db);
  app.decorate('sessionCookie', SESSION_COOKIE);
  app.decorateRequest('ipHash', { getter() { return hmac(this.ip).slice(0, 32); } });

  await app.register(require('@fastify/cookie'));
  await app.register(require('@fastify/helmet'), {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...(config.turnstile.siteKey ? ['https://challenges.cloudflare.com'] : [])],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        frameSrc: config.turnstile.siteKey ? ['https://challenges.cloudflare.com'] : ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    hsts: config.isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    crossOriginEmbedderPolicy: false,
  });
  await app.register(require('@fastify/rate-limit'), {
    max: config.rateLimit.max, timeWindow: '1 minute',
    keyGenerator: (req) => req.ip,
    errorResponseBuilder: () => ({ statusCode: 429, error: 'rate_limited' }),
  });
  await app.register(require('@fastify/multipart'), { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 10, fields: 30 } });

  // Mollie posts webhooks as application/x-www-form-urlencoded.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body)));
  });

  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/')) return;
    await loadSession(req);
    const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (unsafe && !req.url.startsWith('/api/webhooks/')) {
      // CSRF: custom header (forces CORS preflight) + per-session token + Origin check.
      if (req.headers['x-requested-with'] !== 'davylen') throw new AppError('csrf.failed', 403);
      if (req.session && req.headers['x-csrf-token'] !== req.session.csrf_token) throw new AppError('csrf.failed', 403);
      const origin = req.headers.origin;
      if (origin && config.isProd && origin !== config.publicUrl) throw new AppError('csrf.failed', 403);
    }
  });
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    reply.header('X-Davylen-Env', config.env);
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.status(err.statusCode).send({ error: err.code, params: err.params });
    if (err.validation) return reply.status(400).send({ error: 'validation', details: err.validation.map((v) => `${v.instancePath || v.params?.missingProperty || ''} ${v.message}`) });
    if (err.statusCode === 429) return reply.status(429).send({ error: 'rate_limited' });
    if (err.code === 'FST_REQ_FILE_TOO_LARGE') return reply.status(413).send({ error: 'upload.too_large', params: { mb: config.maxUploadMb } });
    if (err.code === '23505') return reply.status(409).send({ error: 'conflict.duplicate' });
    if (err.code === '22P02') return reply.status(400).send({ error: 'validation' });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: 'request.invalid' });
    req.log.error(err);
    return reply.status(500).send({ error: 'server.error' });
  });

  for (const r of ['auth', 'account', 'companies', 'verification', 'documents', 'crews', 'jobs', 'offers', 'contracts',
    'execution', 'payments', 'invoices', 'chat', 'notifications', 'reviews', 'disputes', 'admin', 'meta']) {
    await app.register(require(`./routes/${r}`), { prefix: '/api' });
  }

  const root = path.join(__dirname, '..');
  await app.register(require('@fastify/static'), { root: path.join(root, 'web'), prefix: '/', index: ['index.html'] });
  await app.register(require('@fastify/static'), { root: path.join(root, 'shared'), prefix: '/shared/', decorateReply: false });
  await app.register(require('@fastify/static'), { root: path.join(root, 'legal'), prefix: '/legal/', decorateReply: false });
  await app.register(require('@fastify/static'), { root: path.join(root, 'node_modules', 'leaflet', 'dist'), prefix: '/vendor/leaflet/', decorateReply: false });
  await app.register(require('@fastify/static'), { root: path.join(root, 'node_modules', 'leaflet.markercluster', 'dist'), prefix: '/vendor/markercluster/', decorateReply: false });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found' });
    return reply.status(404).type('text/plain').send('Not found');
  });
  return app;
}

module.exports = { build, SESSION_COOKIE };
