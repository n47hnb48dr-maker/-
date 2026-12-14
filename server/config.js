'use strict';
// Central configuration. Values come from environment variables (see .env.example).
// APP_ENV separates the three environments: demo | test | production.
const fs = require('node:fs');
const path = require('node:path');

const envFile = process.env.DAVYLEN_ENV_FILE || path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') process.loadEnvFile(envFile);

const env = process.env;
const APP_ENV = env.APP_ENV || (env.NODE_ENV === 'test' ? 'test' : 'demo');
if (!['demo', 'test', 'production'].includes(APP_ENV)) throw new Error('APP_ENV must be demo, test or production');

const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(String(v).toLowerCase()));
const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));

const DEV_KEY = Buffer.alloc(32, 7).toString('base64'); // only for demo/test

const config = {
  env: APP_ENV,
  isProd: APP_ENV === 'production',
  isTest: APP_ENV === 'test',
  isDemo: APP_ENV === 'demo',
  port: int(env.PORT, 8080),
  host: env.HOST || '127.0.0.1',
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${int(env.PORT, 8080)}`).replace(/\/$/, ''),
  trustProxy: bool(env.TRUST_PROXY, false),
  databaseUrl: env.DATABASE_URL || (APP_ENV === 'test'
    ? 'postgres://davylen:davylen@127.0.0.1:5432/davylen_test'
    : 'postgres://davylen:davylen@127.0.0.1:5432/davylen_dev'),
  dbPoolMax: int(env.DB_POOL_MAX, 10),
  sessionSecret: env.SESSION_SECRET || 'dev-only-session-secret-change-me',
  encryptionKey: (() => {
    const k = Buffer.from(env.DATA_ENCRYPTION_KEY || DEV_KEY, 'base64');
    // demo/test hosts may generate a key of another length: derive 32 bytes from it there.
    // Production refuses to start unless the key is exactly 32 bytes (validateForProduction).
    return k.length === 32 || APP_ENV === 'production' ? k : require('node:crypto').createHash('sha256').update(env.DATA_ENCRYPTION_KEY).digest();
  })(),
  sessionDays: int(env.SESSION_DAYS, 30),
  storageDir: env.STORAGE_DIR || path.join(__dirname, '..', 'storage', APP_ENV),
  maxUploadMb: int(env.MAX_UPLOAD_MB, 25),
  mail: {
    transport: env.MAIL_TRANSPORT || 'log', // log | smtp
    smtpUrl: env.SMTP_URL || '',
    from: env.MAIL_FROM || 'Davylen <no-reply@davylen.example>',
  },
  // Base map. Default: PDOK BRT-Achtergrondkaart (Dutch government, open data, CC BY 4.0 Kadaster).
  map: {
    tileUrl: env.MAP_TILE_URL || 'https://service.pdok.nl/brt/achtergrondkaart/wmts/v2_0/standaard/EPSG:3857/{z}/{x}/{y}.png',
    attribution: env.MAP_ATTRIBUTION || 'Kaartgegevens © Kadaster (BRT-Achtergrondkaart)',
    maxZoom: int(env.MAP_MAX_ZOOM, 19),
  },
  mollie: {
    apiUrl: (env.MOLLIE_API_URL || 'https://api.mollie.com').replace(/\/$/, ''),
    oauthUrl: (env.MOLLIE_OAUTH_URL || 'https://my.mollie.com/oauth2/authorize'),
    clientId: env.MOLLIE_CLIENT_ID || '',
    clientSecret: env.MOLLIE_CLIENT_SECRET || '',
    testmode: bool(env.MOLLIE_TESTMODE, true),
    webhookUrl: env.MOLLIE_WEBHOOK_URL || '',
  },
  kvk: { apiUrl: (env.KVK_API_URL || 'https://api.kvk.nl/api/v1').replace(/\/$/, ''), apiKey: env.KVK_API_KEY || '' },
  vies: { apiUrl: (env.VIES_API_URL || 'https://ec.europa.eu/taxation_customs/vies/rest-api').replace(/\/$/, ''), enabled: bool(env.VIES_ENABLED, APP_ENV !== 'test') },
  pdok: { url: (env.PDOK_URL || 'https://api.pdok.nl/bzk/locatieserver/search/v3_1').replace(/\/$/, ''), enabled: bool(env.PDOK_ENABLED, APP_ENV !== 'test') },
  deepl: { apiUrl: (env.DEEPL_API_URL || 'https://api-free.deepl.com/v2').replace(/\/$/, ''), apiKey: env.DEEPL_API_KEY || '' },
  weather: { url: (env.WEATHER_API_URL || 'https://api.open-meteo.com/v1/forecast'), enabled: bool(env.WEATHER_ENABLED, APP_ENV !== 'test') },
  vapid: { publicKey: env.VAPID_PUBLIC_KEY || '', privateKey: env.VAPID_PRIVATE_KEY || '', subject: env.VAPID_SUBJECT || 'mailto:support@davylen.example' },
  turnstile: { secret: env.TURNSTILE_SECRET || '', siteKey: env.TURNSTILE_SITEKEY || '' },
  rateLimit: { max: int(env.RATE_LIMIT_MAX, APP_ENV === 'test' ? 100000 : 300), authMax: int(env.RATE_LIMIT_AUTH_MAX, APP_ENV === 'test' ? 100000 : 10) },
  requireStaff2fa: bool(env.REQUIRE_STAFF_2FA, true),
  workerInProcess: bool(env.WORKER_IN_PROCESS, APP_ENV === 'demo'),
};

config.validateForProduction = function validateForProduction() {
  if (!config.isProd) return [];
  const problems = [];
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) problems.push('SESSION_SECRET (min 32 chars)');
  if (!env.DATA_ENCRYPTION_KEY || config.encryptionKey.length !== 32) problems.push('DATA_ENCRYPTION_KEY (32 bytes, base64)');
  if (!env.DATABASE_URL) problems.push('DATABASE_URL');
  if (config.mail.transport !== 'smtp' || !config.mail.smtpUrl) problems.push('MAIL_TRANSPORT=smtp + SMTP_URL');
  if (!config.publicUrl.startsWith('https://')) problems.push('PUBLIC_URL must use https://');
  return problems;
};

module.exports = config;
