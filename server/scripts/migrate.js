'use strict';
// Applies pending SQL migrations from server/migrations (idempotent). Usage: npm run migrate
const db = require('../db');
db.migrate().then(() => db.pool.end()).then(() => console.log('migrations up to date'))
  .catch((e) => { console.error(e); process.exit(1); });
