// Core of the Davylen web client: safe HTML templating, API client, router, UI helpers.
// No inline event handlers (CSP script-src 'self'): actions use data-act / data-form attributes.
import { T, TE, LOC } from './i18n.js';

// ── HTML ──
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s ?? ''));
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : v === false || v == null ? '' : esc(v));
/** Tagged template: interpolations are escaped unless wrapped in raw() (or produced by h``). */
export function h(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += part(v) + strings[i + 1]; });
  return new Raw(out);
}
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const PATHS = {
  roller: 'M3 4h13v6H3z M16 7h3v6l-8 2v3 M9 18h4v4H9z', map: 'm3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2z M9 3v15 M15 6v15', bag: 'M3 7h18v13H3z M8 7V4h8v3 M3 12q9 5 18 0',
  cal: 'M3 6h18v15H3z M3 10h18 M7 3v6 M17 3v6', users: 'M15 20v-2a5 5 0 0 0-10 0v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M17 4q6 3 0 7 M18 14q4 1 3 6',
  bell: 'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5z M10 20q2 2 4 0', chev: 'm7 10 5 5 5-5', plus: 'M12 5v14 M5 12h14', minus: 'M5 12h14',
  pin: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0z M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0', building: 'M4 21V4h12v17 M16 11h4v10 M2 21h20 M8 8h1 M12 8h1 M8 12h1 M12 12h1 M9 21v-5h3v5',
  filter: 'M3 7h10 M17 7h4 M3 17h4 M11 17h10 M13 4v6 M7 14v6', target: 'M12 3v3 M12 18v3 M3 12h3 M18 12h3 M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0',
  x: 'm6 6 12 12 M18 6 6 18', check: 'm4 12 5 5L20 6', area: 'M3 20 20 3v17z M10 17l2 2 M14 13l2 2', sort: 'M4 7h15 M4 12h11 M4 17h7',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M3 12h18 M12 3q4 4.5 0 18 M12 3q-4 4.5 0 18', chat: 'M4 5h16v11H9l-5 4z', doc: 'M6 3h9l4 4v14H6z M14 3v5h5 M9 13h7 M9 17h7',
  euro: 'M18 6a7 7 0 1 0 0 12 M4 10h10 M4 14h10', shield: 'M12 3 4 6v6c0 5 4 8 8 9 4-1 8-4 8-9V6z m-3 9 2 2 4-4', star: 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3z M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8', mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3 M5 11a7 7 0 0 0 14 0 M12 18v3',
  clip: 'm21 11-9 9a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8', send: 'M4 12 20 4l-6 16-3-7z', route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4 M18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4 M6 15V9a4 4 0 0 1 4-4h6 M18 9v6a4 4 0 0 1-4 4H8',
  user: 'M20 21v-2a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8', logout: 'M15 4h4v16h-4 M10 8l-4 4 4 4 M6 12h11', alert: 'M12 3 2 21h20z M12 10v5 M12 18h.01',
  download: 'M12 4v12 M6 10l6 6 6-6 M4 20h16', sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10 M12 1v2 M12 21v2 M4 4l1.5 1.5 M18.5 18.5 20 20 M1 12h2 M21 12h2 M4 20l1.5-1.5 M18.5 5.5 20 4',
  menu: 'M4 6h16 M4 12h16 M4 18h16', lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4', copy: 'M8 8h12v12H8z M4 16V4h12', flag: 'M5 21V4 M5 4h11l-2 4 2 4H5',
  translate: 'M4 5h8 M8 3v2 M5 9q3 5 8 6 M11 5q-1 6-6 10 M13 21l4-10 4 10 M14.5 18h5',
};
export const icon = (k, cls = 'ico') => raw(`<svg class="${cls}" aria-hidden="true" viewBox="0 0 24 24"><path d="${PATHS[k] || PATHS.doc}"/></svg>`);

// ── State ──
export const state = { me: null, user: null, memberships: [], company: null, csrf: null, meta: null, unread: 0, route: null, env: null };
export const activeMembership = () => state.memberships.find((m) => m.company_id === state.company) || null;
export const can = (perm) => !!activeMembership()?.permissions?.includes(perm);
export const isContractor = () => ['contractor', 'both'].includes(activeMembership()?.company_mode);
export const isClient = () => ['client', 'both'].includes(activeMembership()?.company_mode);

