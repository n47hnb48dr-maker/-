'use strict';
// TEST DOUBLE of the Mollie API, used ONLY by automated tests (and the local E2E run).
// It mimics the response shapes of the documented endpoints Davylen uses. It never marks a
// payment paid by itself: a test must call `settle(id, status)` — the equivalent of the
// customer completing (or failing) the checkout at Mollie.
const http = require('node:http');

async function startFakeMollie() {
  const payments = new Map(), refunds = new Map(), calls = [];
  let n = 0, down = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      calls.push({ method: req.method, path: url.pathname, body, auth: req.headers.authorization });
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/hal+json' }); res.end(JSON.stringify(obj)); };
      if (down) return send(503, { status: 503, title: 'Service Unavailable' });
      const json = () => { try { return JSON.parse(body); } catch { return {}; } };
      const p = url.pathname;
      if (p === '/oauth2/tokens' && req.method === 'POST') return send(200, { access_token: `access_${++n}`, refresh_token: `refresh_${n}`, expires_in: 3600, token_type: 'bearer' });
      if (p === '/v2/organizations/me') return send(200, { resource: 'organization', id: `org_${n}` });
      if (p === '/v2/profiles') return send(200, { _embedded: { profiles: [{ resource: 'profile', id: `pfl_${n}` }] } });
      if (p === '/v2/onboarding/me') return send(200, { resource: 'onboarding', status: 'completed', canReceivePayments: true, canReceiveSettlements: true });
      if (p === '/v2/payments' && req.method === 'POST') {
        const b = json();
        const id = `tr_test${++n}`;
        const pay = { resource: 'payment', id, mode: b.testmode ? 'test' : 'live', status: 'open', amount: b.amount, amountRefunded: { currency: 'EUR', value: '0.00' },
          description: b.description, method: null, applicationFee: b.applicationFee, metadata: b.metadata, profileId: b.profileId, redirectUrl: b.redirectUrl, webhookUrl: b.webhookUrl,
          _links: { checkout: { href: `https://www.mollie.com/checkout/test-mode?id=${id}` } } };
        payments.set(id, pay);
        return send(201, pay);
      }
      let m = /^\/v2\/payments\/([^/]+)$/.exec(p);
      if (m) { const pay = payments.get(m[1]); return pay ? send(200, pay) : send(404, { status: 404 }); }
      m = /^\/v2\/payments\/([^/]+)\/refunds$/.exec(p);
      if (m && req.method === 'POST') {
        const pay = payments.get(m[1]);
        if (!pay || pay.status !== 'paid') return send(422, { status: 422, title: 'Unprocessable Entity' });
        const b = json();
        const id = `re_test${++n}`;
        const r = { resource: 'refund', id, paymentId: pay.id, amount: b.amount, status: 'pending', description: b.description };
        refunds.set(id, r);
        return send(201, r);
      }
      m = /^\/v2\/payments\/([^/]+)\/refunds\/([^/]+)$/.exec(p);
      if (m) { const r = refunds.get(m[2]); return r ? send(200, r) : send(404, { status: 404 }); }
      return send(404, { status: 404, title: 'Not Found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, payments, refunds, calls,
    setDown(v) { down = v; },
    /** Simulates the customer's action at the checkout (paid / failed / canceled / expired). */
    settle(id, status, { method = 'ideal', amount } = {}) {
      const pay = payments.get(id);
      pay.status = status; pay.method = method;
      if (amount) pay.amount = amount;
      if (status === 'paid') pay.paidAt = new Date().toISOString();
    },
    completeRefund(id) {
      const r = refunds.get(id); r.status = 'refunded';
      const pay = payments.get(r.paymentId);
      pay.amountRefunded = { currency: 'EUR', value: (Number(pay.amountRefunded.value) + Number(r.amount.value)).toFixed(2) };
    },
    close: () => new Promise((r) => server.close(r)),
  };
}
module.exports = { startFakeMollie };
