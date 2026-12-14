'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { str, int, uuid, bool, obj, idParam } = require('../lib/http');
const { requireCompany, staffPerms } = require('../lib/permissions');
const { setStatus } = require('../lib/jobs');
const { reserve } = require('../lib/booking');
const { getSetting } = require('../lib/settings');
const { render } = require('../lib/contract-template');
const { createSchedule } = require('../lib/payments');
const pdf = require('../lib/pdf');

module.exports = async function routes(app) {
  const { db } = app;

  async function access(c, req, id, lock = false) {
    const k = (await c.query(`SELECT * FROM contracts WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
    if (!k) fail('contract.not_found', 404);
    const mine = req.memberships?.map((m) => m.company_id) || [];
    const wanted = req.headers['x-company-id'];
    const company = wanted && mine.includes(wanted) ? wanted : mine.find((x) => [k.client_company_id, k.contractor_company_id].includes(x));
    const side = company === k.client_company_id ? 'client' : company === k.contractor_company_id ? 'contractor' : null;
    if (!side) {
      if (req.user && staffPerms(req.user).includes('disputes')) return { k, side: 'staff', company: null };
      fail('contract.not_found', 404);
    }
    return { k, side, company };
  }

  async function full(c, k) {
    const versions = await c.query('SELECT id, version, reason, content, content_hash, prev_hash, created_at FROM contract_versions WHERE contract_id = $1 ORDER BY version', [k.id]);
    const sigs = await c.query(`SELECT s.contract_version_id, s.company_id, s.signer_name, s.signed_at, s.content_hash FROM contract_signatures s
      JOIN contract_versions v ON v.id = s.contract_version_id WHERE v.contract_id = $1 ORDER BY s.signed_at`, [k.id]);
    const cur = versions.rows.find((v) => v.version === k.current_version);
    const approved = (await getSetting(c, 'contract_template_approved', false)) === true;
    return { ...k, approved, current: { ...cur, sections: render(cur.content) }, versions: versions.rows.map(({ content, ...v }) => v), signatures: sigs.rows };
  }

  app.get('/jobs/:id/contract', idParam, async (req) => {
    const k = await db.one(db, `SELECT id FROM contracts WHERE job_id = $1 AND status IN ('pending_signatures','signed') ORDER BY created_at DESC LIMIT 1`, [req.params.id]);
    if (!k) fail('contract.not_found', 404);
    const { k: contract } = await access(db, req, k.id);
    return full(db, contract);
  });
  app.get('/contracts/:id', idParam, async (req) => {
    const { k } = await access(db, req, req.params.id);
    return full(db, k);
  });

  app.post('/contracts/:id/sign', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ contentHash: str(64), signerName: str(100, { minLength: 3 }), agree: bool }, ['contentHash', 'signerName', 'agree']) } }, async (req) => {
    const ctx = requireCompany(req, 'sign');
    if (!req.body.agree) fail('validation');
    return db.tx(async (c) => {
      const { k, side } = await access(c, req, req.params.id, true);
      if (side === 'staff' || !side) fail('auth.forbidden', 403);
      if (k.status !== 'pending_signatures') fail('contract.not_pending', 409);
      const v = (await c.query('SELECT * FROM contract_versions WHERE contract_id = $1 AND version = $2', [k.id, k.current_version])).rows[0];
      if (v.content_hash !== req.body.contentHash) fail('contract.version_changed', 409);
      if ((await getSetting(c, 'require_verified_for_contract', true)) === true) {
        const bad = (await c.query(`SELECT id FROM companies WHERE id = ANY($1) AND verification_status <> 'verified'`, [[k.client_company_id, k.contractor_company_id]])).rows;
        if (bad.length) fail('contract.verification_required', 403, { companies: bad.map((b) => b.id) });
      }
      const companyId = ctx.companyId;
      await c.query(`INSERT INTO contract_signatures(contract_version_id, company_id, user_id, signer_name, content_hash, ip_hash, user_agent) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [v.id, companyId, req.user.id, req.body.signerName.trim(), v.content_hash, req.ipHash, String(req.headers['user-agent'] || '').slice(0, 200)]);
      await audit(c, { user: req.user.id, company: companyId, action: 'contract.signed', entity: 'contract', id: k.id, data: { version: v.version, hash: v.content_hash }, ip: req.ipHash });
      const job = (await c.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [k.job_id])).rows[0];
      const signed = (await c.query('SELECT company_id FROM contract_signatures WHERE contract_version_id = $1', [v.id])).rows.map((r) => r.company_id);
      const name = (await c.query('SELECT trade_name FROM companies WHERE id = $1', [companyId])).rows[0].trade_name;
      if (!(signed.includes(k.client_company_id) && signed.includes(k.contractor_company_id))) {
        await notify(c, { company: side === 'client' ? k.contractor_company_id : k.client_company_id, perm: 'sign' }, 'contract_signed', { jobId: job.id, job: job.title, company: name });
        return { ok: true, waitingFor: side === 'client' ? 'contractor' : 'client' };
      }
      // Both signed → confirmed → book the crew (server-side double-booking prevention).
      await c.query(`UPDATE contracts SET status = 'signed' WHERE id = $1`, [k.id]);
      await setStatus(c, job, 'contract_confirmed', { user: req.user.id, company: companyId, data: { contract: k.number } });
      const content = v.content;
      await reserve(c, { crewId: content.crewId, jobId: job.id, start: content.dates.start, end: content.dates.end, people: content.dates.people });
      await setStatus(c, job, 'booked', { user: req.user.id, company: companyId });
      await createSchedule(c, job, k.id, content);
      for (const co of [k.client_company_id, k.contractor_company_id]) await notify(c, { company: co }, 'booked', { jobId: job.id, job: job.title });
      const due = (await c.query(`SELECT amount_cents FROM payments WHERE job_id = $1 AND due_on = 'on_booking'`, [job.id])).rows;
      for (const p of due) await notify(c, { company: k.client_company_id, perm: 'finance' }, 'payment_due', { jobId: job.id, job: job.title, amount: (p.amount_cents / 100).toFixed(2) });
      return { ok: true, booked: true };
    });
  });

  // Before both signatures: either party may withdraw; the quote is reopened for negotiation.
  app.post('/contracts/:id/cancel', { schema: { params: obj({ id: uuid }, ['id']), body: obj({ reason: str(500) }) } }, async (req) => {
    const ctx = requireCompany(req, 'sign');
    return db.tx(async (c) => {
      const { k, side } = await access(c, req, req.params.id, true);
      if (!['client', 'contractor'].includes(side) || k.status !== 'pending_signatures') fail('contract.not_pending', 409);
      await c.query(`UPDATE contracts SET status = 'cancelled' WHERE id = $1`, [k.id]);
      await c.query(`UPDATE offers SET status = 'countered', client_agreed_version = NULL, contractor_agreed_version = NULL WHERE id = $1`, [k.offer_id]);
      const job = (await c.query('SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [k.job_id])).rows[0];
      await c.query('UPDATE jobs SET contractor_company_id = NULL, accepted_offer_id = NULL WHERE id = $1', [job.id]);
      await setStatus(c, job, 'offers_received', { user: req.user.id, company: ctx.companyId, note: req.body?.reason });
      await notify(c, { company: side === 'client' ? k.contractor_company_id : k.client_company_id }, 'status_changed', { jobId: job.id, job: job.title });
      return { ok: true };
    });
  });

  app.get('/contracts/:id/pdf', { schema: { params: obj({ id: uuid }, ['id']), querystring: obj({ version: int(1, 1000) }) } }, async (req, reply) => {
    const { k } = await access(db, req, req.params.id);
    const v = await db.one(db, 'SELECT * FROM contract_versions WHERE contract_id = $1 AND version = $2', [k.id, req.query.version || k.current_version]);
    if (!v) fail('contract.not_found', 404);
    const sigs = await db.many(db, 'SELECT s.signer_name, s.signed_at, c.trade_name FROM contract_signatures s JOIN companies c ON c.id = s.company_id WHERE s.contract_version_id = $1', [v.id]);
    const approved = (await getSetting(db, 'contract_template_approved', false)) === true;
    const buf = await pdf.render({
      title: 'Onderaannemingsovereenkomst', subtitle: `${k.number} · versie ${v.version} (${v.reason}) · ${new Date(v.created_at).toISOString().slice(0, 10)}`,
      watermark: approved ? null : 'CONCEPT — juridisch te toetsen',
      sections: [...render(v.content), { heading: 'Elektronische aanvaarding', text: sigs.length ? sigs.map((s) => `${s.trade_name}: ${s.signer_name}, ${new Date(s.signed_at).toISOString()}`).join('\n') : 'Nog niet ondertekend.' }],
      footer: `SHA-256 van deze versie: ${v.content_hash}${v.prev_hash ? `\nVorige versie: ${v.prev_hash}` : ''}\nTemplate ${k.template_code} ${k.template_version}`,
    });
    reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="${k.number}-v${v.version}.pdf"`);
    return reply.send(buf);
  });
};
