// Davylen owner/admin panel (/admin/). A separate page from the app, for platform staff only.
// The browser only shows what /api/admin/* returns: every permission is checked on the server,
// staff must use 2FA, and every change is written to the audit log there.
// Money cannot be moved from here: payments and refunds are read-only; refunds only happen
// through a dispute agreement or contract basis and are confirmed by the payment provider.
import { T, LANG, LANGS, setLang } from './i18n.js';
import { h, raw, icon, $, state, get, post, put, patch, action, form, modal, closeModal, toast, report, field, opt, checked,
  fmtDate, fmtDateTime, money, toCents, fromCents, ApiError } from './core.js';

const TABS = [
  // [id, icon, label, permission(s) any-of; null = every staff member]
  ['overview', 'target', 'Обзор', null],
  ['stats', 'euro', 'Финансы', ['finance']],
  ['verify', 'shield', 'Проверка компаний', ['verify']],
  ['companies', 'building', 'Компании', ['users']],
  ['users', 'users', 'Пользователи', ['users']],
  ['payments', 'euro', 'Платежи', ['finance']],
  ['tariffs', 'star', 'Тарифы и промокоды', ['finance']],
  ['settings', 'filter', 'Настройки', ['settings']],
  ['disputes', 'alert', 'Споры', ['disputes']],
  ['moderation', 'flag', 'Модерация', ['reports', 'reviews']],
  ['gdpr', 'lock', 'GDPR', ['breaches', 'users']],
  ['audit', 'doc', 'Журнал действий', ['audit']],
  ['staff', 'user', 'Сотрудники', ['staff']],
  ['exports', 'download', 'Отчёты', ['reports', 'finance']],
];
const admin = { perms: [], all: [], filters: {} };
const has = (p) => admin.perms.includes(p);
const allowed = (perms) => !perms || perms.some(has);
const mono = (s) => h`<span class="mono">${s ?? '—'}</span>`;
const badge = (s) => h`<span class="vbadge v-${s}">${s}</span>`;
const table = (head, rows, empty = T('Нет данных.')) => rows.length
  ? h`<div class="tablewrap"><table><thead><tr>${head.map((x) => h`<th>${x}</th>`)}</tr></thead><tbody>${rows.map((r) => h`<tr>${r.map((c) => h`<td>${c}</td>`)}</tr>`)}</tbody></table></div>`
  : h`<p class="muted">${empty}</p>`;
const btn = (act, label, data = {}, cls = '') => h`<button class="btn small ${cls}" data-act="${act}" ${raw(Object.entries(data).map(([k, v]) => `data-${k}="${String(v).replace(/"/g, '&quot;')}"`).join(' '))}>${label}</button>`;
const qs = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) p.set(k, v); const s = p.toString(); return s ? `?${s}` : ''; };
const dateRange = (name) => {
  const f = admin.filters[name] || {};
  return h`<form class="row adminfilter" data-form="filter" data-name="${name}">
    ${field(T('С'), raw(`<input type="date" name="from" value="${f.from || ''}">`))}${field(T('По'), raw(`<input type="date" name="to" value="${f.to || ''}">`))}
    ${f.extra || ''}<button class="btn" type="submit">${T('Показать')}</button></form>`;
};
form('filter', (d, f) => { admin.filters[f.dataset.name] = { ...admin.filters[f.dataset.name], ...d }; render(); });
const flt = (name) => { const { extra, ...rest } = admin.filters[name] || {}; return rest; };

// ── Shell ──
function header() {
  $('#head').innerHTML = String(h`
    <a class="brand" href="/admin/#/overview" aria-label="Davylen"><span class="logo">${icon('roller')}</span>Davylen <small class="adminmark">${T('Управление')}</small></a>
    <nav aria-label="${T('Основная навигация')}"></nav>
    <div class="row end">
      <button class="langbtn" data-act="lang-menu" aria-label="${T('Язык')}">${icon('globe')}<span>${LANG.toUpperCase()}</span></button>
      ${state.user ? h`<a class="btn" href="/#/map">${T('В приложение')}</a><button class="btn" data-act="logout">${icon('logout')}${T('Выйти')}</button>` : ''}
    </div>`);
}
action('lang-menu', () => modal(T('Язык'), h`<div class="stack langlist">${LANGS.map(([c, n]) => h`<button class="btn ${c === LANG ? 'primary' : ''}" lang="${c}" data-act="set-lang" data-lang="${c}"><span class="langcode">${c.toUpperCase()}</span>${n}</button>`)}</div>`));
action('set-lang', async (el) => { if (state.user) await patch('/account', { locale: el.dataset.lang }).catch(() => {}); setLang(el.dataset.lang); });
action('logout', async () => { await post('/auth/logout'); location.replace('/admin/'); });

