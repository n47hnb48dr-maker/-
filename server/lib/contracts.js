'use strict';
const { sha256 } = require('./crypto');
const { canon } = require('./audit');
const { feeWithVat, splitSchedule } = require('./money');
const { getSetting } = require('./settings');
const { TEMPLATE } = require('./contract-template');

const DUE_LABEL = { on_booking: 'na boeking', on_start: 'bij aanvang', on_progress: 'tussentijds, na voortgangsrapport', on_acceptance: 'na goedkeuring' };
const DEFAULT_DUE = { deposit: 'on_booking', milestone: 'on_progress', final: 'on_acceptance' };

async function partySnapshot(c, companyId) {
  const co = (await c.query('SELECT * FROM companies WHERE id = $1', [companyId])).rows[0];
  const rep = (await c.query(`SELECT u.name, u.email FROM company_members m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 AND m.is_representative ORDER BY m.created_at LIMIT 1`, [companyId])).rows[0];
  return { id: co.id, tradeName: co.trade_name, legalName: co.legal_name, legalForm: co.legal_form, kvk: co.kvk, btwId: co.btw_id,
    address: `${co.street}, ${co.postcode} ${co.city}`, verification: co.verification_status, representative: rep || null };
}

async function buildContent(c, { job, offer, version, number }) {
  const fee = await feeWithVat(c, version.fee_cents);
  const months = Number(await getSetting(c, 'warranty_months_default', 12));
  const schedule = splitSchedule(version.total_cents, version.payment_schedule).map((x) => {
    const due = x.due || DEFAULT_DUE[x.kind] || 'on_acceptance';
    return { ...x, due, dueLabel: DUE_LABEL[due] };
  });
  return {
    number, jobNumber: job.number, templateCode: TEMPLATE.code, templateVersion: TEMPLATE.version, offerVersion: version.version,
    client: await partySnapshot(c, job.company_id), contractor: await partySnapshot(c, offer.company_id),
    site: { street: job.street, postcode: job.postcode, city: job.city },
    scope: { title: job.title, description: job.description, buildingType: job.building_type, sector: job.sector, locationType: job.location_type,
      wallArea: job.wall_area_m2, ceilingArea: job.ceiling_area_m2, surfaces: job.surfaces, prepWork: job.prep_work, filler: job.filler, sanding: job.sanding,
      primer: job.primer, coats: job.coats, paintType: job.paint_type, paintColor: job.paint_color, scaffolding: job.scaffolding, lift: job.lift,
      materialsBy: job.materials_by, equipmentBy: job.equipment_by, qualifications: job.qualifications },
    price: { labour: version.labour_cents, materials: version.materials_cents, transport: version.transport_cents, equipment: version.equipment_cents, extras: version.extras_cents,
      net: version.net_cents, taxCode: version.tax_code, vatRate: version.vat_rate, reverseCharge: version.reverse_charge, vat: version.vat_cents, total: version.total_cents },
    platformFee: { pct: version.fee_pct, net: fee.net, vat: fee.vat, gross: fee.gross, paidBy: 'contractor' },
    dates: { start: version.start_date, end: version.end_date, people: version.people },
    crewId: offer.crew_id,
    payment: { terms: version.payment_terms || job.payment_terms, schedule },
    warranty: { months, terms: job.warranty_terms },
    changeOrders: [], amendments: [],
  };
}

const hashOf = (content) => sha256(canon(content));

async function addVersion(c, contractId, content, reason) {
  const prev = (await c.query('SELECT version, content_hash FROM contract_versions WHERE contract_id = $1 ORDER BY version DESC LIMIT 1', [contractId])).rows[0];
  const version = (prev?.version || 0) + 1;
  const hash = hashOf(content);
  const row = (await c.query(`INSERT INTO contract_versions(contract_id, version, reason, content, content_hash, prev_hash) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [contractId, version, reason, content, hash, prev?.content_hash || null])).rows[0];
  await c.query('UPDATE contracts SET current_version = $2 WHERE id = $1', [contractId, version]);
  return row;
}

async function createContract(c, { job, offer, version }) {
  const n = (await c.query(`SELECT count(*) + 1 AS n FROM contracts WHERE job_id = $1`, [job.id])).rows[0].n;
  const number = `${job.number}-OVK${n}`;
  const content = await buildContent(c, { job, offer, version, number });
  const contract = (await c.query(`INSERT INTO contracts(number, job_id, offer_id, client_company_id, contractor_company_id, template_code, template_version)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [number, job.id, offer.id, job.company_id, offer.company_id, TEMPLATE.code, TEMPLATE.version])).rows[0];
  const v = await addVersion(c, contract.id, content, 'initial');
  return { contract, version: v };
}

/** Amendment (meerwerk, new dates): new immutable version; both confirmations are recorded as signatures. */
async function amend(c, contractId, mutate, reason, confirmations) {
  const cur = (await c.query(`SELECT v.content FROM contract_versions v JOIN contracts k ON k.id = v.contract_id AND v.version = k.current_version WHERE k.id = $1`, [contractId])).rows[0];
  const content = structuredClone(cur.content);
  mutate(content);
  const v = await addVersion(c, contractId, content, reason);
  for (const s of confirmations) {
    await c.query(`INSERT INTO contract_signatures(contract_version_id, company_id, user_id, signer_name, content_hash) VALUES ($1,$2,$3,$4,$5)`,
      [v.id, s.companyId, s.userId, s.name, v.content_hash]);
  }
  return v;
}

async function currentContract(c, jobId) {
  return (await c.query(`SELECT k.*, v.content, v.content_hash, v.id AS version_id FROM contracts k JOIN contract_versions v ON v.contract_id = k.id AND v.version = k.current_version
    WHERE k.job_id = $1 AND k.status IN ('pending_signatures','signed') ORDER BY k.created_at DESC LIMIT 1`, [jobId])).rows[0] || null;
}

module.exports = { buildContent, createContract, addVersion, amend, hashOf, currentContract, DUE_LABEL, DEFAULT_DUE };
