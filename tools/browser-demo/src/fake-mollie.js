// In-page TEST DOUBLE of the Mollie API (same shapes as tests/fake-mollie.js). Never marks a payment
// paid by itself: the simulated checkout screen calls settle() when the viewer presses "pay".
const payments = new Map(), refunds = new Map(); let n = 0;
export const mollie = {
  payments, refunds,
  settle(id, status) { const p = payments.get(id); p.status = status; p.method = 'ideal'; if (status === 'paid') p.paidAt = new Date().toISOString(); },
  async handle(method, path, bodyText) {
    const json = () => { try { return JSON.parse(bodyText || '{}'); } catch { return Object.fromEntries(new URLSearchParams(bodyText)); } };
    const ok = (s, o) => ({ status: s, body: o });
    if (path === '/oauth2/tokens' && method === 'POST') return ok(200, { access_token: `access_${++n}`, refresh_token: `refresh_${n}`, expires_in: 3600, token_type: 'bearer' });
    if (path === '/v2/organizations/me') return ok(200, { resource: 'organization', id: `org_${n}` });
    if (path === '/v2/profiles') return ok(200, { _embedded: { profiles: [{ resource: 'profile', id: `pfl_${n}` }] } });
    if (path === '/v2/onboarding/me') return ok(200, { resource: 'onboarding', status: 'completed', canReceivePayments: true, canReceiveSettlements: true });
    if (path === '/v2/payments' && method === 'POST') {
      const b = json(); const id = `tr_demo${++n}`;
      const pay = { resource: 'payment', id, mode: 'test', status: 'open', amount: b.amount, amountRefunded: { currency: 'EUR', value: '0.00' }, description: b.description, method: null,
        applicationFee: b.applicationFee, metadata: b.metadata, profileId: b.profileId, redirectUrl: b.redirectUrl, webhookUrl: b.webhookUrl,
        _links: { checkout: { href: `#demo-checkout?id=${id}` } } };
      payments.set(id, pay); return ok(201, pay);
    }
    let m = /^\/v2\/payments\/([^/]+)$/.exec(path);
    if (m) { const p = payments.get(m[1]); return p ? ok(200, p) : ok(404, { status: 404 }); }
    m = /^\/v2\/payments\/([^/]+)\/refunds$/.exec(path);
    if (m && method === 'POST') {
      const p = payments.get(m[1]); if (!p || p.status !== 'paid') return ok(422, { status: 422 });
      const id = `re_demo${++n}`; const r = { resource: 'refund', id, paymentId: p.id, amount: json().amount, status: 'pending' }; refunds.set(id, r); return ok(201, r);
    }
    m = /^\/v2\/payments\/([^/]+)\/refunds\/([^/]+)$/.exec(path);
    if (m) { const r = refunds.get(m[2]); return r ? ok(200, r) : ok(404, { status: 404 }); }
    return ok(404, { status: 404 });
  },
};
