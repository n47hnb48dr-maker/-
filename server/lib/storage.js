'use strict';
// Encrypted file storage. Files are validated by their content (magic bytes), not by the
// name or the browser's MIME type, and are written AES-256-GCM encrypted to STORAGE_DIR.
// For multi-server deployments mount shared storage or replace put/get with an S3 client.
const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('../config');
const { encryptBuffer, decryptBuffer, sha256, randomToken } = require('./crypto');
const { fail } = require('./errors');

const SIGNATURES = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  { mime: 'video/mp4', ext: 'mp4', test: (b) => b.subarray(4, 8).toString() === 'ftyp' && !/^(heic|heix|mif1)/.test(b.subarray(8, 12).toString()) },
  { mime: 'image/heic', ext: 'heic', test: (b) => b.subarray(4, 8).toString() === 'ftyp' && /^(heic|heix|mif1)/.test(b.subarray(8, 12).toString()) },
  { mime: 'audio/webm', ext: 'webm', test: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  { mime: 'audio/ogg', ext: 'ogg', test: (b) => b.subarray(0, 4).toString() === 'OggS' },
];
const ALLOWED = {
  verification: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
  job_media: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'video/mp4', 'application/pdf'],
  portfolio: ['image/jpeg', 'image/png', 'image/webp'],
  review: ['image/jpeg', 'image/png', 'image/webp'],
  progress: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'],
  chat: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'audio/webm', 'audio/ogg', 'video/mp4'],
  evidence: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4'],
};

function sniff(buf) {
  return SIGNATURES.find((s) => buf.length >= 12 && s.test(buf)) || null;
}

function safeName(name) {
  return String(name || 'file').normalize('NFKC').replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
}

async function put(buf) {
  const key = `${new Date().toISOString().slice(0, 7)}/${randomToken(18)}`;
  const file = path.join(config.storageDir, key);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, encryptBuffer(buf), { mode: 0o600 });
  return key;
}
async function get(key) {
  if (!/^\d{4}-\d{2}\/[A-Za-z0-9_-]+$/.test(key)) fail('document.not_found', 404);
  return decryptBuffer(await fs.readFile(path.join(config.storageDir, key)));
}
async function remove(key) {
  await fs.rm(path.join(config.storageDir, key), { force: true });
}

/** Validates and stores an upload, returns the documents row. */
async function saveDocument(c, { buf, filename, purpose, companyId, userId, jobId = null, visibility = 'private', retentionDays }) {
  if (!buf?.length) fail('upload.empty');
  if (buf.length > config.maxUploadMb * 1024 * 1024) fail('upload.too_large', 413, { mb: config.maxUploadMb });
  const kind = sniff(buf);
  const allowed = ALLOWED[purpose] || ALLOWED.evidence;
  if (!kind || !allowed.includes(kind.mime)) fail('upload.type_not_allowed', 415);
  const key = await put(buf);
  const retention = retentionDays ? new Date(Date.now() + retentionDays * 864e5).toISOString().slice(0, 10) : null;
  const { rows } = await c.query(
    `INSERT INTO documents(company_id, uploaded_by, purpose, visibility, job_id, filename, mime, size_bytes, sha256, storage_key, retention_until)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, filename, mime, size_bytes, purpose, visibility, created_at`,
    [companyId, userId, purpose, visibility, jobId, safeName(filename), kind.mime, buf.length, sha256(buf), key, retention],
  );
  return rows[0];
}

module.exports = { sniff, put, get, remove, saveDocument, safeName, ALLOWED };