function shell(tab, body) {
  const tabs = TABS.filter(([, , , p]) => allowed(p));
  return h`<div class="adminlayout">
    <nav class="adminnav" aria-label="${T('Разделы')}">${tabs.map(([id, ic, label]) => h`<a href="#/${id}" class="${id === tab ? 'on' : ''}" ${id === tab ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${T(label)}</span></a>`)}</nav>
    <section class="admincontent">${body}</section></div>`;
}

async function render() {
  const app = $('#app');
  header();
  if (!state.user) { app.innerHTML = String(state.mfaPending ? mfaForm() : loginForm()); return; }
  const tab = (location.hash.replace(/^#\/?/, '').split('/')[0]) || 'overview';
  const def = TABS.find(([id]) => id === tab);
  if (!def || !allowed(def[3])) { location.hash = '#/overview'; return; }
  let body;
  try { body = await VIEWS[tab](); } catch (e) {
    if (e instanceof ApiError && e.code === 'auth.staff_2fa_required') return boot();
    report(e);
    body = h`<div class="box"><p class="warn">${e instanceof ApiError ? e.text : T('Что-то пошло не так. Попробуйте ещё раз.')}</p></div>`;
  }
  app.innerHTML = String(shell(tab, body));
  document.title = `${T(def[2])} — Davylen`;
}
addEventListener('hashchange', () => { closeModal(); render(); });

// ── Sign-in (password + mandatory 2FA for staff) ──
const authPage = (title, text, body) => h`<div class="authpage"><div class="box authcard"><h1>${icon('lock')} ${title}</h1><p class="muted">${text}</p>${body}</div></div>`;
const loginForm = () => authPage(T('Вход для сотрудников Davylen'), T('Только для администраторов и модераторов платформы. Все действия записываются в журнал.'), h`
  <form data-form="admin-login" class="stack">
    ${field(T('Эл. почта'), raw('<input type="email" name="email" autocomplete="username" required>'))}
    ${field(T('Пароль'), raw('<input type="password" name="password" autocomplete="current-password" required>'))}
    <button class="btn primary" type="submit">${T('Войти')}</button></form>`);
const mfaForm = () => authPage(T('Двухфакторная проверка'), T('Введите 6-значный код из приложения-аутентификатора.'), h`
  <form data-form="admin-mfa" class="stack">
    ${field(T('Код из приложения'), raw('<input name="code" inputmode="numeric" autocomplete="one-time-code" required>'))}
    <button class="btn primary" type="submit">${T('Подтвердить')}</button></form>`);
form('admin-login', async (d) => {
  const r = await post('/auth/login', d);
  state.csrf = r.csrf;
  await boot();
});
form('admin-mfa', async (d) => { await post('/auth/2fa/login', { code: d.code.replace(/\s/g, '') }); await boot(); });

async function boot() {
  const me = await get('/auth/me');
  state.me = me; state.user = me.user; state.csrf = me.csrf; state.env = me.env; state.mfaPending = me.mfaPending;
  state.company = null; // staff actions never run in the name of a company
  const b = $('#envbanner');
  if (b && me.env && me.env !== 'production') { b.hidden = false; b.textContent = me.env === 'demo' ? T('Демо-среда: данные тестовые, платежи только в тестовом режиме платёжного провайдера.') : T('Тестовая среда.'); }
  if (!state.user) return render();
  if (!me.staff?.length) {
    header();
    $('#app').innerHTML = String(authPage(T('Нет доступа'), T('У этой учётной записи нет прав сотрудника платформы.'), h`<a class="btn primary" href="/#/map">${T('В приложение')}</a>`));
    return;
  }
  try {
    const r = await get('/admin/me');
    admin.perms = r.permissions; admin.all = r.all;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'auth.staff_2fa_required') {
      header();
      $('#app').innerHTML = String(authPage(T('Нужна двухфакторная аутентификация'), T('Сотрудники платформы обязаны использовать 2FA. Включите её в настройках аккаунта, затем войдите снова.'),
        h`<div class="actions"><a class="btn primary" href="/#/account">${T('Настройки аккаунта')}</a><button class="btn" data-act="logout">${T('Выйти')}</button></div>`));
      return;
    }
    throw e;
  }
  return render();
}

// ── Views ──
const kpi = (label, value, sub) => h`<div class="kpi"><small>${label}</small><strong>${value}</strong>${sub ? h`<small>${sub}</small>` : ''}</div>`;
const VIEWS = {
  async overview() {
    const o = await get(`/admin/overview${qs(flt('overview'))}`);
    const q = o.queues;
    const link = (tab, n, label) => h`<a class="kpi kpilink" href="#/${tab}"><small>${label}</small><strong>${n}</strong></a>`;
    return h`<h1>${T('Обзор')}</h1>${dateRange('overview')}
      <h2>${T('Очереди')}</h2>
      <div class="kpis">${link('verify', q.verifications, T('Проверки компаний'))}${link('verify', q.experience, T('Подтверждение опыта'))}${link('disputes', q.disputes, T('Открытые споры'))}
        ${link('moderation', q.reports, T('Жалобы'))}${link('moderation', q.appeals, T('Обжалования отзывов'))}${link('payments', q.refunds_open, T('Возвраты в обработке'))}</div>
      <h2>${T('Платформа')}</h2>
      <div class="kpis">${kpi(T('Компании'), o.companies.total, `${T('проверено')}: ${o.companies.verified} · ${T('на проверке')}: ${o.companies.pending} · ${T('новые за 30 дней')}: ${o.companies.new_30d}`)}
        ${kpi(T('Пользователи'), o.users.total, `${T('активны за 30 дней')}: ${o.users.active_30d} · ${T('новые за 7 дней')}: ${o.users.new_7d}`)}
        ${kpi(T('Заказы'), Number(o.jobs.open) + Number(o.jobs.active) + Number(o.jobs.completed), `${T('открыто')}: ${o.jobs.open} · ${T('в работе')}: ${o.jobs.active} · ${T('завершено')}: ${o.jobs.completed}`)}
        ${kpi(T('Оборот'), money(Number(o.money.turnover)), `${T('возвращено')}: ${money(Number(o.money.refunded))}`)}
        ${kpi(T('Доход платформы'), money(Number(o.revenue.fees) + Number(o.revenue.subscriptions)), `${T('комиссии')}: ${money(Number(o.revenue.fees))} · ${T('подписки')}: ${money(Number(o.revenue.subscriptions))}`)}</div>
      <p class="formhint">${T('Доход — по выставленным счетам платформы, без НДС. Оборот — платежи, подтверждённые платёжным провайдером.')} ${T('Среда')}: ${mono(o.env)}</p>`;
  },

  async stats() {
    const s = await get(`/admin/stats${qs(flt('stats'))}`);
    return h`<h1>${T('Финансы')}</h1>${dateRange('stats')}
      <div class="kpis">${kpi(T('Возвраты'), money(Number(s.refunds.amount)), `${s.refunds.n}`)}${kpi(T('Расходы на платёжного провайдера (оценка)'), money(s.providerCostsEstimate), T('По настройке provider_fee_estimates, не по счёту провайдера.'))}</div>
      <section class="box"><h2>${T('По месяцам')}</h2>${table([T('Месяц'), T('Платежи'), T('Оборот'), T('Комиссия'), T('Возвращено')],
        s.monthly.map((m) => [m.month, m.payments, money(Number(m.turnover)), money(Number(m.fees_gross)), money(Number(m.refunded))]))}</section>
      <section class="box"><h2>${T('Способы оплаты')}</h2>${table([T('Способ'), T('Количество'), T('Сумма')], s.methods.map((m) => [mono(m.method), m.n, money(Number(m.amount))]))}</section>
      <section class="box"><h2>${T('Регионы')}</h2>${table([T('Город'), T('Заказы'), T('Завершено'), T('Оборот')], s.regions.map((r) => [r.city || '—', r.jobs, r.completed, money(Number(r.turnover))]))}</section>`;
  },

  async verify() {
    const status = admin.filters.verify?.status || 'pending';
    const [list, exp] = await Promise.all([get(`/admin/verifications${qs({ status })}`), get('/admin/experience')]);
    return h`<h1>${T('Проверка компаний')}</h1>
      <p class="formhint">${T('Документы для проверки видят только сотрудники с правом проверки; каждый просмотр записывается в журнал. Копии удостоверений личности и BSN не запрашиваются.')}</p>
      <form class="row adminfilter" data-form="filter" data-name="verify">${field(T('Статус'), h`<select name="status">${['pending', 'update_required', 'verified', 'rejected', 'blocked'].map((s) => opt(s, s, status))}</select>`)}<button class="btn" type="submit">${T('Показать')}</button></form>
      <section class="box">${table([T('Компания'), T('Проверка'), T('Данные'), T('Документ'), T('Статус'), ''], list.map((v) => [
        h`<strong>${v.trade_name}</strong><br><small>${v.legal_name || ''} ${v.legal_form || ''}</small>`,
        h`${mono(v.kind)}${v.label ? h`<br><small>${v.label}</small>` : ''}`,
        h`<small>KVK ${v.kvk || '—'} · BTW ${v.btw_id || '—'}<br>${v.street || ''} ${v.postcode || ''} ${v.city || ''}${v.valid_until ? h`<br>${T('Действует до')} ${fmtDate(v.valid_until)}` : ''}${v.note ? h`<br>${v.note}` : ''}</small>`,
        v.document_id ? h`<a href="/api/documents/${v.document_id}" target="_blank" rel="noopener">${icon('doc')}${v.filename || T('Открыть')}</a>` : '—',
        badge(v.status),
        btn('verify-decide', T('Решение'), { id: v.id, kind: v.kind, company: v.trade_name }, 'primary')]), T('Очередь пуста.'))}</section>
      <section class="box"><h2>${T('Подтверждение опыта')}</h2>${table([T('Компания'), T('Проект'), T('Документ'), ''], exp.map((e) => [
        e.trade_name, h`${e.work || ''}<br><small>${e.partner || ''} ${e.start_month || ''}–${e.end_month || ''}</small>`,
        e.document_id ? h`<a href="/api/documents/${e.document_id}" target="_blank" rel="noopener">${e.filename || T('Открыть')}</a>` : '—',
        h`${btn('exp-decide', T('Подтвердить'), { id: e.id, status: 'verified' }, 'primary')} ${btn('exp-decide', T('Отклонить'), { id: e.id, status: 'rejected' })}`]), T('Очередь пуста.'))}</section>`;
  },

  async companies() {
    const f = admin.filters.companies || {};
    const list = await get(`/admin/companies${qs({ q: f.q, status: f.status })}`);
    return h`<h1>${T('Компании')}</h1>
      <form class="row adminfilter" data-form="filter" data-name="companies">${field(T('Поиск'), raw(`<input name="q" value="${(f.q || '').replace(/"/g, '&quot;')}" placeholder="KVK / ${T('название')}">`))}
        ${field(T('Статус'), h`<select name="status">${opt('', T('Все'), f.status || '')}${['unverified', 'pending', 'verified', 'update_required', 'rejected', 'blocked'].map((s) => opt(s, s, f.status))}</select>`)}<button class="btn" type="submit">${T('Показать')}</button></form>
      <section class="box">${table([T('Компания'), 'KVK', T('Роль'), T('Статус'), T('Тариф'), T('Выплаты'), ''], list.map((c) => [
        h`<strong>${c.trade_name}</strong><br><small>${c.legal_name || ''} · ${c.city || ''} · ${fmtDate(c.created_at)}</small>`, mono(c.kvk), mono(c.mode), badge(c.verification_status),
        h`${mono(c.plan || 'free')}${c.custom_fee_pct != null ? h`<br><small>${T('Индивидуальная комиссия')}: ${c.custom_fee_pct}%</small>` : ''}`,
        c.payouts_enabled ? icon('check') : '—',
        h`<a class="btn small" href="/#/company-public/${c.id}" target="_blank" rel="noopener">${T('Профиль')}</a>
          ${has('finance') ? btn('company-tariff', T('Тариф'), { id: c.id, name: c.trade_name, fee: c.custom_fee_pct ?? '', plan: c.plan || '' }) : ''}
          ${c.verification_status === 'blocked' ? btn('company-block', T('Разблокировать'), { id: c.id, blocked: 0 }) : btn('company-block', T('Заблокировать'), { id: c.id, blocked: 1 }, 'danger')}`]))}</section>`;
  },

  async users() {
    const f = admin.filters.users || {};
    const list = await get(`/admin/users${qs({ q: f.q })}`);
    return h`<h1>${T('Пользователи')}</h1>
      <form class="row adminfilter" data-form="filter" data-name="users">${field(T('Поиск'), raw(`<input name="q" value="${(f.q || '').replace(/"/g, '&quot;')}">`))}<button class="btn" type="submit">${T('Показать')}</button></form>
      <section class="box">${table([T('Имя'), T('Эл. почта'), T('Компании'), '2FA', T('Последняя активность'), T('Статус'), ''], list.map((u) => [
        h`<strong>${u.name}</strong>${u.platform_role ? h`<br>${mono(u.platform_role)}` : ''}`, h`${u.email}${u.email_verified_at ? '' : h`<br><small class="warn">${T('почта не подтверждена')}</small>`}`,
        h`<small>${(u.companies || []).map((c) => h`${c.company} (${c.role})<br>`)}</small>`, u.totp_enabled ? icon('check') : '—', fmtDateTime(u.last_seen), badge(u.status),
        u.status === 'blocked' ? btn('user-status', T('Разблокировать'), { id: u.id, status: 'active' }) : btn('user-status', T('Заблокировать'), { id: u.id, status: 'blocked' }, 'danger')]))}</section>`;
  },

  async payments() {
    const f = admin.filters.payments || {};
    admin.filters.payments = { ...f, extra: field(T('Статус'), h`<select name="status">${opt('', T('Все'), f.status || '')}${['open', 'pending', 'paid', 'failed', 'expired', 'canceled', 'partially_refunded', 'refunded'].map((s) => opt(s, s, f.status))}</select>`) };
    const [pays, refunds] = await Promise.all([get(`/admin/payments${qs(flt('payments'))}`), get('/admin/refunds')]);
    return h`<h1>${T('Платежи')}</h1>
      <div class="warnbox">${T('Только просмотр. Деньги проходят через лицензированного платёжного провайдера; администратор не может списывать или перечислять средства. Статус «оплачено» ставится только по подтверждению провайдера.')}</div>
      ${dateRange('payments')}
      <section class="box">${table([T('Заказ'), T('Стороны'), T('Вид'), T('Сумма'), T('Комиссия'), T('Статус'), T('Провайдер')], pays.map((p) => [
        h`${mono(p.number)}<br><small>${p.title}</small>`, h`<small>${p.client} → ${p.contractor}</small>`, mono(p.kind), money(p.amount_cents), money(p.fee_cents),
        h`${badge(p.status)}${p.refunded_cents ? h`<br><small>${T('возвращено')} ${money(p.refunded_cents)}</small>` : ''}<br><small>${fmtDateTime(p.paid_at || p.created_at)}</small>`,
        h`${mono(p.method)}<br><small class="mono">${p.provider_ref || ''} ${p.provider_mode || ''}</small>`]))}</section>
      <section class="box"><h2>${T('Возвраты')}</h2>${table([T('Заказ'), T('Сумма'), T('Основание'), T('Статус'), T('Дата')], refunds.map((r) => [
        mono(r.number), money(r.amount_cents), h`<small>${r.basis || r.reason || ''}</small>`, badge(r.status), fmtDateTime(r.created_at)]))}</section>`;
  },

  async tariffs() {
    const [plans, promos, settings] = await Promise.all([get('/admin/plans'), get('/admin/promo-codes'), has('settings') ? get('/admin/settings') : []]);
    const fee = settings.find((s) => s.key === 'default_fee_pct');
    return h`<h1>${T('Тарифы и промокоды')}</h1>
      <div class="note">${T('Изменения комиссии действуют только для новых сделок. В уже отправленных предложениях и подписанных договорах комиссия зафиксирована.')}
        ${fee ? h`<br><strong>${T('Базовая комиссия')}: ${fee.value}%</strong> ${btn('setting-edit', T('Изменить'), { key: fee.key, value: JSON.stringify(fee.value) })}` : ''}</div>
      <section class="box"><div class="row between"><h2>${T('Тарифы')}</h2>${btn('plan-edit', T('Новый тариф'), {}, 'primary')}</div>
        ${table([T('Код'), T('Название'), T('Цена в месяц'), T('Комиссия'), T('Бригады'), T('Сотрудники'), T('Активен'), ''], plans.map((p) => [
          mono(p.code), p.name, money(p.price_month_cents), p.fee_pct != null ? `${p.fee_pct}%` : T('базовая'), p.max_crews ?? '∞', p.max_members ?? '∞', p.active ? icon('check') : '—',
          btn('plan-edit', T('Изменить'), { plan: JSON.stringify(p) })]))}</section>
      <section class="box"><h2>${T('Промокоды')}</h2>
        ${table([T('Код'), T('Вид'), T('Значение'), T('Срок'), T('Использовано'), T('Активен')], promos.map((p) => [
          mono(p.code), mono(p.kind), `${p.value}%`, `${p.valid_from ? fmtDate(p.valid_from) : '…'} – ${p.valid_until ? fmtDate(p.valid_until) : '…'}`, `${p.used ?? 0}${p.max_uses ? ` / ${p.max_uses}` : ''}`, p.active ? icon('check') : '—']))}
        <h3>${T('Добавить или изменить промокод')}</h3>
        <form data-form="promo-save" class="grid">
          ${field(T('Код'), raw('<input name="code" required pattern="[A-Za-z0-9_-]{3,40}">'))}
          ${field(T('Вид'), h`<select name="kind">${opt('fee_discount_pct', T('Скидка на комиссию, %'))}${opt('subscription_discount_pct', T('Скидка на подписку, %'))}</select>`)}
          ${field(T('Значение, %'), raw('<input name="value" type="number" min="0.01" max="100" step="0.01" required>'))}
          ${field(T('Действует с'), raw('<input name="validFrom" type="date">'))}${field(T('Действует до'), raw('<input name="validUntil" type="date">'))}
          ${field(T('Макс. использований'), raw('<input name="maxUses" type="number" min="1">'))}
          <label class="chip checkchip"><input type="checkbox" name="active" checked>${T('Активен')}</label>
          <button class="btn primary" type="submit">${T('Сохранить')}</button></form></section>`;
  },

  async settings() {
    const [settings, taxes, cats] = await Promise.all([get('/admin/settings'), get('/admin/tax-rules'), get('/admin/categories')]);
    return h`<h1>${T('Настройки')}</h1>
      <section class="box"><h2>${T('Параметры платформы')}</h2>${table([T('Ключ'), T('Значение'), T('Изменено'), ''], settings.map((s) => [
        mono(s.key), h`<code class="pre">${JSON.stringify(s.value)}</code>`, fmtDateTime(s.updated_at), btn('setting-edit', T('Изменить'), { key: s.key, value: JSON.stringify(s.value) })]))}</section>
      <section class="box"><h2>${T('Налоговые правила')}</h2>
        <div class="warnbox">${T('Ставки НДС и схема btw verlegd не применяются автоматически. Каждое правило должен проверить бухгалтер или налоговый консультант.')}</div>
        ${table([T('Код'), T('Ставка'), 'btw verlegd', T('Текст в счёте'), T('Активно'), ''], taxes.map((r) => [
          mono(r.code), `${r.rate_pct}%`, r.reverse_charge ? icon('check') : '—', h`<small>${r.invoice_note || ''}</small>`, r.active ? icon('check') : '—', btn('tax-edit', T('Изменить'), { rule: JSON.stringify(r) })]))}
        ${btn('tax-edit', T('Новое правило'), {}, 'primary')}</section>
      <section class="box"><h2>${T('Категории работ')}</h2>${table([T('Код'), T('Название'), T('Порядок'), T('Активна'), ''], cats.map((c) => [
        mono(c.code), c.names?.[LANG] || c.names?.nl || c.code, c.sort, c.active ? icon('check') : '—', btn('cat-edit', T('Изменить'), { cat: JSON.stringify(c) })]))}
        ${btn('cat-edit', T('Новая категория'), {}, 'primary')}</section>`;
  },

  async disputes() {
    const f = admin.filters.disputes || {};
    const list = await get(`/admin/disputes${qs({ status: f.status })}`);
    return h`<h1>${T('Споры')}</h1>
      <p class="formhint">${T('Администратор может предложить решение, но возврат происходит только по согласию сторон или по основанию из договора и подтверждается платёжным провайдером.')}</p>
      <form class="row adminfilter" data-form="filter" data-name="disputes">${field(T('Статус'), h`<select name="status">${opt('', T('Все'), f.status || '')}${['open', 'in_review', 'escalated', 'resolved', 'closed'].map((s) => opt(s, s, f.status))}</select>`)}<button class="btn" type="submit">${T('Показать')}</button></form>
      <section class="box">${table([T('Заказ'), T('Стороны'), T('Вид'), T('Статус'), T('Обновлено'), ''], list.map((d) => [
        h`${mono(d.number)}<br><small>${d.title}</small>`, h`<small>${d.client} ↔ ${d.contractor || '—'}</small>`, mono(d.kind), badge(d.status), fmtDateTime(d.updated_at),
        h`<a class="btn small" href="/#/dispute/${d.id}" target="_blank" rel="noopener">${T('Открыть')}</a> ${btn('dispute-status', T('Статус'), { id: d.id })}`]))}</section>`;
  },

  async moderation() {
    const [reports, appeals, reviews] = await Promise.all([
      has('reports') ? get('/admin/reports') : null, has('reviews') ? get('/admin/review-appeals') : null, has('reviews') ? get('/admin/reviews') : null]);
    return h`<h1>${T('Модерация')}</h1>
      ${reports ? h`<section class="box"><h2>${T('Жалобы (DSA: уведомление и действие)')}</h2>${table([T('Дата'), T('Объект'), T('Причина'), T('Заявитель'), T('Статус'), ''], reports.map((r) => [
        fmtDateTime(r.created_at), h`${mono(r.target_type)}<br><small class="mono">${r.target_id}</small>`, h`<strong>${r.reason || ''}</strong><br><small>${r.text || ''}</small>`, r.reporter_email || '—',
        h`${badge(r.status)}${r.decision ? h`<br><small>${r.decision}</small>` : ''}`, r.status === 'open' ? btn('report-decide', T('Решение'), { id: r.id }) : '']))}</section>` : ''}
      ${appeals ? h`<section class="box"><h2>${T('Обжалования отзывов')}</h2>${table([T('Компания'), T('Отзыв'), T('Причина обжалования'), T('Статус'), ''], appeals.map((a) => [
        a.appellant, h`★ ${a.overall}<br><small>${a.review_text || ''}</small>`, h`<small>${a.reason || ''}</small>`, badge(a.status), a.status === 'open' ? btn('appeal-decide', T('Решение'), { id: a.id }) : '']))}</section>` : ''}
      ${reviews ? h`<section class="box"><h2>${T('Отзывы')}</h2>${table([T('Заказ'), T('Автор → компания'), T('Оценка'), T('Текст'), T('Статус'), ''], reviews.map((r) => [
        mono(r.number), h`<small>${r.author} → ${r.target}</small>`, `★ ${r.overall}`, h`<small>${r.text || ''}</small>`, badge(r.status), btn('review-status', T('Статус'), { id: r.id })]))}</section>` : ''}`;
  },

  async gdpr() {
    const [breaches, requests] = await Promise.all([has('breaches') ? get('/admin/breaches') : null, has('users') ? get('/admin/data-requests') : null]);
    return h`<h1>GDPR</h1>
      ${breaches ? h`<section class="box"><h2>${T('Реестр утечек данных')}</h2>
        <p class="formhint">${T('Утечку с риском для людей нужно сообщить в Autoriteit Persoonsgegevens в течение 72 часов. Порядок действий — в docs/SECURITY.md.')}</p>
        ${table([T('Обнаружено'), T('Описание'), T('Риск'), T('Затронуто'), T('AP уведомлена'), T('Люди уведомлены')], breaches.map((b) => [
          fmtDateTime(b.detected_at), h`<small>${b.description}${b.measures ? h`<br><em>${b.measures}</em>` : ''}</small>`, badge(b.risk), b.affected_count ?? '—', fmtDateTime(b.ap_notified_at), fmtDateTime(b.subjects_notified_at)]), T('Записей нет.'))}
        <h3>${T('Зарегистрировать инцидент')}</h3>
        <form data-form="breach-add" class="stack">
          <div class="grid">${field(T('Обнаружено'), raw('<input name="detectedAt" type="datetime-local" required>'))}
          ${field(T('Риск'), h`<select name="risk">${opt('low', T('низкий'))}${opt('medium', T('средний'))}${opt('high', T('высокий'))}</select>`)}
          ${field(T('Затронуто людей'), raw('<input name="affectedCount" type="number" min="0">'))}
          ${field(T('AP уведомлена'), raw('<input name="apNotifiedAt" type="datetime-local">'))}${field(T('Люди уведомлены'), raw('<input name="subjectsNotifiedAt" type="datetime-local">'))}</div>
          ${field(T('Описание'), raw('<textarea name="description" required minlength="5" rows="3"></textarea>'))}
          ${field(T('Категории данных'), raw('<input name="dataCategories">'))}
          ${field(T('Принятые меры'), raw('<textarea name="measures" rows="2"></textarea>'))}
          <button class="btn primary" type="submit">${T('Сохранить')}</button></form></section>` : ''}
      ${requests ? h`<section class="box"><h2>${T('Запросы на экспорт и удаление данных')}</h2>${table([T('Дата'), T('Вид'), T('Статус'), T('Выполнено')], requests.map((r) => [
        fmtDateTime(r.created_at), mono(r.kind), badge(r.status), fmtDateTime(r.completed_at)]), T('Записей нет.'))}</section>` : ''}`;
  },

  async audit() {
    const f = admin.filters.audit || {};
    const list = await get(`/admin/audit${qs({ q: f.q, entity: f.entity, limit: 300 })}`);
    return h`<h1>${T('Журнал действий')}</h1>
      <p class="formhint">${T('Журнал защищён цепочкой хешей: изменение или удаление записи обнаруживается проверкой.')}</p>
      <form class="row adminfilter" data-form="filter" data-name="audit">${field(T('Действие'), raw(`<input name="q" value="${(f.q || '').replace(/"/g, '&quot;')}" placeholder="settings.">`))}
        ${field(T('Объект'), raw(`<input name="entity" value="${(f.entity || '').replace(/"/g, '&quot;')}" placeholder="company">`))}<button class="btn" type="submit">${T('Показать')}</button>
        <button class="btn" type="button" data-act="audit-verify">${icon('shield')}${T('Проверить целостность')}</button></form>
      <section class="box">${table(['#', T('Время'), T('Кто'), T('Действие'), T('Объект'), T('Данные')], list.map((a) => [
        a.id, fmtDateTime(a.at), h`${a.actor || '—'}${a.staff ? h` <span class="vbadge v-pending">staff</span>` : ''}`, mono(a.action), h`${mono(a.entity_type)}<br><small class="mono">${a.entity_id || ''}</small>`,
        a.data ? h`<code class="pre small">${JSON.stringify(a.data).slice(0, 300)}</code>` : '']))}</section>`;
  },

  async staff() {
    const list = await get('/admin/staff');
    return h`<h1>${T('Сотрудники')}</h1>
      <p class="formhint">${T('Права сотрудников разделены. Свои права изменить нельзя. Новый сотрудник должен сначала зарегистрироваться и включить 2FA.')}</p>
      <section class="box">${table([T('Имя'), T('Эл. почта'), T('Роль'), T('Права'), '2FA', ''], list.map((u) => [
        u.name, u.email, mono(u.platform_role), h`<small>${(u.staff_permissions || []).join(', ') || T('по роли')}</small>`, u.totp_enabled ? icon('check') : h`<span class="warn">${T('нет')}</span>`,
        u.id === state.user.id ? '' : btn('staff-edit', T('Изменить'), { email: u.email, role: u.platform_role || '', perms: (u.staff_permissions || []).join(',') })]))}
        ${btn('staff-edit', T('Добавить сотрудника'), {}, 'primary')}</section>`;
  },

  async exports() {
    const f = admin.filters.exports || {};
    const year = new Date().getFullYear() - 1;
    const range = qs({ from: f.from, to: f.to });
    const dl = (href, label, sub) => h`<a class="kpi kpilink" href="/api/admin/exports/${href}" download>${icon('download')}<strong>${label}</strong><small>${sub}</small></a>`;
    return h`<h1>${T('Отчёты')}</h1>${dateRange('exports')}
      <div class="kpis">
        ${has('reports') ? dl(`payments.csv${range}`, T('Платежи (CSV)'), T('За выбранный период')) : ''}
        ${has('finance') ? dl(`revenue.pdf${range}`, T('Доход платформы (PDF)'), T('По месяцам, без НДС и НДС')) : ''}
        ${has('reports') ? dl('companies.csv', T('Компании (CSV)'), T('Без конфиденциальных документов')) : ''}
        ${has('reports') ? dl(`dac7.csv?year=${year}`, `DAC7 ${year} (CSV)`, T('Подготовка данных; обязанность отчётности подтверждает налоговый консультант')) : ''}</div>
      <p class="formhint">${T('Каждая выгрузка записывается в журнал действий.')}</p>`;
  },
};

// ── Actions (each one is an API call; the server checks the permission and writes the audit log) ──
const reasonForm = (name, data, extra = '') => h`<form data-form="${name}" class="stack">${raw(Object.entries(data).map(([k, v]) => `<input type="hidden" name="${k}" value="${String(v).replace(/"/g, '&quot;')}">`).join(''))}
  ${extra}${field(T('Причина / комментарий (видно в журнале)'), raw('<textarea name="note" required minlength="3" rows="3"></textarea>'))}
  <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`;
const done = async (msg = T('Сохранено')) => { closeModal(); toast(msg); await render(); };

action('verify-decide', (el) => modal(`${el.dataset.company} · ${el.dataset.kind}`, reasonForm('verify-decide', { id: el.dataset.id }, h`
  ${field(T('Решение'), h`<select name="status">${opt('verified', T('Проверено'))}${opt('update_required', T('Нужно обновить'))}${opt('rejected', T('Отклонено'))}${opt('blocked', T('Заблокировано'))}${opt('pending', T('На проверке'))}</select>`)}
  ${field(T('Действует до'), raw('<input type="date" name="validUntil">'), T('Для страховки, сертификатов и разрешений: компания получит напоминание до окончания срока.'))}
  ${field(T('Публичная отметка (видна в профиле)'), raw('<input name="publicSummary" maxlength="160">'))}`)));
form('verify-decide', async (d) => {
  await post(`/admin/verifications/${d.id}/decide`, { status: d.status, note: d.note, validUntil: d.validUntil || undefined, publicSummary: d.publicSummary || undefined });
  await done();
});
action('exp-decide', async (el) => { await post(`/admin/experience/${el.dataset.id}/decide`, { status: el.dataset.status }); await done(); });

action('company-block', (el) => modal(el.dataset.blocked === '1' ? T('Заблокировать компанию') : T('Разблокировать компанию'), reasonForm('company-block', { id: el.dataset.id, blocked: el.dataset.blocked })));
form('company-block', async (d) => { await post(`/admin/companies/${d.id}/block`, { blocked: d.blocked === '1', reason: d.note }); await done(); });
action('company-tariff', async (el) => {
  const plans = await get('/admin/plans');
  modal(`${T('Тариф')} · ${el.dataset.name}`, h`<form data-form="company-tariff" class="stack"><input type="hidden" name="id" value="${el.dataset.id}">
    <p class="note">${T('Изменения комиссии действуют только для новых сделок. В уже отправленных предложениях и подписанных договорах комиссия зафиксирована.')}</p>
    ${field(T('Тариф'), h`<select name="planCode">${opt('', '—', el.dataset.plan)}${plans.map((p) => opt(p.code, `${p.name} (${p.code})`, el.dataset.plan))}</select>`)}
    ${field(T('Индивидуальная комиссия, %'), raw(`<input name="customFeePct" type="number" min="0" max="50" step="0.1" value="${el.dataset.fee}">`), T('Пусто — по тарифу или базовая.'))}
    <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`);
});
form('company-tariff', async (d) => {
  await post(`/admin/companies/${d.id}/tariff`, { customFeePct: d.customFeePct === '' ? null : Number(d.customFeePct), ...(d.planCode ? { planCode: d.planCode } : {}) });
  await done();
});
action('user-status', (el) => modal(el.dataset.status === 'blocked' ? T('Заблокировать пользователя') : T('Разблокировать пользователя'), reasonForm('user-status', { id: el.dataset.id, status: el.dataset.status })));
form('user-status', async (d) => { await post(`/admin/users/${d.id}/status`, { status: d.status, reason: d.note }); await done(); });

// Settings: the input type follows the current value; the server validates the key and range.
action('setting-edit', (el) => {
  const v = JSON.parse(el.dataset.value);
  const input = typeof v === 'boolean' ? h`<select name="value">${opt('true', T('Да'), String(v))}${opt('false', T('Нет'), String(v))}</select>`
    : typeof v === 'number' ? raw(`<input name="value" type="number" step="any" value="${v}" required>`)
      : typeof v === 'object' && v ? raw(`<textarea name="value" rows="8" class="mono" required>${JSON.stringify(v, null, 2).replace(/</g, '&lt;')}</textarea>`)
        : raw(`<input name="value" value="${String(v ?? '').replace(/"/g, '&quot;')}">`);
  modal(el.dataset.key, h`<form data-form="setting-save" class="stack"><input type="hidden" name="key" value="${el.dataset.key}"><input type="hidden" name="kind" value="${v === null ? 'string' : typeof v}">
    ${el.dataset.key === 'default_fee_pct' ? h`<p class="note">${T('Изменения комиссии действуют только для новых сделок. В уже отправленных предложениях и подписанных договорах комиссия зафиксирована.')}</p>` : ''}
    ${el.dataset.key === 'contract_template_approved' ? h`<p class="warnbox">${T('Отметьте только после проверки шаблона договора нидерландским юристом.')}</p>` : ''}
    ${field(T('Значение'), input)}
    <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`);
});
form('setting-save', async (d) => {
  let value = d.value;
  if (d.kind === 'boolean') value = d.value === 'true';
  else if (d.kind === 'number') value = Number(d.value);
  else if (d.kind === 'object') { try { value = JSON.parse(d.value); } catch { toast(T('Неверный JSON.'), 'error'); return; } }
  await put(`/admin/settings/${encodeURIComponent(d.key)}`, { value });
  await done();
});

