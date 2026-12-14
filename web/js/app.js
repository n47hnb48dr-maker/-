// Davylen web client: shell (header, navigation, language, notifications), boot, realtime, PWA.
import { T, LANG, LANGS, setLang } from './i18n.js';
import { h, raw, icon, $, state, loadMe, render, route, action, modal, toast, go, on, emit, get, post, patch, setCompany, activeMembership, esc } from './core.js';
import './views/auth.js';
import './views/map.js';
import './views/jobs.js';
import './views/deal.js';
import './views/orders.js';
import './views/calendar.js';
import './views/chat.js';
import './views/company.js';
import './views/account.js';
import './views/misc.js';

const NAV = [['map', 'map', 'Карта'], ['orders', 'bag', 'Мои заказы'], ['calendar', 'cal', 'Календарь'], ['chat', 'chat', 'Сообщения']];
const PUBLIC = new Set(['map', 'login', 'register', 'verify', 'reset', 'forgot', 'legal', 'company-public', 'job', 'invite', 'notfound', 'contact']);

function header() {
  const r = state.route?.name || 'map';
  const m = activeMembership();
  const account = state.user
    ? h`<button class="account" data-act="account-menu" aria-haspopup="dialog"><span class="avatar initials">${initials(m?.trade_name || state.user.name)}</span><span class="accttext"><strong>${m?.trade_name || state.user.name}</strong><small>${state.user.name}</small></span>${icon('chev')}</button>`
    : h`<a class="btn" href="#/login">${T('Войти')}</a><a class="btn primary join" href="#/register">${T('Зарегистрироваться')}</a>`;
  $('#head').innerHTML = String(h`
    <a class="brand" href="#/map" aria-label="Davylen"><span class="logo">${icon('roller')}</span>Davylen</a>
    <nav aria-label="${T('Основная навигация')}">${state.user ? NAV.map(([p, i, t]) => h`<a href="#/${p}" class="${p === r ? 'on' : ''}" ${p === r ? raw('aria-current="page"') : ''}>${icon(i)}${T(t)}</a>`) : ''}</nav>
    <div class="row end">
      <button class="langbtn" data-act="lang-menu" aria-label="${T('Язык')}" title="${T('Язык')}">${icon('globe')}<span>${LANG.toUpperCase()}</span></button>
      ${state.user ? h`<a class="bell" href="#/notifications" aria-label="${T('Уведомления')}">${icon('bell')}${state.unread ? h`<i aria-hidden="true"></i><span class="sr-only">${state.unread}</span>` : ''}</a>` : ''}
      ${account}
    </div>`);
  const tabbar = $('#tabbar');
  if (tabbar) {
    tabbar.hidden = !state.user;
    tabbar.innerHTML = String(h`${NAV.map(([p, i, t]) => h`<a href="#/${p}" class="${p === r ? 'on' : ''}">${icon(i)}<span>${T(t)}</span></a>`)}<a href="#/company" class="${['company', 'account'].includes(r) ? 'on' : ''}">${icon('building')}<span>${T('Компания')}</span></a>`);
  }
}
const initials = (s) => String(s || '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

action('lang-menu', () => modal(T('Язык'), h`<div class="stack langlist">${LANGS.map(([c, n]) => h`<button class="btn ${c === LANG ? 'primary' : ''}" lang="${c}" data-act="set-lang" data-lang="${c}"><span class="langcode">${c.toUpperCase()}</span>${n}</button>`)}</div>`));
action('set-lang', async (el) => {
  if (state.user) await patch('/account', { locale: el.dataset.lang }).catch(() => {});
  setLang(el.dataset.lang);
});
action('account-menu', () => {
  const ms = state.memberships;
  modal(T('Аккаунт'), h`
    <p class="muted">${T('Вы вошли как')} <strong>${state.user.email}</strong></p>
    ${ms.length > 1 ? h`<h3>${T('Активная компания')}</h3><div class="stack">${ms.map((m) => h`<button class="btn ${m.company_id === state.company ? 'primary' : ''}" data-act="switch-company" data-id="${m.company_id}">${icon('building')}${m.trade_name}</button>`)}</div>` : ''}
    <div class="stack">
      <a class="btn" href="#/company">${icon('building')}${T('Моя компания')}</a>
      <a class="btn" href="#/account">${icon('user')}${T('Аккаунт и безопасность')}</a>
      <a class="btn" href="#/disputes">${icon('alert')}${T('Споры и гарантия')}</a>
      <a class="btn" href="#/finance">${icon('euro')}${T('Платежи и счета')}</a>
      ${state.me?.staff?.length ? h`<a class="btn" href="/admin/">${icon('shield')}${T('Панель администратора')}</a>` : ''}
      <a class="btn" href="#/legal">${icon('doc')}${T('Правовая информация')}</a>
      <button class="btn" data-act="logout">${icon('logout')}${T('Выйти')}</button>
    </div>`);
});
action('switch-company', async (el) => { setCompany(el.dataset.id); $('#modal').close(); await loadMe(); setCompany(el.dataset.id); header(); render(); });
action('logout', async () => { await post('/auth/logout').catch(() => {}); try { localStorage.removeItem('davylenCompany'); } catch { /* ignore */ } location.hash = '#/login'; location.reload(); });

// ── Guards: logged-in pages need an account and (mostly) a company ──
on('route', (r) => {
  header();
  if (!PUBLIC.has(r.name) && !state.user) { location.hash = '#/login'; }
});
on('auth-lost', () => { header(); });
on('rendered', () => { document.title = `Davylen — ${T($('#app h1')?.textContent || 'Карта работ')}`; });

// ── Realtime (server-sent events) ──
let es;
function connectEvents() {
  if (!state.user || es || typeof EventSource === 'undefined') return;
  es = new EventSource('/api/events');
  const onEvent = (e) => {
    let ev; try { ev = JSON.parse(e.data); } catch { return; }
    if (ev.t === 'notification') liveNotification(ev.id);
    emit('live', ev);
  };
  // The server names each event after its type (`event: notification`, `event: read`); only the
  // `message` type reaches onmessage, so the others need their own listeners.
  es.onmessage = onEvent;
  for (const t of ['notification', 'read']) es.addEventListener(t, onEvent);
  es.onerror = () => { /* the browser reconnects automatically */ };
}

// A notification arrived: show its text, and refresh the open job page when it concerns that job
// (unless the user is typing in a form or has a dialog open).
async function liveNotification(id) {
  state.unread += 1; header();
  let n; try { n = (await get('/notifications')).find((x) => x.id === id); } catch { return; }
  if (!n) return;
  if (window.DAVYLEN_TEXTS) toast(window.DAVYLEN_TEXTS.notification(n.type, LANG, n.data || {}), 'ok', { queue: true });
  const r = state.route || {};
  const busyTyping = document.activeElement?.closest('form') || $('#modal')?.open;
  if (r.name === 'job' && n.data?.jobId === r.args[0] && !busyTyping) render();
  emit('notification', n);
}

async function refreshUnread() {
  if (!state.user) return;
  try { const n = await get('/notifications'); state.unread = n.filter((x) => !x.read_at).length; header(); } catch { /* offline */ }
}
on('notifications-read', () => { state.unread = 0; header(); });

// ── Banners: demo/test environment, cookie notice ──
function banners() {
  const env = state.meta?.env;
  const b = $('#envbanner');
  if (b && env && env !== 'production') {
    b.hidden = false;
    b.textContent = env === 'demo' ? T('Демо-среда: данные тестовые, платежи только в тестовом режиме платёжного провайдера.') : T('Тестовая среда.');
  }
  let seen; try { seen = localStorage.davylenCookieNotice; } catch { /* ignore */ }
  if (!seen) {
    const c = $('#cookies');
    c.hidden = false;
    c.innerHTML = String(h`<p>${T('Davylen использует только необходимые cookie (вход и защита от CSRF). Аналитические и маркетинговые cookie не используются; если они появятся, мы сначала спросим ваше согласие.')} <a href="#/legal/cookiebeleid">${T('Политика cookie')}</a></p><button class="btn primary" data-act="cookie-ok">${T('Понятно')}</button>`);
  }
}
action('cookie-ok', async () => {
  try { localStorage.davylenCookieNotice = new Date().toISOString(); } catch { /* ignore */ }
  $('#cookies').hidden = true;
  post('/consent', { categories: ['necessary'], policyVersion: 'cookie-2026-12' }).catch(() => {});
});

// ── PWA ──
function pwa() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('/sw.js').catch(() => {});
  let deferred;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; const b = $('#install'); if (b) b.hidden = false; });
  action('install', async () => { if (deferred) { deferred.prompt(); deferred = null; $('#install').hidden = true; } });
}

route('notfound', () => h`<div class="box empty"><h1>${T('Страница не найдена')}</h1><a class="btn" href="#/map">${T('К карте')}</a></div>`);

async function boot() {
  try {
    [state.meta] = await Promise.all([get('/meta'), loadMe()]);
  } catch {
    $('#app').innerHTML = String(h`<div class="box empty"><h1>${T('Нет соединения')}</h1><p class="muted">${T('Проверьте интернет-соединение и попробуйте ещё раз.')}</p><button class="btn" data-act="reload-page">${T('Повторить')}</button></div>`);
    return;
  }
  action('reload-page', () => location.reload());
  if (state.user && state.user.locale && state.user.locale !== LANG) {
    let saved; try { saved = localStorage.davylenLang; } catch { /* ignore */ }
    if (!saved) { setLang(state.user.locale); return; }
  }
  banners(); pwa();
  addEventListener('hashchange', render);
  await render();
  connectEvents(); refreshUnread();
  if (state.user && !state.memberships.length && !['company-new', 'invite', 'legal', 'account'].includes(state.route.name)) go('company-new');
}
boot();
export { header, esc };
