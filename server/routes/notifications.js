'use strict';
const { requireUser, uuid, obj, bool } = require('../lib/http');

module.exports = async function routes(app) {
  const { db } = app;
  app.get('/notifications', async (req) => {
    const user = requireUser(req, { verified: false });
    return db.many(db, 'SELECT id, type, data, read_at, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100', [user.id]);
  });
  app.post('/notifications/read', { schema: { body: obj({ ids: { type: 'array', items: uuid, maxItems: 200 }, all: bool }) } }, async (req) => {
    const user = requireUser(req, { verified: false });
    if (req.body?.all) await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [user.id]);
    else await db.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2) AND read_at IS NULL', [user.id, req.body?.ids || []]);
    return { ok: true };
  });
};
