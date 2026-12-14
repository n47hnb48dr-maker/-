'use strict';
// Server-Sent Events hub fed by PostgreSQL LISTEN/NOTIFY. Every app instance listens, so
// events reach the user no matter which instance holds the SSE connection.
const { Client } = require('pg');
const config = require('../config');

const clients = new Map(); // userId → Set(reply.raw)
let listener;

async function start(log) {
  listener = new Client({ connectionString: config.databaseUrl });
  listener.on('error', (e) => log?.error?.(e, 'realtime listener error'));
  await listener.connect();
  await listener.query('LISTEN davylen_events');
  listener.on('notification', (msg) => {
    let ev; try { ev = JSON.parse(msg.payload); } catch { return; }
    const set = clients.get(ev.u);
    if (!set) return;
    const { u, ...rest } = ev;
    for (const res of set) res.write(`event: ${rest.t}\ndata: ${JSON.stringify(rest)}\n\n`);
  });
}

function attach(userId, res) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => { clearInterval(ping); clients.get(userId)?.delete(res); });
}

async function stop() {
  for (const set of clients.values()) for (const res of set) res.end();
  clients.clear();
  if (listener) await listener.end().catch(() => {});
}

module.exports = { start, attach, stop };
