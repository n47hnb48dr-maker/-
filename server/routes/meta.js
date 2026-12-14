'use strict';
const { str, obj } = require('../lib/http');
const { getSetting } = require('../lib/settings');
const pdok = require('../integrations/pdok');
const mollie = require('../integrations/mollie');
const deepl = require('../integrations/deepl');
const webpush = require('../integrations/webpush');
const kvk = require('../integrations/kvk');
const { CHECKLIST } = require('./execution');
const pkg = require('../../package.json');

module.exports = async function routes(app) {
  const { db, config } = app;

  app.get('/health', async () => {
    await db.query('SELECT 1');
    return { ok: true, env: config.env, version: pkg.version };
  });

  // Public configuration for the web client.
  app.get('/meta', async () => ({
    env: config.env,
    version: pkg.version,
    categories: await db.many(db, 'SELECT code, names FROM categories WHERE active ORDER BY sort'),
    taxRules: await db.many(db, 'SELECT code, rate_pct, reverse_charge, description, needs_confirmation FROM tax_rules WHERE active ORDER BY rate_pct DESC'),
    plans: await db.many(db, 'SELECT code, name, price_month_cents, fee_pct, max_crews, max_members, features FROM plans WHERE active ORDER BY sort'),
    defaultFeePct: Number(await getSetting(db, 'default_fee_pct', 10)),
    legalEntity: await getSetting(db, 'legal_entity', {}),
    contractTemplateApproved: (await getSetting(db, 'contract_template_approved', false)) === true,
    checklist: CHECKLIST,
    integrations: {
      payments: mollie.enabled(), paymentsTestmode: config.mollie.testmode, subscriptions: mollie.platformEnabled(),
      translation: deepl.enabled(), push: webpush.enabled(), kvk: kvk.enabled(), captcha: !!config.turnstile.siteKey,
    },
    map: config.map,
    vapidPublicKey: config.vapid.publicKey || null,
    turnstileSiteKey: config.turnstile.siteKey || null,
  }));

  app.get('/geo/search', { schema: { querystring: obj({ q: str(120) }, ['q']) }, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => pdok.search(req.query.q));
};