// ── API ──
export class ApiError extends Error {
  constructor(code, status, params, body) { super(code); this.code = code; this.status = status; this.params = params || {}; this.body = body; }
  get text() { return TE(this.code, this.params); }
}
export async function api(method, path, body, { raw: wantRaw = false, headers = {} } = {}) {
  const h2 = { 'X-Requested-With': 'davylen', ...headers };
  if (state.csrf) h2['X-CSRF-Token'] = state.csrf;
  if (state.company) h2['X-Company-Id'] = state.company;
  const opts = { method, headers: h2, credentials: 'same-origin' };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); h2['Content-Type'] = 'application/json'; }
  let res;
  try { res = await fetch(`/api${path}`, opts); } catch { throw new ApiError('network', 0); }
  if (wantRaw && res.ok) return res;
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    const err = new ApiError(data?.error || `http_${res.status}`, res.status, data?.params, data);
    if (res.status === 401 && ['auth.required', 'auth.session_expired'].includes(err.code)) { state.user = null; emit('auth-lost'); }
    throw err;
  }
  return data;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);

export async function loadMe() {
  const me = await get('/auth/me');
  state.me = me; state.user = me.user; state.csrf = me.csrf; state.env = me.env;
  state.memberships = me.memberships || [];
  let saved; try { saved = localStorage.davylenCompany; } catch { /* ignore */ }
  state.company = state.memberships.find((m) => m.company_id === saved)?.company_id || state.memberships[0]?.company_id || null;
  return me;
}
export function setCompany(id) { state.company = id; try { localStorage.davylenCompany = id; } catch { /* ignore */ } }

// ── Images: compress before upload (photos from phones are often 5–12 MB) ──
export async function compressImage(file, { max = 2000, quality = 0.82 } = {}) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 400_000) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch { return file; }
}
export async function upload(path, file, fields = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') fd.append(k, v);
  const f = await compressImage(file);
  fd.append('file', f, f.name);
  return api('POST', path, fd);
}
export const docUrl = (id) => `/api/documents/${id}`;

// ── Formatting ──
export const money = (cents, { decimals = true } = {}) => cents == null ? '—' : new Intl.NumberFormat(LOC, { style: 'currency', currency: 'EUR', minimumFractionDigits: decimals ? 2 : 0, maximumFractionDigits: decimals ? 2 : 0 }).format(cents / 100);
export const fmtDate = (d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => d ? new Date(String(d).length === 10 ? `${d}T12:00:00` : d).toLocaleDateString(LOC, opts) : '—';
export const fmtDateTime = (d) => d ? new Date(d).toLocaleString(LOC, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
export const fmtRange = (a, b) => (a === b ? fmtDate(a) : `${fmtDate(a, { day: 'numeric', month: 'short' })} – ${fmtDate(b)}`);
export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const toCents = (v) => { const n = Number(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
export const fromCents = (c) => (c == null ? '' : (c / 100).toFixed(2));

// ── Events (tiny pub/sub) ──
const listeners = {};
export const on = (name, fn) => { (listeners[name] ||= []).push(fn); };
export const emit = (name, data) => (listeners[name] || []).forEach((fn) => fn(data));

// ── Delegated actions ──
const actions = {}, forms = {}, changes = {};
export const action = (name, fn) => { actions[name] = fn; };
export const form = (name, fn) => { forms[name] = fn; };
export const change = (name, fn) => { changes[name] = fn; };
export function formData(f) {
  const out = {};
  for (const el of f.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') {
      if (el.dataset.list != null) { (out[el.name] ||= []); if (el.checked) out[el.name].push(el.value); } else out[el.name] = el.checked;
    } else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; } else if (el.type === 'file') out[el.name] = el.files;
    else out[el.name] = el.value.trim();
  }
  return out;
}
export function busy(el, on = true) { if (!el) return; el.disabled = on; el.classList.toggle('busy', on); }
async function run(fn, el, ...args) {
  try { await fn(...args); } catch (e) { report(e); } finally { busy(el, false); }
}
export function report(e) {
  if (e instanceof ApiError) {
    if (e.code === 'validation' && e.body?.details) toast(`${TE('validation')} ${e.body.details.join('; ')}`, 'error');
    else toast(e.text, 'error');
  } else { console.error(e); toast(TE('unknown'), 'error'); }
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el || !actions[el.dataset.act]) return;
    ev.preventDefault();
    if (el.tagName === 'BUTTON') busy(el, true);
    run(actions[el.dataset.act], el, el, ev);
  });
  document.addEventListener('submit', (ev) => {
    const f = ev.target.closest('form[data-form]');
    if (!f || !forms[f.dataset.form]) return;
    ev.preventDefault();
    const btn = f.querySelector('[type=submit]');
    busy(btn, true);
    run(forms[f.dataset.form], btn, formData(f), f, ev);
  });
  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-change]');
    if (el && changes[el.dataset.change]) run(changes[el.dataset.change], null, el, ev);
  });
}

