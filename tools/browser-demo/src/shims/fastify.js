'use strict';
// A small in-page stand-in for Fastify: the project's route modules register on it unchanged, and
// requests from the web client are dispatched to them without a network. Validation uses Ajv with
// Fastify's default options (removeAdditional, useDefaults, coerceTypes: 'array').
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const ajv = new Ajv({ logger: false, removeAdditional: true, useDefaults: true, coerceTypes: 'array', allErrors: false, strict: false });
addFormats(ajv);
const fallback = require('./validator.js');
let canEval = true;
const compile = (schema) => {
  if (canEval) { try { return ajv.compile(schema); } catch (e) { if (!(e instanceof EvalError) && !/unsafe-eval|Content Security Policy|Function/i.test(String(e.message))) throw e; canEval = false; } }
  return fallback.compile(schema);
};

function compilePath(p) {
  const keys = [];
  const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\/:([A-Za-z0-9_]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }).replace(/\*/g, '.*') + '/?$');
  return { re, keys };
}
function parseQuery(qs) {
  const q = {};
  for (const [k, v] of new URLSearchParams(qs)) { if (k in q) q[k] = [].concat(q[k], v); else q[k] = v; }
  return q;
}
function parseCookies(h) {
  const c = {};
  for (const part of String(h || '').split(/;\s*/)) { const i = part.indexOf('='); if (i > 0) c[part.slice(0, i)] = decodeURIComponent(part.slice(i + 1)); }
  return c;
}