action('plan-edit', (el) => {
  const p = el.dataset.plan ? JSON.parse(el.dataset.plan) : {};
  const v = (x) => String(x ?? '').replace(/"/g, '&quot;');
  modal(p.id ? `${T('Тариф')} · ${p.code}` : T('Новый тариф'), h`<form data-form="plan-save" class="stack"><input type="hidden" name="id" value="${p.id || ''}">
    <div class="grid">${field(T('Код'), raw(`<input name="code" value="${v(p.code)}" ${p.id ? 'readonly' : 'required pattern="[a-z0-9_-]+"'}>`))}
    ${field(T('Название'), raw(`<input name="name" value="${v(p.name)}" required>`))}
    ${field(T('Цена в месяц, €'), raw(`<input name="price" value="${fromCents(p.price_month_cents ?? 0)}" inputmode="decimal" required>`))}
    ${field(T('Комиссия, %'), raw(`<input name="feePct" type="number" min="0" max="50" step="0.1" value="${v(p.fee_pct)}">`), T('Пусто — базовая.'))}
    ${field(T('Макс. бригад'), raw(`<input name="maxCrews" type="number" min="0" value="${v(p.max_crews)}">`))}
    ${field(T('Макс. сотрудников'), raw(`<input name="maxMembers" type="number" min="0" value="${v(p.max_members)}">`))}
    ${field(T('Порядок'), raw(`<input name="sort" type="number" min="0" value="${v(p.sort ?? 10)}">`))}</div>
    <label class="chip checkchip"><input type="checkbox" name="active" ${checked(p.active ?? true)}>${T('Активен')}</label>
    <p class="formhint">${T('Изменения комиссии действуют только для новых сделок. В уже отправленных предложениях и подписанных договорах комиссия зафиксирована.')}</p>
    <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`);
});
form('plan-save', async (d) => {
  const num = (x) => (x === '' ? null : Number(x));
  const b = { name: d.name, priceMonthCents: toCents(d.price), feePct: num(d.feePct), maxCrews: num(d.maxCrews), maxMembers: num(d.maxMembers), active: d.active, sort: num(d.sort) ?? 10 };
  if (d.id) await patch(`/admin/plans/${d.id}`, b); else await post('/admin/plans', { ...b, code: d.code });
  await done();
});
form('promo-save', async (d) => {
  await post('/admin/promo-codes', { code: d.code, kind: d.kind, value: Number(d.value), validFrom: d.validFrom || undefined, validUntil: d.validUntil || undefined, maxUses: d.maxUses ? Number(d.maxUses) : undefined, active: d.active });
  await done();
});

action('tax-edit', (el) => {
  const r = el.dataset.rule ? JSON.parse(el.dataset.rule) : { description: {} };
  const v = (x) => String(x ?? '').replace(/"/g, '&quot;');
  modal(r.code ? `${T('Налоговое правило')} · ${r.code}` : T('Новое правило'), h`<form data-form="tax-save" class="stack">
    <div class="warnbox">${T('Ставки НДС и схема btw verlegd не применяются автоматически. Каждое правило должен проверить бухгалтер или налоговый консультант.')}</div>
    <div class="grid">${field(T('Код'), raw(`<input name="code" value="${v(r.code)}" ${r.code ? 'readonly' : 'required pattern="[A-Z0-9_]+"'}>`))}
    ${field(T('Ставка, %'), raw(`<input name="ratePct" type="number" min="0" max="30" step="0.01" value="${v(r.rate_pct ?? 21)}" required>`))}</div>
    <label class="chip checkchip"><input type="checkbox" name="reverseCharge" ${checked(r.reverse_charge)}>btw verlegd</label>
    <label class="chip checkchip"><input type="checkbox" name="needsConfirmation" ${checked(r.needs_confirmation)}>${T('Требует подтверждения пользователем')}</label>
    <label class="chip checkchip"><input type="checkbox" name="active" ${checked(r.active ?? true)}>${T('Активно')}</label>
    ${field(T('Текст в счёте'), raw(`<input name="invoiceNote" maxlength="200" value="${v(r.invoice_note)}">`))}
    ${field(T('Описание (JSON по языкам)'), raw(`<textarea name="description" rows="4" class="mono">${JSON.stringify(r.description || {}, null, 2).replace(/</g, '&lt;')}</textarea>`))}
    <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`);
});
form('tax-save', async (d) => {
  let description; try { description = JSON.parse(d.description || '{}'); } catch { toast(T('Неверный JSON.'), 'error'); return; }
  await put(`/admin/tax-rules/${encodeURIComponent(d.code)}`, { ratePct: Number(d.ratePct), reverseCharge: d.reverseCharge, needsConfirmation: d.needsConfirmation, active: d.active, invoiceNote: d.invoiceNote || undefined, description });
  await done();
});
action('cat-edit', (el) => {
  const c = el.dataset.cat ? JSON.parse(el.dataset.cat) : { names: { nl: '', en: '' } };
  modal(c.code ? `${T('Категория')} · ${c.code}` : T('Новая категория'), h`<form data-form="cat-save" class="stack">
    <div class="grid">${field(T('Код'), raw(`<input name="code" value="${c.code || ''}" ${c.code ? 'readonly' : 'required pattern="[a-z0-9_-]+"'}>`))}
    ${field(T('Порядок'), raw(`<input name="sort" type="number" min="0" max="1000" value="${c.sort ?? 50}">`))}</div>
    <label class="chip checkchip"><input type="checkbox" name="active" ${checked(c.active ?? true)}>${T('Активна')}</label>
    ${field(T('Названия (JSON по языкам)'), raw(`<textarea name="names" rows="8" class="mono">${JSON.stringify(c.names || {}, null, 2).replace(/</g, '&lt;')}</textarea>`), T('Нужны все 9 языков: nl, en, ru, uk, pl, ro, de, fr, es.'))}
    <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`);
});
form('cat-save', async (d) => {
  let names; try { names = JSON.parse(d.names); } catch { toast(T('Неверный JSON.'), 'error'); return; }
  await put(`/admin/categories/${encodeURIComponent(d.code)}`, { names, active: d.active, sort: Number(d.sort) || 50 });
  await done();
});

action('dispute-status', (el) => modal(T('Статус спора'), h`<form data-form="dispute-status" class="stack"><input type="hidden" name="id" value="${el.dataset.id}">
  ${field(T('Статус'), h`<select name="status">${opt('in_review', T('На рассмотрении'))}${opt('escalated', T('Передан дальше (эскалация)'))}${opt('closed', T('Закрыт'))}</select>`)}
  <label class="chip checkchip"><input type="checkbox" name="assignToMe" checked>${T('Назначить на меня')}</label>
  ${field(T('Комментарий (виден сторонам)'), raw('<textarea name="note" rows="3" maxlength="2000"></textarea>'))}
  <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`));
form('dispute-status', async (d) => { await post(`/admin/disputes/${d.id}/status`, { status: d.status, assignToMe: d.assignToMe, note: d.note || undefined }); await done(); });

action('report-decide', (el) => modal(T('Решение по жалобе'), reasonForm('report-decide', { id: el.dataset.id }, h`
  ${field(T('Решение'), h`<select name="decision">${opt('actioned', T('Нарушение подтверждено'))}${opt('dismissed', T('Отклонить жалобу'))}</select>`)}
  <label class="chip checkchip"><input type="checkbox" name="removeContent">${T('Скрыть содержимое (сообщение, отзыв или заказ)')}</label>
  <p class="formhint">${T('Заявитель получит уведомление о решении. Решение и причина записываются в журнал (DSA).')}</p>`)));
form('report-decide', async (d) => { await post(`/admin/reports/${d.id}/decide`, { decision: d.decision, note: d.note, removeContent: d.removeContent }); await done(); });
action('appeal-decide', (el) => modal(T('Решение по обжалованию'), reasonForm('appeal-decide', { id: el.dataset.id }, h`
  ${field(T('Решение'), h`<select name="upheld">${opt('0', T('Отзыв остаётся'))}${opt('1', T('Отзыв удаляется'))}</select>`)}`)));
form('appeal-decide', async (d) => { await post(`/admin/review-appeals/${d.id}/decide`, { upheld: d.upheld === '1', note: d.note }); await done(); });
action('review-status', (el) => modal(T('Статус отзыва'), reasonForm('review-status', { id: el.dataset.id }, h`
  ${field(T('Статус'), h`<select name="status">${opt('published', T('Опубликован'))}${opt('hidden', T('Скрыт'))}${opt('removed', T('Удалён'))}</select>`)}`)));
form('review-status', async (d) => { await post(`/admin/reviews/${d.id}/status`, { status: d.status, note: d.note }); await done(); });

form('breach-add', async (d) => {
  const iso = (x) => (x ? new Date(x).toISOString() : undefined);
  await post('/admin/breaches', { detectedAt: iso(d.detectedAt), description: d.description, dataCategories: d.dataCategories || undefined, affectedCount: d.affectedCount ? Number(d.affectedCount) : undefined,
    risk: d.risk, apNotifiedAt: iso(d.apNotifiedAt), subjectsNotifiedAt: iso(d.subjectsNotifiedAt), measures: d.measures || undefined });
  await done();
});
action('audit-verify', async () => {
  const r = await get('/admin/audit/verify');
  if (r.intact) toast(T('Цепочка журнала цела.'));
  else toast(T('Цепочка журнала нарушена у записи #{id}.', { id: r.brokenAt }), 'error');
});

action('staff-edit', (el) => {
  const perms = (el.dataset.perms || '').split(',').filter(Boolean);
  modal(el.dataset.email || T('Добавить сотрудника'), h`<form data-form="staff-save" class="stack">
    ${field(T('Эл. почта'), raw(`<input name="email" type="email" value="${(el.dataset.email || '').replace(/"/g, '&quot;')}" ${el.dataset.email ? 'readonly' : 'required'}>`), T('Пользователь должен быть зарегистрирован.'))}
    ${field(T('Роль'), h`<select name="role">${opt('moderator', 'moderator', el.dataset.role)}${opt('admin', 'admin', el.dataset.role)}${opt('', T('Снять права сотрудника'), el.dataset.role === undefined ? 'x' : el.dataset.role)}</select>`)}
    <fieldset><legend>${T('Права (пусто — по роли)')}</legend><div class="checks">${admin.all.map((p) => h`<label class="chip checkchip"><input type="checkbox" name="permissions" data-list value="${p}" ${checked(perms.includes(p))}>${p}</label>`)}</div></fieldset>
    <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${T('Сохранить')}</button></div></form>`);
});
form('staff-save', async (d) => { await post('/admin/staff', { email: d.email, role: d.role || null, permissions: d.permissions }); await done(); });

boot().catch((e) => { report(e); $('#app').innerHTML = String(h`<div class="box"><p class="warn">${T('Что-то пошло не так. Попробуйте ещё раз.')}</p></div>`); });
