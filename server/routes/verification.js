'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const { notify } = require('../lib/notify');
const { readUpload } = require('../lib/http');
const { requireCompany } = require('../lib/permissions');
const { recompute, DOC_KINDS } = require('../lib/verification');
const { saveDocument } = require('../lib/storage');
const { getSetting } = require('../lib/settings');
const kvk = require('../integrations/kvk');
const vies = require('../integrations/vies');

module.exports = async function routes(app) {
  const { db } = app;

  // Automatic checks against official sources, when the integrations are configured.
  app.post('/verification/auto', async (req) => {
    const ctx = requireCompany(req, 'company');
    const company = await db.one(db, 'SELECT * FROM companies WHERE id = $1', [ctx.companyId]);
    const results = {};
    if (kvk.enabled()) {
      const reg = await kvk.basisprofiel(company.kvk);
      const cmp = kvk.compare(company, reg);
      Object.assign(results, cmp);
      await db.tx(async (c) => {
        for (const [kind, ok] of Object.entries(cmp)) {
          await c.query(`UPDATE verification_checks SET status = $3, source = 'kvk_api', details = $4, reviewed_at = now(), updated_at = now(), note = $5
            WHERE company_id = $1 AND kind = $2 AND status IN ('unverified','pending','update_required')`,
          [company.id, kind, ok ? 'verified' : 'pending', { registry: reg }, ok ? null : 'KVK data does not match — manual review']);
        }
        await audit(c, { user: req.user.id, company: company.id, action: 'verification.kvk_api', entity: 'company', id: company.id, data: cmp });
        await recompute(c, company.id);
      });
    } else results.kvk = 'not_configured';
    if (company.btw_id) {
      if (vies.enabled()) {
        const r = await vies.check(company.btw_id);
        results.btw = r.valid;
        await db.tx(async (c) => {
          await c.query(`UPDATE verification_checks SET status = $3, source = 'vies', details = $4, updated_at = now(), reviewed_at = now() WHERE company_id = $1 AND kind = 'btw' AND status <> 'blocked'`,
            [company.id, 'btw', r.valid ? 'verified' : 'rejected', r]);
          await audit(c, { user: req.user.id, company: company.id, action: 'verification.vies', entity: 'company', id: company.id, data: { valid: r.valid } });
          await recompute(c, company.id);
        });
      } else results.btw = 'not_configured';
    }
    return results;
  });

  // Upload a supporting document; a moderator reviews it. Documents are visible only to the
  // company itself and to platform staff with the "verify" permission.
  app.post('/verification/documents', async (req) => {
    const ctx = requireCompany(req, 'company');
    const { file, fields } = await readUpload(req);
    const kinds = String(fields.kinds || fields.kind || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!kinds.length || kinds.some((k) => !DOC_KINDS.concat(['legal_name', 'legal_form']).includes(k))) fail('validation');
    const validUntil = /^\d{4}-\d{2}-\d{2}$/.test(fields.validUntil || '') ? fields.validUntil : null;
    if (['avb', 'vca'].some((k) => kinds.includes(k)) && !validUntil) fail('verification.valid_until_required');
    if (validUntil && validUntil < new Date().toISOString().slice(0, 10)) fail('verification.document_expired');
    const label = fields.label ? String(fields.label).slice(0, 80) : null;
    return db.tx(async (c) => {
      const days = Number(await getSetting(c, 'verification_doc_retention_days', 1095));
      const doc = await saveDocument(c, { buf: file.buf, filename: file.filename, purpose: 'verification', companyId: ctx.companyId, userId: req.user.id, visibility: 'staff', retentionDays: days });
      for (const kind of kinds) {
        const multi = ['certificate', 'permit'].includes(kind);
        const existing = multi ? null : (await c.query('SELECT id FROM verification_checks WHERE company_id = $1 AND kind = $2 AND label IS NULL ORDER BY created_at DESC LIMIT 1', [ctx.companyId, kind])).rows[0];
        if (existing) {
          await c.query(`UPDATE verification_checks SET status = 'pending', source = 'manual', document_id = $2, valid_until = $3, updated_at = now(), expiry_notified_at = NULL, note = NULL WHERE id = $1 AND status <> 'blocked'`,
            [existing.id, doc.id, validUntil]);
        } else {
          await c.query(`INSERT INTO verification_checks(company_id, kind, status, document_id, valid_until, label) VALUES ($1,$2,'pending',$3,$4,$5)`,
            [ctx.companyId, kind, doc.id, validUntil, multi ? label || kind : null]);
        }
      }
      await recompute(c, ctx.companyId);
      await notify(c, { staff: 'verify' }, 'staff_verification', {});
      await audit(c, { user: req.user.id, company: ctx.companyId, action: 'verification.submitted', entity: 'document', id: doc.id, data: { kinds, validUntil } });
      return { ok: true, documentId: doc.id };
    });
  });
};
