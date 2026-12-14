'use strict';
// Builds the demo database in Node with PGlite: migrations + the project's own seed (through the real API),
// then dumps the data directory for the browser.
const fs = require('node:fs'); const path = require('node:path'); const Module = require('node:module');
const REPO = path.resolve(__dirname, '../..');
Object.assign(process.env, { APP_ENV: 'demo', PDOK_ENABLED: 'false', VIES_ENABLED: 'false', WEATHER_ENABLED: 'false', WORKER_IN_PROCESS: 'false',
  PUBLIC_URL: 'https://demo.davylen.local', MOLLIE_CLIENT_ID: 'app_demo', MOLLIE_CLIENT_SECRET: 'demo', MOLLIE_API_URL: 'https://mollie.demo.local',
  MOLLIE_OAUTH_URL: '#demo-mollie-oauth', MOLLIE_TESTMODE: 'true', MAP_TILE_URL: 'https://tiles.demo.local/{z}/{x}/{y}.png', STORAGE_DIR: path.join(__dirname, 'tmpstore'),
  DAVYLEN_ENV_FILE: '/nonexistent' });
const crypto = require('node:crypto');
const realScrypt = crypto.scryptSync;
crypto.scryptSync = (pw, salt, len, o = {}) => realScrypt(pw, salt, len, { ...o, N: Math.min(o.N || 1024, 1024), maxmem: 64 * 1024 * 1024 });
const ADAPTER = path.join(__dirname, 'src/db-pglite.js');
const orig = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
  const r = orig.call(this, req, parent, ...rest);
  return r === path.join(REPO, 'server/db.js') ? ADAPTER : r;
};
(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite({ parsers: { 20: Number, 1700: Number, 1082: (v) => v } });
  const db = require(ADAPTER); db.init(pg);
  const dir = path.join(REPO, 'server/migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
  await db.migrate(console.log, files);
  db.migrate = async () => {};
  require(path.join(REPO, 'server/scripts/seed-demo.js'));
  await db.endedP;
  await require('./src/seed-extra.js')(db);
  const blob = await pg.dumpDataDir('gzip');
  fs.writeFileSync(path.join(__dirname, 'out/davylen-db.tar.gz'), Buffer.from(await blob.arrayBuffer()));
  console.log('dump', fs.statSync(path.join(__dirname, 'out/davylen-db.tar.gz')).size);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
