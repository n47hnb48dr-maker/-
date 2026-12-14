'use strict';
const { fail, AppError } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { randomToken, sha256, encrypt } = require('../lib/crypto');
const { str, uuid, obj, idParam, today } = require('../lib/http');
const { requireCompany } = require('../lib/permissions');
const { setStatus } = require('../lib/jobs');
const { payable } = require('../lib/payments');
const { recompute } = require('../lib/verification');
const { issueForPayment, creditNoteForRefund, issueSubscription } = require('../lib/invoices');
const { taxRule } = require('../lib/money');
const { getSetting } = require('../lib/settings');
const db = require('../db');
const config = require('../config');
const mollie = require('../integrations/mollie');

const STATUS = { open: 'open', pending: 'pending', authorized: 'pending', paid: 'paid', failed: 'failed', expired: 'expired', canceled: 'canceled' };

/** After acceptance: when every non-cancelled payment is confirmed, the job is paid → warranty. */
async function completeIfPaid(c, job, userId) {
  const fresh = (await c.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [job.id])).rows[0];
  if (fresh.status !== 'accepted') return false;
  const open = (await c.query(`SELECT count(*) AS n FROM payments WHERE job_id = $1 AND status NOT IN ('paid','refunded','partially_refunded','canceled')`, [job.id])).rows[0].n;
  if (Number(open) > 0) return false;
  await setStatus(c, fresh, 'paid', { user: userId });
  if (fresh.warranty_until && fresh.warranty_until > today()) await setStatus(c, fresh, 'warranty', { user: userId, data: { until: fresh.warranty_until } });
  else await setStatus(c, fresh, 'closed', { user: userId });
  // Completed deals become verified experience in the contractor's CV.
  const client = (await c.query('SELECT trade_name FROM companies WHERE id = $1', [fresh.company_id])).rows[0];
  await c.query(`INSERT INTO experience_entries(company_id, partner, start_month, end_month, work, status, job_id) VALUES ($1,$2,$3,$4,$5,'verified',$6)`,
    [fresh.contractor_company_id, client.trade_name, fresh.start_date.slice(0, 7), fresh.end_date.slice(0, 7), fresh.title, fresh.id]);
  return true;
}

/** Fetches the authoritative status from the payment provider and applies it (idempotent). */
async function syncPayment(paymentId) {
  return db.tx(async (c) => {
    const p = (await c.query('SELECT p.*, k.contractor_company_id, k.client_company_id FROM payments p JOIN contracts k ON k.id = p.contract_id WHERE p.id = $1 FOR UPDATE OF p', [paymentId])).rows[0];
    if (!p?.provider_ref) return p;
    const token = await mollie.tokenFor(c, p.contractor_company_id);
    const remote = await mollie.getPayment(token, p.provider_ref);
    await c.query('INSERT INTO payment_events(provider, provider_ref, status, payload) VALUES ($1,$2,$3,$4)', ['mollie', p.provider_ref, remote.status, remote]);
    const job = (await c.query('SELECT * FROM jobs WHERE id = $1', [p.job_id])).rows[0];
    let status = STATUS[remote.status] || p.status;
    if (p.status === 'paid' || p.status === 'partially_refunded' || p.status === 'refunded') status = p.status; // never downgrade a confirmed payment
    if (remote.status === 'paid' && remote.amount !== p.amount_cents) {
      // Amount mismatch: do not accept; flag for finance staff.
      await audit(c, { action: 'payment.amount_mismatch', entity: 'payment', id: p.id, data: { expected: p.amount_cents, got: remote.amount } });
      return p;
    }
    if (status !== p.status) {
      await c.query(`UPDATE payments SET status = $2, method = coalesce($3, method), provider_mode = $4, paid_at = CASE WHEN $2 = 'paid' THEN coalesce($5::timestamptz, now()) ELSE paid_at END,
        failure_reason = $6, updated_at = now() WHERE id = $1`, [p.id, status, remote.method, remote.mode, remote.paidAt, remote.details]);
      await audit(c, { action: `payment.${status}`, entity: 'payment', id: p.id, data: { provider: 'mollie', ref: p.provider_ref, mode: remote.mode } });
      const data = { jobId: job.id, job: job.title, amount: (p.amount_cents / 100).toFixed(2) };
      if (status === 'paid') {
        await issueForPayment(c, { ...p, status });
        await notify(c, { company: p.client_company_id, perm: 'finance' }, 'payment_received', data);
        await notify(c, { company: p.contractor_company_id, perm: 'finance' }, 'payment_received', data);
        await completeIfPaid(c, job, null);
      } else if (['failed', 'expired', 'canceled'].includes(status)) {
        await notify(c, { company: p.client_company_id, perm: 'finance' }, 'payment_failed', data);
      }
    }
    // Refund status updates arrive through the payment webhook as well.
    const refunds = (await c.query(`SELECT * FROM refunds WHERE payment_id = $1 AND provider_ref IS NOT NULL AND status NOT IN ('refunded','failed','canceled')`, [p.id])).rows;
    for (const r of refunds) {
      const rr = await mollie.getRefund(token, p.provider_ref, r.provider_ref);
      if (rr.status === r.status) continue;
      await c.query('UPDATE refunds SET status = $2, updated_at = now() WHERE id = $1', [r.id, rr.status]);
      if (rr.status === 'refunded') {
        const refunded = p.refunded_cents + r.amount_cents;
        await c.query(`UPDATE payments SET refunded_cents = $2, status = CASE WHEN $2 >= amount_cents THEN 'refunded' ELSE 'partially_refunded' END, updated_at = now() WHERE id = $1`, [p.id, refunded]);
        p.refunded_cents = refunded;
        await creditNoteForRefund(c, r, p);
      }
      await notify(c, { company: p.client_company_id, perm: 'finance' }, 'refund_update', { jobId: job.id, job: job.title });
      await notify(c, { company: p.contractor_company_id, perm: 'finance' }, 'refund_update', { jobId: job.id, job: job.title });
    }
    return (await c.query('SELECT * FROM payments WHERE id = $1', [p.id])).rows[0];
  });
}

