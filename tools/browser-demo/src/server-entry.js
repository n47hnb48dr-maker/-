import './shims/globals.js';
import './env.js';
import { PGlite } from '@electric-sql/pglite';
import db from './db-pglite.js';
import { mollie } from './fake-mollie.js';

const realFetch = globalThis.fetch.bind(globalThis);
// Server-side fetch: the Mollie test double answers in the page; other external services are
// unreachable here, so the server uses its built-in fallbacks (city list instead of PDOK, etc.).
globalThis.fetch = async (url, opts = {}) => {
  const s = String(url);
  if (s.startsWith('https://mollie.demo.local')) {
    const u = new URL(s);
    const r = await mollie.handle(opts.method || 'GET', u.pathname, typeof opts.body === 'string' ? opts.body : opts.body?.toString?.());
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/hal+json' } });
  }
  if (/^https?:/.test(s) && !s.startsWith(location.origin)) throw new TypeError('offline demo');
  return realFetch(url, opts);
};

async function fetchWithProgress(url, onBytes) {
  const res = await realFetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const reader = res.body.getReader(); const chunks = [];
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); onBytes(value.length); }
  return new Blob(chunks);
}

let queue = Promise.resolve();
const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

export async function boot({ base = './', onProgress = () => {} } = {}) {
  let got = 0; const tick = (n) => { got += n; onProgress(got); };
  // The page host serves only common web file types, so the PGlite file bundle and the database
  // snapshot are shipped as base64 text and decoded here.
  const fromBase64 = async (blob) => {
    const s = (await blob.text()).replace(/\s+/g, '');
    if (Uint8Array.fromBase64) return new Blob([Uint8Array.fromBase64(s)]);
    const bin = atob(s); const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Blob([u]);
  };
  const [wasm, initdb, data64, dump64] = await Promise.all([
    fetchWithProgress(base + 'pglite.wasm', tick), fetchWithProgress(base + 'initdb.wasm', tick),
    fetchWithProgress(base + 'pglite-data.b64.txt', tick), fetchWithProgress(base + 'davylen-db.b64.txt', tick),
  ]);
  const [data, dump] = await Promise.all([fromBase64(data64), fromBase64(dump64)]);
  const [pgliteWasmModule, initdbWasmModule] = await Promise.all([WebAssembly.compile(await wasm.arrayBuffer()), WebAssembly.compile(await initdb.arrayBuffer())]);
  const pg = new PGlite({ pgliteWasmModule, initdbWasmModule, fsBundle: data, loadDataDir: dump, relaxedDurability: true, parsers: { 20: Number, 1700: Number, 1082: (v) => v } });
  await pg.waitReady;
  db.init(pg);
  const { build } = await import('../../../server/app.js');
  const realtime = await import('../../../server/lib/realtime.js');
  const app = await build();
  await realtime.start();
  const handle = (o) => serial(() => app.inject(o));
  return { handle, mollie, db, pg };
}
