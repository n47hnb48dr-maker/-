'use strict';
const { feeWithVat, splitSchedule } = require('./money');

// When a scheduled payment may be paid, relative to the job status.
const PAYABLE_FROM = {
  on_booking: ['booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted'],
  on_start: ['started', 'in_progress', 'submitted', 'revision_requested', 'accepted'],
  on_progress: ['in_progress', 'submitted', 'revision_requested', 'accepted'],
  on_acceptance: ['accepted'],
};
const payable = (payment, jobStatus) => payment.status === 'due' || ['open', 'failed', 'expired', 'canceled'].includes(payment.status)
  ? PAYABLE_FROM[payment.due_on].includes(jobStatus) : false;

/** Splits a fee proportionally over amounts; the last part absorbs rounding. */
function splitFee(feeGross, amounts, total) {
  let left = feeGross;
  return amounts.map((a, i) => {
    const f = i === amounts.length - 1 ? left : Math.round((feeGross * a) / total);
    left -= f; return f;
  });
}

async function createSchedule(c, job, contractId, content) {
  const total = content.price.total;
  const fee = await feeWithVat(c, content.platformFee.net);
  const items = splitSchedule(total, content.payment.schedule.map(({ kind, pct, label, due }) => ({ kind, pct, label, due })));
  const fees = splitFee(fee.gross, items.map((i) => i.amount), total);
  let seq = 1;
  for (const [i, it] of items.entries()) {
    await c.query(`INSERT INTO payments(job_id, contract_id, kind, label, amount_cents, fee_cents, due_on, seq) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [job.id, contractId, it.kind, it.label || null, it.amount, fees[i], it.due || content.payment.schedule[i].due || 'on_acceptance', seq++]);
  }
}

module.exports = { PAYABLE_FROM, payable, splitFee, createSchedule };
