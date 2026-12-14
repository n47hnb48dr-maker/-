'use strict';
// Mollie Connect (marketplace) adapter.
// Money flow: the client pays the contractor's own Mollie account; Davylen receives only its
// commission as an "application fee". Davylen therefore never holds client money on its own
// account. A payment is marked paid ONLY after the status has been fetched from the Mollie API
// (webhook or explicit refresh) — never on the client's word or a redirect.
// Until a live Mollie account is connected, MOLLIE_TESTMODE=true uses Mollie's official test mode.
const config = require('../config');
const { call } = require('./http');
const { encrypt, decrypt } = require('../lib/crypto');
const { fail } = require('../lib/errors');

const SCOPES = 'payments.read payments.write refunds.read refunds.write organizations.read profiles.read onboarding.read';
const enabled = () => !!(config.mollie.clientId && config.mollie.clientSecret);
const redirectUri = () => `${config.publicUrl}/api/payments/connect/callback`;
const amount = (cents) => ({ currency: 'EUR', value: (cents / 100).toFixed(2) });
const cents = (a) => Math.round(Number(a?.value || 0) * 100);

function authorizeUrl(state) {
  const p = new URLSearchParams({ client_id: config.mollie.clientId, redirect_uri: redirectUri(), state, scope: SCOPES, response_type: 'code', approval_prompt: 'auto' });
  return `${config.mollie.oauthUrl}?${p}`;
}

async function tokenRequest(params) {
  const basic = Buffer.from(`${config.mollie.clientId}:${config.mollie.clientSecret}`).toString('base64');
  const t = await call(`${config.mollie.apiUrl}/oauth2/tokens`, {
    method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params),
  }, { code: 'payments.provider_error' });
  return { access: t.access_token, refresh: t.refresh_token, expiresAt: Date.now() + (t.expires_in || 3600) * 1000 };
}
const exchange = (code) => tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });

async function tokenFor(c, companyId) {
  const row = (await c.query('SELECT mollie_tokens_enc FROM companies WHERE id = $1', [companyId])).rows[0];
  if (!row?.mollie_tokens_enc) fail('payments.contractor_not_connected', 409);
  let tok = JSON.parse(decrypt(row.mollie_tokens_enc));
  if (tok.expiresAt - 60_000 < Date.now()) {
    tok = { ...(await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh })), refresh: tok.refresh };
    await c.query('UPDATE companies SET mollie_tokens_enc = $2 WHERE id = $1', [companyId, encrypt(JSON.stringify(tok))]);
  }
  return tok.access;
}

const api = (token, method, path, body) => call(`${config.mollie.apiUrl}/v2${path}`, {
  method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
}, { code: 'payments.provider_error' });
const tm = () => (config.mollie.testmode ? 'testmode=true' : '');

async function accountInfo(token) {
  const org = await api(token, 'GET', '/organizations/me');
  const profiles = await api(token, 'GET', `/profiles?${tm()}`).catch(() => null);
  const onboarding = await api(token, 'GET', '/onboarding/me').catch(() => null);
  return {
    orgId: org.id,
    profileId: profiles?._embedded?.profiles?.[0]?.id || null,
    canReceivePayments: !!onboarding?.canReceivePayments,
    canReceiveSettlements: !!onboarding?.canReceiveSettlements,
    onboardingStatus: onboarding?.status || null,
  };
}

async function createPayment(token, { amountCents, feeCents, description, redirectUrl, webhookUrl, metadata, profileId, method }) {
  const body = {
    amount: amount(amountCents), description: description.slice(0, 255), redirectUrl, webhookUrl, metadata, profileId,
    applicationFee: feeCents > 0 ? { amount: amount(feeCents), description: 'Davylen platformcommissie' } : undefined,
    testmode: config.mollie.testmode || undefined,
    method: method || ['ideal', 'creditcard', 'banktransfer', 'bancontact'],
  };
  const p = await api(token, 'POST', '/payments', body);
  return { id: p.id, status: p.status, checkoutUrl: p._links?.checkout?.href || null, mode: p.mode };
}

async function getPayment(token, id) {
  const p = await api(token, 'GET', `/payments/${encodeURIComponent(id)}?${tm()}`);
  return { id: p.id, status: p.status, method: p.method, mode: p.mode, amount: cents(p.amount), refunded: cents(p.amountRefunded), paidAt: p.paidAt || null, details: p.details?.failureReason || null };
}

async function createRefund(token, paymentId, amountCents, description) {
  const r = await api(token, 'POST', `/payments/${encodeURIComponent(paymentId)}/refunds`, { amount: amount(amountCents), description: description.slice(0, 140), testmode: config.mollie.testmode || undefined });
  return { id: r.id, status: r.status };
}
async function getRefund(token, paymentId, refundId) {
  const r = await api(token, 'GET', `/payments/${encodeURIComponent(paymentId)}/refunds/${encodeURIComponent(refundId)}?${tm()}`);
  return { id: r.id, status: r.status };
}

// Platform's own Mollie account (subscriptions billed by Davylen itself).
const platformEnabled = () => !!process.env.MOLLIE_PLATFORM_API_KEY;
const platformApi = (method, path, body) => api(process.env.MOLLIE_PLATFORM_API_KEY, method, path, body);

module.exports = { enabled, authorizeUrl, exchange, tokenFor, accountInfo, createPayment, getPayment, createRefund, getRefund, platformEnabled, platformApi, amount, cents };