function Fastify() {
  const root = { routes: [], hooks: { onRequest: [], onSend: [] }, reqDecor: [], errorHandler: null, notFound: null };
  const log = { info() {}, warn: (...a) => console.warn(...a), error: (...a) => console.error(...a), debug() {}, trace() {}, fatal: (...a) => console.error(...a), child() { return log; } };
  const make = (prefix) => {
    const app = {
      log, prefix,
      decorate(k, v) { app[k] = v; base[k] = v; return app; },
      decorateRequest(k, v) { root.reqDecor.push([k, v]); return app; },
      decorateReply() { return app; },
      addHook(name, fn) { (root.hooks[name] ||= []).push(fn); return app; },
      addContentTypeParser() { return app; },
      setErrorHandler(fn) { root.errorHandler = fn; return app; },
      setNotFoundHandler(fn) { root.notFound = fn; return app; },
      async register(plugin, opts = {}) {
        if (plugin?.__stub) return app;
        const fn = plugin?.default || plugin;
        const child = make((prefix || '') + (opts.prefix || ''));
        Object.setPrototypeOf(child, app);
        await fn(child, opts);
        return app;
      },
      async ready() { return app; }, async close() {}, async listen() {},
      route(o) { return add(o.method, o.url, o, o.handler); },
    };
    const add = (method, path, opts, handler) => {
      if (typeof opts === 'function') { handler = opts; opts = {}; }
      const full = (prefix || '') + path;
      const { re, keys } = compilePath(full);
      const s = opts.schema || {};
      const v = {};
      for (const part of ['body', 'querystring', 'params']) if (s[part]) v[part] = compile(s[part]);
      for (const m of [].concat(method)) root.routes.push({ method: m, path: full, re, keys, v, handler });
      return app;
    };
    for (const m of ['get', 'post', 'patch', 'put', 'delete', 'head', 'options']) app[m] = (p, o, h) => add(m.toUpperCase(), p, o, h);
    return app;
  };
  const base = make('');
  base.inject = (o) => dispatch(o);

  async function dispatch({ method = 'GET', url, headers = {}, body, parts }) {
    const hdrs = Object.fromEntries(Object.entries(headers).map(([k, val]) => [k.toLowerCase(), val]));
    const u = new URL(url, 'http://local');
    const req = { method, url: u.pathname + u.search, routerPath: u.pathname, headers: hdrs, query: parseQuery(u.search), params: {}, body, ip: '127.0.0.1', ips: [], hostname: 'demo.davylen.local', protocol: 'https', log, cookies: parseCookies(hdrs.cookie), raw: { headers: hdrs } };
    req.parts = async function* () { for (const p of parts || []) yield p; };
    for (const [k, val] of root.reqDecor) {
      if (val && typeof val === 'object' && typeof val.getter === 'function') Object.defineProperty(req, k, { get: val.getter, configurable: true, enumerable: true });
      else if (!(k in req)) req[k] = val;
    }
    const reply = {
      statusCode: 200, _headers: {}, _cookies: [], sent: false, hijacked: false, payload: undefined, request: req,
      code(c) { this.statusCode = c; return this; }, status(c) { this.statusCode = c; return this; },
      header(k, val) { this._headers[k.toLowerCase()] = val; return this; }, headers(o) { for (const [k, val] of Object.entries(o)) this.header(k, val); return this; },
      getHeader(k) { return this._headers[k.toLowerCase()]; }, removeHeader(k) { delete this._headers[k.toLowerCase()]; return this; },
      type(t) { return this.header('content-type', t); },
      send(p) { this.sent = true; this.payload = p; return this; },
      redirect(a, b) { const [to, code] = typeof a === 'number' ? [b, a] : [a, b || 302]; this.statusCode = code; this.header('location', to); this.sent = true; this.payload = ''; return this; },
      setCookie(name, value, opts = {}) { this._cookies.push({ name, value, opts }); return this; },
      clearCookie(name) { this._cookies.push({ name, value: '', opts: { maxAge: 0 } }); return this; },
      hijack() { this.hijacked = true; return this; },
    };
    reply.raw = { _chunks: [], writeHead(s, h) { reply.statusCode = s; Object.assign(reply._headers, h); }, write(c) { (reply.raw.onwrite || ((x) => reply.raw._chunks.push(x)))(c); return true; }, end() { reply.raw.closed = true; reply.raw.onclose?.(); }, on(ev, fn) { if (ev === 'close') reply.raw._close = fn; } };
    let payload;
    try {
      for (const h of root.hooks.onRequest) await h(req, reply);
      const route = root.routes.find((r) => r.method === method && r.re.test(u.pathname)) || (method === 'HEAD' && root.routes.find((r) => r.method === 'GET' && r.re.test(u.pathname)));
      if (!route) {
        const out = await root.notFound(req, reply);
        payload = reply.sent ? reply.payload : out;
      } else {
        const m = route.re.exec(u.pathname);
        route.keys.forEach((k, i) => { req.params[k] = decodeURIComponent(m[i + 1]); });
        for (const [part, key] of [['params', 'params'], ['querystring', 'query'], ['body', 'body']]) {
          const fn = route.v[part];
          if (!fn) continue;
          if (part === 'body' && req.body === undefined) continue;
          if (!fn(req[key])) { const e = new Error('validation'); e.validation = fn.errors; e.statusCode = 400; throw e; }
        }
        const out = await route.handler.call(base, req, reply);
        if (reply.hijacked) return { status: 200, headers: reply._headers, hijacked: true, raw: reply.raw, cookies: [] };
        payload = reply.sent ? reply.payload : out;
      }
    } catch (err) {
      reply.sent = false;
      const out = await root.errorHandler(err, req, reply);
      payload = reply.sent ? reply.payload : out;
    }
    for (const h of root.hooks.onSend) payload = (await h(req, reply, payload)) ?? payload;
    let bodyOut, ct = reply._headers['content-type'];
    if (payload instanceof Uint8Array) { bodyOut = payload; ct ||= 'application/octet-stream'; }
    else if (typeof payload === 'string') { bodyOut = payload; ct ||= 'text/plain; charset=utf-8'; }
    else if (payload === undefined || payload === null) { bodyOut = ''; }
    else { bodyOut = JSON.stringify(payload); ct ||= 'application/json; charset=utf-8'; }
    if (ct) reply._headers['content-type'] = ct;
    return { status: reply.statusCode, headers: reply._headers, body: bodyOut, cookies: reply._cookies };
  }
  return base;
}
module.exports = Fastify;
module.exports.default = Fastify;
module.exports.fastify = Fastify;