/**
 * Records refunds agreed by both parties (cancellation agreement or dispute agreement).
 * No money moves here: the worker sends the refund to the provider after COMMIT and the
 * status follows the provider's confirmation.
 */
async function refundByAgreement(c, { jobId, amount, reason, basis, userId, disputeId = null }) {
  const pays = (await c.query(`SELECT * FROM payments WHERE job_id = $1 AND status IN ('paid','partially_refunded') ORDER BY paid_at DESC FOR UPDATE`, [jobId])).rows;
  const pendingRefunds = Number((await c.query(`SELECT coalesce(sum(r.amount_cents),0) AS s FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.job_id = $1 AND r.status IN ('requested','queued','pending','processing')`, [jobId])).rows[0].s);
  let left = amount;
  const available = pays.reduce((a, p) => a + p.amount_cents - p.refunded_cents, 0) - pendingRefunds;
  if (amount > available) fail('refund.too_large', 400, { max: available });
  for (const p of pays) {
    if (left <= 0) break;
    const part = Math.min(left, p.amount_cents - p.refunded_cents);
    if (part <= 0) continue;
    await c.query(`INSERT INTO refunds(payment_id, dispute_id, amount_cents, reason, basis, requested_by) VALUES ($1,$2,$3,$4,$5,$6)`, [p.id, disputeId, part, reason, basis, userId]);
    left -= part;
  }
  await audit(c, { user: userId, action: 'refund.requested', entity: 'job', id: jobId, data: { amount, basis, dispute: disputeId } });
}

/** Worker: sends requested refunds to the provider (retried on failure). */
async function processRefunds() {
  const rows = await db.many(db, `SELECT r.id FROM refunds r WHERE r.status = 'requested' ORDER BY r.created_at LIMIT 20`);
  for (const { id } of rows) {
    await db.tx(async (c) => {
      const r = (await c.query(`SELECT r.*, p.provider_ref AS payment_ref, k.contractor_company_id FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN contracts k ON k.id = p.contract_id WHERE r.id = $1 FOR UPDATE OF r`, [id])).rows[0];
      if (r.status !== 'requested') return;
      try {
        const token = await mollie.tokenFor(c, r.contractor_company_id);
        const out = await mollie.createRefund(token, r.payment_ref, r.amount_cents, r.reason);
        await c.query(`UPDATE refunds SET status = $2, provider_ref = $3, updated_at = now() WHERE id = $1`, [r.id, out.status, out.id]);
        await audit(c, { action: 'refund.sent_to_provider', entity: 'refund', id: r.id, data: { ref: out.id } });
      } catch (e) {
        await audit(c, { action: 'refund.provider_error', entity: 'refund', id: r.id, data: { error: e.code || e.message } });
      }
    });
  }
  return rows.length;
}

