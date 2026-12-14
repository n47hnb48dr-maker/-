'use strict';
// Sends queued e-mails from email_outbox. MAIL_TRANSPORT=log keeps them in the database only
// (demo/test: the demo UI shows the verification link), smtp sends through SMTP_URL.
const config = require('../config');
let transporter;

async function sendQueued(db, limit = 20) {
  const { rows } = await db.query(`SELECT * FROM email_outbox WHERE status = 'queued' AND attempts < 5 ORDER BY id LIMIT $1`, [limit]);
  for (const m of rows) {
    try {
      if (config.mail.transport === 'smtp') {
        transporter ||= require('nodemailer').createTransport(config.mail.smtpUrl);
        await transporter.sendMail({ from: config.mail.from, to: m.to_email, subject: m.subject, text: m.body });
        await db.query(`UPDATE email_outbox SET status='sent', sent_at=now(), attempts=attempts+1 WHERE id=$1`, [m.id]);
      } else {
        await db.query(`UPDATE email_outbox SET status='logged', sent_at=now(), attempts=attempts+1 WHERE id=$1`, [m.id]);
      }
    } catch (e) {
      await db.query(`UPDATE email_outbox SET attempts=attempts+1, error=$2, status=CASE WHEN attempts>=4 THEN 'failed' ELSE 'queued' END WHERE id=$1`, [m.id, String(e.message).slice(0, 500)]);
    }
  }
  return rows.length;
}
module.exports = { sendQueued };