// ── Toast & modal (prototype look) ──
let toastTimer;
const toastQueue = [];
/** Shows a short message. With { queue: true } (live notifications) it waits until the message on screen has been read. */
export function toast(text, kind = 'ok', { queue = false } = {}) {
  const t = $('#toast');
  if (!t) return;
  if (queue && t.style.display === 'block') { if (toastQueue.length < 5) toastQueue.push([text, kind]); return; }
  t.textContent = text; t.className = kind === 'error' ? 'error' : ''; t.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.style.display = 'none'; const next = toastQueue.shift(); if (next) toast(...next); }, kind === 'error' ? 5000 : 2600);
}
export function modal(title, body, { wide = false } = {}) {
  const d = $('#modal');
  $('#sheet').innerHTML = String(h`<div class="sheethead"><h2>${title}</h2><button class="close" data-act="close-modal" aria-label="${T('Закрыть')}">${icon('x')}</button></div>${body}`);
  d.classList.toggle('wide', wide);
  if (!d.open) d.showModal();
  d.scrollTop = 0;
  const first = $('#sheet input:not([type=hidden]),#sheet select,#sheet textarea');
  if (first && matchMedia('(pointer:fine)').matches) first.focus();
}
export const closeModal = () => { const d = $('#modal'); if (d?.open) d.close(); };
action('close-modal', closeModal);
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
}
/** Asks for confirmation in the modal; resolves true/false. */
export function confirmBox(title, text, { ok = T('Подтвердить'), danger = false } = {}) {
  return new Promise((resolve) => {
    modal(title, h`<p>${text}</p><div class="actions"><button class="btn" data-act="confirm-no">${T('Отмена')}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-act="confirm-yes">${ok}</button></div>`);
    const d = $('#modal');
    const done = (v) => { d.removeEventListener('close', onClose); actions['confirm-yes'] = null; actions['confirm-no'] = null; closeModal(); resolve(v); };
    const onClose = () => done(false);
    d.addEventListener('close', onClose);
    actions['confirm-yes'] = () => done(true);
    actions['confirm-no'] = () => done(false);
  });
}

// ── Router ──
const routes = {};
export const route = (name, fn) => { routes[name] = fn; };
export function parseHash(hash = location.hash) {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  return { name: parts[0] || 'map', args: parts.slice(1) };
}
export const go = (path) => { if (location.hash === `#/${path}`) render(); else location.hash = `#/${path}`; };
let renderSeq = 0;
export async function render() {
  const r = parseHash();
  state.route = r;
  const fn = routes[r.name] || routes.notfound;
  const seq = ++renderSeq;
  emit('route', r);
  try {
    const out = await fn(...r.args);
    if (seq !== renderSeq) return;
    if (out !== undefined) { $('#app').innerHTML = String(out); }
    emit('rendered', r);
    $('#app').focus?.({ preventScroll: true });
  } catch (e) {
    if (seq !== renderSeq) return;
    if (e instanceof ApiError && e.status === 404) $('#app').innerHTML = String(h`<div class="box empty"><h2>${T('Не найдено')}</h2><p class="muted">${e.text}</p><a class="btn" href="#/map">${T('К карте')}</a></div>`);
    else if (e instanceof ApiError && e.status === 401) location.hash = '#/login';
    else { report(e); $('#app').innerHTML = String(h`<div class="box empty"><p>${e instanceof ApiError ? e.text : TE('unknown')}</p><button class="btn" data-act="reload">${T('Повторить')}</button></div>`); }
  }
}
action('reload', () => render());

// ── Small UI pieces ──
export const field = (label, input, hint) => h`<label>${label}${input}${hint ? h`<small class="formhint">${hint}</small>` : ''}</label>`;
export const keyrow = (a, b) => h`<div class="keyrow"><span>${a}</span><strong>${b}</strong></div>`;
export const opt = (value, label, sel) => h`<option value="${value}" ${String(sel) === String(value) ? raw('selected') : ''}>${label}</option>`;
export const checked = (v) => (v ? raw('checked') : '');
export const empty = (text, extra = '') => h`<div class="box empty"><p class="muted">${text}</p>${extra}</div>`;
