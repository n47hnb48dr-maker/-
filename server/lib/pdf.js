'use strict';
const path = require('node:path');
const PDFDocument = require('pdfkit');

const FONT = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const BOLD = path.join(__dirname, '..', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');

/** Renders a simple document: { title, subtitle, watermark, sections:[{heading,text}], table:{head,rows}, footer } → Buffer */
function render({ title, subtitle, watermark, sections = [], tables = [], footer }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: title, Producer: 'Davylen' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    doc.registerFont('r', FONT); doc.registerFont('b', BOLD);
    const mark = () => {
      if (!watermark) return;
      // text() at a fixed position moves the cursor; keep it where the page content starts.
      const { x, y } = doc;
      doc.save().font('b').fontSize(42).fillColor('#c43c3c').opacity(0.12).rotate(-35, { origin: [300, 420] }).text(watermark, 60, 400, { width: 500, align: 'center' }).restore();
      doc.opacity(1).fillColor('#222');
      doc.x = x; doc.y = y;
    };
    mark(); doc.on('pageAdded', mark);
    doc.font('b').fontSize(18).fillColor('#183f3c').text(title);
    if (subtitle) doc.font('r').fontSize(10).fillColor('#555').text(subtitle);
    doc.moveDown();
    for (const s of sections) {
      doc.font('b').fontSize(11).fillColor('#222').text(s.heading);
      doc.font('r').fontSize(9.5).fillColor('#222').text(s.text || '', { lineGap: 1.5 });
      doc.moveDown(0.7);
    }
    for (const t of tables) {
      if (t.title) doc.font('b').fontSize(11).text(t.title);
      const widths = t.widths || t.head.map(() => (495 / t.head.length));
      const row = (cells, font) => {
        const y = doc.y; let x = 50, h = 0;
        cells.forEach((cell, i) => {
          doc.font(font).fontSize(9).text(String(cell ?? ''), x, y, { width: widths[i] - 6, align: i === cells.length - 1 ? 'right' : 'left' });
          h = Math.max(h, doc.y - y); x += widths[i];
        });
        doc.y = y + h + 4; doc.x = 50;
      };
      row(t.head, 'b');
      t.rows.forEach((r) => row(r, 'r'));
      doc.moveDown();
    }
    if (footer) doc.font('r').fontSize(8).fillColor('#666').text(footer, 50, doc.y + 10);
    doc.end();
  });
}
module.exports = { render };