module.exports = async function routes(app) {
  app.get('/payments/status', async (req) => {
    const ctx = requireCompany(req);
    const co = await db.one(db, 'SELECT mollie_org_id, payouts_enabled FROM companies WHERE id = $1', [ctx.companyId]);
    return { providerConfigured: mollie.enabled(), provider: 'mollie', testmode: config.mollie.testmode, connected: !!co.mollie_org_id, payoutsEnabled: co.payouts_enabled };
  });

  // Mollie Connect onboarding (OAuth) for contractors.
  app.post('/payments/connect', async (req) => {
    const ctx = requireCompany(req, 'finance');
    if (!mollie.enabled()) fail('payments.provider_not_configured', 503);
    const state = randomToken(24);
    await db.query(`INSERT INTO oauth_states(state_hash, user_id, company_id, expires_at) VALUES ($1,$2,$3, now() + interval '15 minutes')`, [sha256(state), req.user.id, ctx.companyId]);
    return { url: mollie.authorizeUrl(state) };
  });

  app.get('/payments/connect/callback', async (req, reply) => {
    const { code, state, error } = req.query || {};
    if (error || !code || !state) return reply.redirect('/#payments/error');
    const st = await db.one(db, 'DELETE FROM oauth_states WHERE state_hash = $1 AND expires_at > now() RETURNING *', [sha256(String(state))]);
    if (!st || !req.user || st.user_id !== req.user.id) return reply.redirect('/#payments/error');
    try {
      const tok = await mollie.exchange(String(code));
      const info = await mollie.accountInfo(tok.access);
      await db.tx(async (c) => {
        await c.query(`UPDATE companies SET mollie_org_id = $2, mollie_profile_id = $3, mollie_tokens_enc = $4, payouts_enabled = $5 WHERE id = $1`,
          [st.company_id, info.orgId, info.profileId, encrypt(JSON.stringify(tok)), info.canReceivePayments]);
        if (info.canReceiveSettlements) {
          await c.query(`UPDATE verification_checks SET status = 'verified', source = 'payment_provider', details = $2, reviewed_at = now(), updated_at = now() WHERE company_id = $1 AND kind = 'bank'`,
            [st.company_id, { onboarding: info.onboardingStatus }]);
          await recompute(c, st.company_id);
        }
        await audit(c, { user: st.user_id, company: st.company_id, action: 'payments.connected', entity: 'company', id: st.company_id, data: { org: info.orgId, payments: info.canReceivePayments } });
      });
      return reply.redirect('/#payments/connected');
    } catch {
      return reply.redirect('/#payments/error');
    }
  });

  app.post('/payments/:id/checkout', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ method: { type: 'string', enum: ['ideal', 'creditcard', 'banktransfer', 'bancontact'] } }) } }, async (req) => {
    const ctx = requireCompany(req, 'finance');
    if (!mollie.enabled()) fail('payments.provider_not_configured', 503);
    return db.tx(async (c) => {
      const p = (await c.query(`SELECT p.*, k.client_company_id, k.contractor_company_id, j.status AS job_status, j.title, j.number, co.mollie_profile_id, co.payouts_enabled
        FROM payments p JOIN contracts k ON k.id = p.contract_id JOIN jobs j ON j.id = p.job_id JOIN companies co ON co.id = k.contractor_company_id WHERE p.id = $1 FOR UPDATE OF p`, [req.params.id])).rows[0];
      if (!p || p.client_company_id !== ctx.companyId) fail('payment.not_found', 404);
      if (p.status === 'paid') fail('payment.already_paid', 409);
      if (p.status === 'pending') fail('payment.pending', 409);
      if (!payable(p, p.job_status)) fail('payment.not_due', 409);
      if (!p.payouts_enabled) fail('payments.contractor_not_connected', 409);
      if (p.status === 'open' && p.checkout_url) return { checkoutUrl: p.checkout_url, reused: true };
      const token = await mollie.tokenFor(c, p.contractor_company_id);
      const out = await mollie.createPayment(token, {
        amountCents: p.amount_cents, feeCents: p.fee_cents, description: `${p.number} ${p.label || p.kind}`,
        redirectUrl: `${config.publicUrl}/#job/${p.job_id}/payment/${p.id}`,
        webhookUrl: config.mollie.webhookUrl || `${config.publicUrl}/api/webhooks/mollie`,
        metadata: { paymentId: p.id, jobId: p.job_id }, profileId: p.mollie_profile_id, method: req.body?.method,
      });
      await c.query(`UPDATE payments SET provider_ref = $2, checkout_url = $3, status = 'open', provider_mode = $4, updated_at = now() WHERE id = $1`, [p.id, out.id, out.checkoutUrl, out.mode || (config.mollie.testmode ? 'test' : 'live')]);
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'payment.checkout_created', entity: 'payment', id: p.id, data: { ref: out.id } });
      return { checkoutUrl: out.checkoutUrl };
    });
  });

  // Status check after returning from the checkout (the provider remains the source of truth).
  app.post('/payments/:id/refresh', idParam, async (req) => {
    const ctx = requireCompany(req);
    const p = await db.one(db, `SELECT p.id FROM payments p JOIN contracts k ON k.id = p.contract_id WHERE p.id = $1 AND (k.client_company_id = $2 OR k.contractor_company_id = $2)`, [req.params.id, ctx.companyId]);
    if (!p) fail('payment.not_found', 404);
    const out = await syncPayment(p.id);
    return { id: out.id, status: out.status, refunded_cents: out.refunded_cents };
  });

  // Mollie webhook: contains only an id. We never trust the body; we fetch the status.
  app.post('/webhooks/mollie', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const id = String(req.body?.id || '');
    if (!/^tr_[A-Za-z0-9]+$/.test(id)) return reply.status(200).send('ok');
    const p = await db.one(db, 'SELECT id FROM payments WHERE provider_ref = $1', [id]);
    if (p) {
      try { await syncPayment(p.id); } catch (e) {
        req.log.warn({ err: e }, 'mollie sync failed');
        return reply.status(503).send('retry'); // Mollie retries the webhook later
      }
    }
    return reply.status(200).send('ok');
  });

  // Transaction history of the active company.
  app.get('/payments', async (req) => {
    const ctx = requireCompany(req, 'finance');
    return db.many(db, `SELECT p.id, p.job_id, j.number, j.title, p.kind, p.label, p.amount_cents, p.fee_cents, p.status, p.method, p.provider_mode, p.paid_at, p.refunded_cents, p.created_at,
        CASE WHEN k.client_company_id = $1 THEN 'outgoing' ELSE 'incoming' END AS direction
      FROM payments p JOIN contracts k ON k.id = p.contract_id JOIN jobs j ON j.id = p.job_id
      WHERE k.client_company_id = $1 OR k.contractor_company_id = $1 ORDER BY p.created_at DESC`, [ctx.companyId]);
  });

  app.get('/refunds', async (req) => {
    const ctx = requireCompany(req, 'finance');
    return db.many(db, `SELECT r.*, j.number, j.title FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN contracts k ON k.id = p.contract_id JOIN jobs j ON j.id = p.job_id
      WHERE k.client_company_id = $1 OR k.contractor_company_id = $1 ORDER BY r.created_at DESC`, [ctx.companyId]);
  });

  // ── Subscriptions (billed by Davylen through its own Mollie account) ──
  app.get('/plans', async () => db.many(db, 'SELECT id, code, name, price_month_cents, fee_pct, max_crews, max_members, features FROM plans WHERE active ORDER BY sort'));

  app.post('/subscriptions', { schema: { body: obj({ planCode: str(30), promoCode: str(40) }, ['planCode']) } }, async (req) => {
    const ctx = requireCompany(req, 'finance');
    return db.tx(async (c) => {
      const plan = (await c.query('SELECT * FROM plans WHERE code = $1 AND active', [req.body.planCode])).rows[0];
      if (!plan) fail('plan.not_found', 404);
      let price = plan.price_month_cents;
      let promo = null;
      if (req.body.promoCode) {
        promo = (await c.query(`SELECT * FROM promo_codes WHERE upper(code) = upper($1) AND active AND kind = 'subscription_discount_pct' AND (valid_until IS NULL OR valid_until >= current_date)
          AND (valid_from IS NULL OR valid_from <= current_date) AND (max_uses IS NULL OR used < max_uses) FOR UPDATE`, [req.body.promoCode])).rows[0];
        if (!promo) fail('promo.invalid');
        price = Math.round(price * (100 - Number(promo.value)) / 100);
      }
      if (price === 0) {
        await c.query(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = now() WHERE company_id = $1 AND status = 'active'`, [ctx.companyId]);
        await c.query(`INSERT INTO subscriptions(company_id, plan_id, status, promo_code, amount_cents, current_period_end) VALUES ($1,$2,'active',$3,0, now() + interval '1 month')`, [ctx.companyId, plan.id, promo?.code || null]);
        await c.query('UPDATE companies SET plan_id = $2 WHERE id = $1', [ctx.companyId, plan.id]);
        if (promo) await c.query('UPDATE promo_codes SET used = used + 1 WHERE code = $1', [promo.code]);
        await audit(c, { user: req.user.id, company: ctx.companyId, action: 'subscription.changed', entity: 'plan', id: plan.code });
        return { ok: true, active: true };
      }
      if (!mollie.platformEnabled()) fail('payments.provider_not_configured', 503);
      const rule = await taxRule(c, await getSetting(c, 'platform_fee_tax_code', 'NL21'));
      const gross = price + (rule.reverse_charge ? 0 : Math.round(price * Number(rule.rate_pct) / 100));
      const sub = (await c.query(`INSERT INTO subscriptions(company_id, plan_id, status, promo_code, amount_cents) VALUES ($1,$2,'pending',$3,$4) RETURNING *`, [ctx.companyId, plan.id, promo?.code || null, gross])).rows[0];
      const pay = await mollie.platformApi('POST', '/payments', {
        amount: mollie.amount(gross), description: `Davylen ${plan.name} abonnement`, redirectUrl: `${config.publicUrl}/#subscription`,
        webhookUrl: `${config.publicUrl}/api/webhooks/mollie-platform`, metadata: { subscriptionId: sub.id },
      });
      await c.query('UPDATE subscriptions SET payment_ref = $2 WHERE id = $1', [sub.id, pay.id]);
      if (promo) await c.query('UPDATE promo_codes SET used = used + 1 WHERE code = $1', [promo.code]);
      return { checkoutUrl: pay._links?.checkout?.href };
    });
  });

  app.post('/webhooks/mollie-platform', async (req, reply) => {
    const id = String(req.body?.id || '');
    if (!/^tr_[A-Za-z0-9]+$/.test(id) || !mollie.platformEnabled()) return reply.status(200).send('ok');
    try {
      const remote = await mollie.platformApi('GET', `/payments/${id}`);
      await db.tx(async (c) => {
        const sub = (await c.query('SELECT * FROM subscriptions WHERE payment_ref = $1 FOR UPDATE', [id])).rows[0];
        if (!sub || sub.status !== 'pending') return;
        await c.query('INSERT INTO payment_events(provider, provider_ref, status, payload) VALUES ($1,$2,$3,$4)', ['mollie-platform', id, remote.status, remote]);
        if (remote.status === 'paid' && mollie.cents(remote.amount) === sub.amount_cents) {
          await c.query(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = now() WHERE company_id = $1 AND status = 'active'`, [sub.company_id]);
          await c.query(`UPDATE subscriptions SET status = 'active', started_at = now(), current_period_end = now() + interval '1 month' WHERE id = $1`, [sub.id]);
          await c.query('UPDATE companies SET plan_id = $2 WHERE id = $1', [sub.company_id, sub.plan_id]);
          const plan = (await c.query('SELECT * FROM plans WHERE id = $1', [sub.plan_id])).rows[0];
          await issueSubscription(c, sub, plan);
        } else if (['failed', 'canceled', 'expired'].includes(remote.status)) {
          await c.query(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [sub.id]);
        }
      });
    } catch (e) {
      if (e instanceof AppError) return reply.status(503).send('retry');
      throw e;
    }
    return reply.status(200).send('ok');
  });
};

module.exports.syncPayment = syncPayment;
module.exports.completeIfPaid = completeIfPaid;
module.exports.refundByAgreement = refundByAgreement;
module.exports.processRefunds = processRefunds;
