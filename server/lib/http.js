'use strict';
// Small helpers shared by the route modules.
const { fail } = require('./errors');

function requireUser(req, { verified = true } = {}) {
  if (!req.user) fail('auth.required', 401);
  if (verified && !req.user.email_verified) fail('auth.email_not_verified', 403);
  return req.user;
}

// JSON-schema shorthands
const str = (max = 200, extra = {}) => ({ type: 'string', maxLength: max, ...extra });
const int = (min = 0, max = 2_000_000_000) => ({ type: 'integer', minimum: min, maximum: max });
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const uuid = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };
const bool = { type: 'boolean' };
const obj = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const body = (properties, required = []) => ({ schema: { body: obj(properties, required) } });
const idParam = { params: obj({ id: uuid }, ['id']) };
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Reads a multipart upload (one file + text fields) into memory with the size limit enforced. */
async function readUpload(req) {
  const fields = {}; let file = null;
  for await (const part of req.parts()) {
    if (part.type === 'file') {
      if (file) { await part.toBuffer(); continue; }
      file = { buf: await part.toBuffer(), filename: part.filename, mimetype: part.mimetype };
    } else fields[part.fieldname] = String(part.value).slice(0, 2000);
  }
  if (!file) fail('upload.empty');
  return { file, fields };
}

module.exports = { requireUser, str, int, date, uuid, bool, obj, body, idParam, today, addDays, readUpload };
