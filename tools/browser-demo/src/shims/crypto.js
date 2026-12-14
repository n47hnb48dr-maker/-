'use strict';
const { Buffer } = require('buffer');
const { sha256 } = require('@noble/hashes/sha2.js');
const { sha1 } = require('@noble/hashes/legacy.js');
const { hmac } = require('@noble/hashes/hmac.js');
const { scrypt } = require('@noble/hashes/scrypt.js');
const { gcm } = require('@noble/ciphers/aes.js');
const HASH = { sha256, sha1 };
const bytes = (v) => (typeof v === 'string' ? new TextEncoder().encode(v) : v instanceof Uint8Array ? v : new Uint8Array(v));
const cat = (arr) => { const n = arr.reduce((s, a) => s + a.length, 0); const o = new Uint8Array(n); let i = 0; for (const a of arr) { o.set(a, i); i += a.length; } return o; };
const out = (u8, enc) => { const b = Buffer.from(u8); return enc ? b.toString(enc) : b; };
function createHash(alg) { const parts = []; return { update(v) { parts.push(bytes(v)); return this; }, digest(enc) { return out(HASH[alg](cat(parts)), enc); } }; }
function createHmac(alg, key) { const parts = []; return { update(v) { parts.push(bytes(v)); return this; }, digest(enc) { return out(hmac(HASH[alg], bytes(key), cat(parts)), enc); } }; }
function randomBytes(n) { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return Buffer.from(b); }
// Demo: the work factor is capped so passwords hash quickly on a phone (the server uses N=32768).
function scryptSync(pw, salt, len, o = {}) { return Buffer.from(scrypt(bytes(pw), bytes(salt), { N: Math.min(o.N || 1024, 1024), r: o.r || 8, p: o.p || 1, dkLen: len })); }
function timingSafeEqual(a, b) { if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length'); let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
function createCipheriv(alg, key, iv) {
  const parts = []; let tag;
  return { update(v) { parts.push(bytes(v)); return Buffer.alloc(0); }, final() { const r = gcm(bytes(key), bytes(iv)).encrypt(cat(parts)); tag = r.slice(r.length - 16); return Buffer.from(r.slice(0, r.length - 16)); }, getAuthTag() { return Buffer.from(tag); } };
}
function createDecipheriv(alg, key, iv) {
  const parts = []; let tag;
  return { setAuthTag(t) { tag = bytes(t); }, update(v) { parts.push(bytes(v)); return Buffer.alloc(0); }, final() { return Buffer.from(gcm(bytes(key), bytes(iv)).decrypt(cat([...parts, tag]))); } };
}
const randomUUID = () => globalThis.crypto.randomUUID();
const randomInt = (a, b) => { if (b === undefined) { b = a; a = 0; } return a + Math.floor(Math.random() * (b - a)); };
module.exports = { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv, randomUUID, randomInt, webcrypto: globalThis.crypto };
