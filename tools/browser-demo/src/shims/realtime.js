'use strict';
// In-page replacement for server/lib/realtime.js: PGlite LISTEN/NOTIFY → open event streams.
const db = require('__DB__');
const clients = new Map();
async function start() {
  await db.pg.listen('davylen_events', (payload) => {
    let ev; try { ev = JSON.parse(payload); } catch { return; }
    const set = clients.get(ev.u); if (!set) return;
    const { u, ...rest } = ev;
    for (const res of set) res.write(`event: ${rest.t}\ndata: ${JSON.stringify(rest)}\n\n`);
  });
}
function attach(userId, res) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(res);
  res.on('close', () => clients.get(userId)?.delete(res));
  res.onclose = () => clients.get(userId)?.delete(res);
}
async function stop() {}
module.exports = { start, attach, stop };
