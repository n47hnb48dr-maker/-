'use strict';
const config = require('./config');
const db = require('./db');
const realtime = require('./lib/realtime');
const { build } = require('./app');

async function main() {
  const problems = config.validateForProduction();
  if (problems.length) {
    console.error(`Refusing to start in production. Missing/invalid: ${problems.join(', ')}`);
    process.exit(1);
  }
  await db.migrate();
  const app = await build();
  await realtime.start(app.log);
  if (config.workerInProcess) require('./worker').start(app.log);
  await app.listen({ port: config.port, host: config.host });
  app.log.warn(`Davylen (${config.env}) listening on ${config.publicUrl}`);
  const stop = async () => { await app.close(); await realtime.stop(); await db.pool.end(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
