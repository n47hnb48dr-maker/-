'use strict';
async function getSetting(c, key, fallback = null) {
  const r = (await c.query('SELECT value FROM platform_settings WHERE key = $1', [key])).rows[0];
  return r ? r.value : fallback;
}
async function setSetting(c, key, value, userId) {
  await c.query(`INSERT INTO platform_settings(key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [key, JSON.stringify(value), userId]);
}
module.exports = { getSetting, setSetting };
