'use strict';
const { fail } = require('../lib/errors');
const { date, obj, idParam } = require('../lib/http');
const { requireCompany, staffPerms } = require('../lib/permissions');
const { euro } = require('../lib/money');
const { getSetting } = require('../lib/settings');
const pdf = require('../lib/pdf');

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  // Neutralise spreadsheet formula injection and quote.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};
const toCsv = (head, rows) => `﻿${[head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
const amt = (c) => (c / 100).toFixed(2).replace('.', ',');

async function invoicePdf(c, inv) {
  const entity = await getSetting(c, 'legal_entity', {});
  const rows = inv.lines.map((l) => [l.description, `${l.rate}%`, euro(l.net), euro(l.vat)]);
  const notes = [];
  if (inv.reverse_charge) notes.push('Btw verlegd — omzetbelasting wordt verlegd naar de afnemer (verleggingsregeling).');
  if (inv.kind === 'work') notes.push(`Factuur opgemaakt door Davylen namens ${inv.issuer_snapshot.name} (factureren namens de leverancier; concept — zie juridische toetsing).`);
  return pdf.render({
    title: inv.kind === 'credit_note' ? 'Creditnota' : 'Factuur', subtitle: `${inv.number} · ${new Date(inv.issued_at).toISOString().slice(0, 10)}`,
    sections: [
      { heading: 'Van', text: `${inv.issuer_snapshot.name || entity.name}\n${inv.issuer_snapshot.address || ''}\nKVK ${inv.issuer_snapshot.kvk || '—'} · btw-id ${inv.issuer_snapshot.btw || '—'}` },
      { heading: 'Aan', text: `${inv.recipient_snapshot.name || ''}\n${inv.recipient_snapshot.address || ''}\nKVK ${inv.recipient_snapshot.kvk || '—'} · btw-id ${inv.recipient_snapshot.btw || '—'}` },
    ],
    tables: [{ head: ['Omschrijving', 'Btw', 'Excl. btw', 'Btw-bedrag'], widths: [255, 60, 90, 90], rows: [...rows, ['Totaal excl. btw', '', euro(inv.net_cents), ''], ['Btw', '', '', euro(inv.vat_cents)], ['Totaal incl. btw', '', '', euro(inv.gross_cents)]] }],
    footer: notes.join('\n') || undefined,
  });
}

module.exports = async function routes(app) {
  const { db } = app;

  app.get('/invoices', async (req) => {
    const ctx = requireCompany(req, 'finance');
    return db.many(db, `SELECT id, number, kind, issuer_company_id, recipient_company_id, job_id, net_cents, vat_cents, gross_cents, tax_code, reverse_charge, issued_at,
        issuer_snapshot->>'name' AS issuer_name, recipient_snapshot->>'name' AS recipient_name,
        CASE WHEN issuer_company_id = $1 THEN 'issued' ELSE 'received' END AS direction
      FROM invoices WHERE issuer_company_id = $1 OR recipient_company_id = $1 ORDER BY issued_at DESC`, [ctx.companyId]);
  });

  app.get('/invoices/:id/pdf', idParam, async (req, reply) => {
    const inv = await db.one(db, 'SELECT * FROM invoices WHERE id = $1', [req.params.id]);
    if (!inv) fail('invoice.not_found', 404);
    const mine = req.memberships?.map((m) => m.company_id) || [];
    const staff = req.user ? staffPerms(req.user).includes('finance') : false;
    if (!staff && !mine.includes(inv.issuer_company_id) && !mine.includes(inv.recipient_company_id)) fail('invoice.not_found', 404);
    if (!staff) requireCompany(req, 'finance');
    reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="${inv.number}.pdf"`);
    return reply.send(await invoicePdf(db, inv));
  });

  const range = { schema: { querystring: obj({ from: date, to: date }, ['from', 'to']) } };

  app.get('/exports/transactions.csv', range, async (req, reply) => {
    const ctx = requireCompany(req, 'finance');
    const rows = await db.many(db, `SELECT p.created_at, p.paid_at, j.number, j.title, p.kind, p.status, p.amount_cents, p.fee_cents, p.refunded_cents, p.method, p.provider_ref,
        CASE WHEN k.client_company_id = $1 THEN 'uitgaand' ELSE 'inkomend' END AS direction
      FROM payments p JOIN contracts k ON k.id = p.contract_id JOIN jobs j ON j.id = p.job_id
      WHERE (k.client_company_id = $1 OR k.contractor_company_id = $1) AND p.created_at::date BETWEEN $2 AND $3 ORDER BY p.created_at`, [ctx.companyId, req.query.from, req.query.to]);
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="davylen-transacties-${req.query.from}-${req.query.to}.csv"`);
    return toCsv(['aangemaakt', 'betaald', 'order', 'project', 'soort', 'status', 'bedrag', 'commissie', 'terugbetaald', 'methode', 'referentie', 'richting'],
      rows.map((r) => [new Date(r.created_at).toISOString(), r.paid_at ? new Date(r.paid_at).toISOString() : '', r.number, r.title, r.kind, r.status, amt(r.amount_cents), amt(r.fee_cents), amt(r.refunded_cents), r.method, r.provider_ref, r.direction]));
  });

  app.get('/exports/transactions.pdf', range, async (req, reply) => {
    const ctx = requireCompany(req, 'finance');
    const rows = await db.many(db, `SELECT p.paid_at, p.created_at, j.number, p.kind, p.status, p.amount_cents, p.fee_cents FROM payments p JOIN contracts k ON k.id = p.contract_id JOIN jobs j ON j.id = p.job_id
      WHERE (k.client_company_id = $1 OR k.contractor_company_id = $1) AND p.created_at::date BETWEEN $2 AND $3 ORDER BY p.created_at`, [ctx.companyId, req.query.from, req.query.to]);
    const buf = await pdf.render({ title: 'Transactieoverzicht', subtitle: `${req.query.from} – ${req.query.to}`,
      tables: [{ head: ['Datum', 'Order', 'Soort', 'Status', 'Bedrag'], widths: [80, 140, 90, 90, 95], rows: rows.map((r) => [new Date(r.paid_at || r.created_at).toISOString().slice(0, 10), r.number, r.kind, r.status, euro(r.amount_cents)]) }] });
    reply.header('Content-Type', 'application/pdf').header('Content-Disposition', 'attachment; filename="davylen-transacties.pdf"');
    return reply.send(buf);
  });

  // VAT summary per tax code (input for the btw-aangifte; to be checked by an accountant).
  app.get('/reports/tax', range, async (req) => {
    const ctx = requireCompany(req, 'finance');
    const q = (dir) => db.many(db, `SELECT kind, tax_code, reverse_charge, count(*) AS n, sum(net_cents) AS net, sum(vat_cents) AS vat, sum(gross_cents) AS gross
      FROM invoices WHERE ${dir} = $1 AND issued_at::date BETWEEN $2 AND $3 GROUP BY kind, tax_code, reverse_charge ORDER BY kind, tax_code`, [ctx.companyId, req.query.from, req.query.to]);
    return { from: req.query.from, to: req.query.to, issued: await q('issuer_company_id'), received: await q('recipient_company_id'), note: 'tax_report_disclaimer' };
  });
};

module.exports.toCsv = toCsv;
module.exports.invoicePdf = invoicePdf;
module.exports.amt = amt;
