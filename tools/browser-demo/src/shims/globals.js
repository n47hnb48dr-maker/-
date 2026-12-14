import { Buffer } from 'buffer';
globalThis.Buffer = Buffer;
globalThis.global = globalThis;
const env = {};
globalThis.process = globalThis.process || {
  env, platform: 'browser', version: 'v22.0.0', versions: {}, argv: [], pid: 1,
  cwd: () => '/', nextTick: (f, ...a) => queueMicrotask(() => f(...a)), emitWarning() {}, on() {}, exit() {},
  hrtime: Object.assign((p) => { const t = performance.now(); const s = Math.floor(t / 1000), n = Math.floor((t % 1000) * 1e6); return p ? [s - p[0], n - p[1]] : [s, n]; }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }),
  memoryUsage: () => ({ heapUsed: 0 }), uptime: () => performance.now() / 1000,
};
globalThis.setImmediate ||= (f, ...a) => setTimeout(f, 0, ...a);
// The "buffer" package lacks base64url, which the server uses for tokens.
const toStr = Buffer.prototype.toString;
Buffer.prototype.toString = function (enc, ...rest) {
  if (enc === 'base64url') return toStr.call(this, 'base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return toStr.call(this, enc, ...rest);
};
const from = Buffer.from;
Buffer.from = function (v, enc, ...rest) {
  if (typeof v === 'string' && enc === 'base64url') return from.call(Buffer, v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return from.call(Buffer, v, enc, ...rest);
};
const isEnc = Buffer.isEncoding;
Buffer.isEncoding = (e) => e === 'base64url' || isEnc(e);
