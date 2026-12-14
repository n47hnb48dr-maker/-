'use strict';
const { fail } = require('../lib/errors');
const { audit } = require('../lib/audit');
const storage = require('../lib/storage');
const { staffPerms } = require('../lib/permissions');
const { idParam } = require('../lib/http');

/** Server-side access decision for one document. Returns the reason or throws 404 (no existence leak). */
async function canRead(db, req, d) {
  if (d.visibility === 'public') return 'public';
  if (!req.user) fail('document.not_found', 404);
  const mine = req.memberships.map((m) => m.company_id);
  if (d.company_id && mine.includes(d.company_id)) return 'owner';
  const staff = staffPerms(req.user);
  if (d.visibility === 'staff' || d.purpose === 'verification') {
    if (staff.includes('verify') && (!app_requireMfa(req))) return 'staff';
    fail('document.not_found', 404);
  }
  if (d.purpose === 'evidence') {
    const ok = await db.one(db, `SELECT 1 FROM dispute_entries e JOIN disputes s ON s.id = e.dispute_id JOIN jobs j ON j.id = s.job_id
        WHERE e.document_id = $1 AND (j.company_id = ANY($2) OR j.contractor_company_id = ANY($2))`, [d.id, mine]);
    if (ok) return 'party';
    if (staff.includes('disputes')) return 'staff';
    fail('document.not_found', 404);
  }
  if (d.purpose === 'chat') {
    const ok = await db.one(db, `SELECT 1 FROM messages m JOIN conversations v ON v.id = m.conversation_id
        WHERE m.document_id = $1 AND (v.client_company_id = ANY($2) OR v.contractor_company_id = ANY($2))`, [d.id, mine]);
    if (ok) return 'party';
    fail('document.not_found', 404);
  }
  if (d.job_id) {
    const j = await db.one(db, `SELECT j.company_id, j.contractor_company_id, jm.public, jm.kind,
        EXISTS (SELECT 1 FROM offers o WHERE o.job_id = j.id AND o.company_id = ANY($2)) AS bidder,
        EXISTS (SELECT 1 FROM job_invitations i WHERE i.job_id = j.id AND i.company_id = ANY($2)) AS invited
      FROM jobs j LEFT JOIN job_media jm ON jm.job_id = j.id AND jm.document_id = $3 WHERE j.id = $1`, [d.job_id, mine, d.id]);
    if (j && (mine.includes(j.company_id) || mine.includes(j.contractor_company_id))) return 'party';
    if (j && j.public && req.user) return 'job_public';
    if (j && (j.bidder || j.invited) && ['photo', 'video', 'drawing', 'document'].includes(j.kind)) return 'bidder';
    if (d.purpose === 'review') return 'review';
  }
  if (d.purpose === 'review') return 'review';
  fail('document.not_found', 404);
}
// Staff reading confidential documents must have passed 2FA (checked in requireStaff for API routes).
function app_requireMfa(req) {
  return require('../config').requireStaff2fa && (!req.user.totp_enabled || !req.session.mfa_passed);
}

module.exports = async function routes(app) {
  const { db } = app;
  app.get('/documents/:id', idParam, async (req, reply) => {
    const d = await db.one(db, 'SELECT * FROM documents WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
    if (!d) fail('document.not_found', 404);
    const reason = await canRead(db, req, d);
    if (reason === 'staff') await db.tx((c) => audit(c, { user: req.user.id, staff: true, action: 'document.viewed', entity: 'document', id: d.id }));
    const buf = await storage.get(d.storage_key);
    reply.header('Content-Type', d.mime);
    reply.header('Content-Disposition', `${d.mime.startsWith('image/') || d.mime === 'application/pdf' || d.mime.startsWith('audio/') || d.mime.startsWith('video/') ? 'inline' : 'attachment'}; filename="${encodeURIComponent(d.filename)}"`);
    reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
    reply.header('Cache-Control', reason === 'public' ? 'public, max-age=86400' : 'private, no-store');
    return reply.send(buf);
  });
};
module.exports.canRead = canRead;
