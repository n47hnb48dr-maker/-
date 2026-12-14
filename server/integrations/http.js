'use strict';
const { AppError } = require('../lib/errors');
/** fetch with timeout; throws AppError(code, 502) on network/HTTP failure. */
async function call(url, opts = {}, { code = 'integration.unavailable', timeout = 10000 } = {}) {
  let res;
  try {
    res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeout) });
  } catch {
    throw new AppError(code, 502);
  }
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) { const e = new AppError(code, res.status === 404 ? 404 : 502, { status: res.status }); e.body = json || text; throw e; }
  return json;
}
module.exports = { call };
