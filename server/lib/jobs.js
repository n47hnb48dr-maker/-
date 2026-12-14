'use strict';
const { fail } = require('./errors');
const { audit } = require('./audit');
const { notify } = require('./notify');

// The 12 project stages (plus draft / cancelled / closed).
const STAGES = ['published', 'offers_received', 'contractor_selected', 'contract_confirmed', 'booked', 'started', 'in_progress',
  'submitted', 'revision_requested', 'accepted', 'paid', 'warranty'];
const TRANSITIONS = {
  draft: ['published', 'cancelled'],
  published: ['offers_received', 'contractor_selected', 'cancelled', 'draft'],
  offers_received: ['contractor_selected', 'cancelled', 'published'],
  contractor_selected: ['contract_confirmed', 'published', 'offers_received', 'cancelled'],
  contract_confirmed: ['booked'],
  booked: ['started', 'published', 'cancelled'],
  started: ['in_progress', 'submitted'],
  in_progress: ['submitted'],
  submitted: ['revision_requested', 'accepted'],
  revision_requested: ['in_progress', 'submitted'],
  accepted: ['paid'],
  paid: ['warranty', 'closed'],
  warranty: ['closed'],
  closed: [], cancelled: [],
};
const OPEN = ['published', 'offers_received'];
const ADDRESS_VISIBLE_FROM = ['contract_confirmed', 'booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted', 'paid', 'warranty', 'closed'];

async function setStatus(c, job, to, { user, company, note, data = {}, kind = 'status', ip } = {}) {
  if (!TRANSITIONS[job.status]?.includes(to)) fail('job.invalid_transition', 409, { from: job.status, to });
  await c.query('UPDATE jobs SET status = $2, updated_at = now() WHERE id = $1', [job.id, to]);
  await c.query(`INSERT INTO job_events(job_id, actor_user, actor_company, from_status, to_status, kind, note, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [job.id, user || null, company || null, job.status, to, kind, note || null, data]);
  await audit(c, { user, company, action: `job.${to}`, entity: 'job', id: job.id, data: { from: job.status }, ip });
  const from = job.status;
  job.status = to;
  return from;
}

async function event(c, job, kind, { user, company, note, data = {} } = {}) {
  await c.query(`INSERT INTO job_events(job_id, actor_user, actor_company, kind, note, data) VALUES ($1,$2,$3,$4,$5,$6)`,
    [job.id, user || null, company || null, kind, note || null, data]);
}

/** Loads a job for the active company and works out which side of the deal it is on. */
async function loadJob(c, jobId, companyId, { lock = false } = {}) {
  const job = (await c.query(`SELECT * FROM jobs WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [jobId])).rows[0];
  if (!job) fail('job.not_found', 404);
  const side = job.company_id === companyId ? 'client' : job.contractor_company_id && job.contractor_company_id === companyId ? 'contractor' : null;
  return { job, side };
}
function requireSide(side, wanted) {
  if (!side || (wanted && side !== wanted)) fail('auth.forbidden', 403);
}
const otherCompany = (job, side) => (side === 'client' ? job.contractor_company_id : job.company_id);

async function notifyOther(c, job, side, type, data = {}, user) {
  const target = otherCompany(job, side);
  if (target) await notify(c, { company: target, exceptUser: user }, type, { jobId: job.id, job: job.title, number: job.number, ...data });
}

module.exports = { STAGES, TRANSITIONS, OPEN, ADDRESS_VISIBLE_FROM, setStatus, event, loadJob, requireSide, otherCompany, notifyOther };
