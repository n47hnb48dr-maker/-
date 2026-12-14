// Notifications, disputes and warranty claims, legal pages, contact/colofon.
import { T, LANG } from '../i18n.js';
import { h, raw, route, action, form, change, get, post, upload, state, icon, money, fmtDate, fmtDateTime, field, go, toast, docUrl, emit, empty, toCents, $ } from '../core.js';

// ── Notifications ──
const notifText = (n) => (window.DAVYLEN_TEXTS ? window.DAVYLEN_TEXTS.notification(n.type, LANG, n.data || {}) : n.type);
const notifLink = (n) => (n.data?.conversation ? `#/chat/${n.data.conversation}` : n.data?.dispute ? `#/dispute/${n.data.dispute}` : n.data?.jobId ? `#/job/${n.data.jobId}` : n.type.startsWith('verification') || n.type.startsWith('document') ? '#/company/verification' : '#/orders');
route('notifications', async () => {
  const list = await get('/notifications');
  if (list.some((n) => !n.read_at)) { post('/notifications/read', { all: true }).then(() => emit('notifications-read')).catch(() => {}); }
  return h`<div class="intro"><div><h1>${T('Уведомления')}</h1><p>${T('Последние 100 уведомлений')}</p></div><a class="btn" href="#/account">${T('Настройки уведомлений')}</a></div>
    ${list.length ? h`<section class="box orderlist">${list.map((n) => h`<a class="orderrow ${n.read_at ? '' : 'unread'}" href="${notifLink(n)}"><span class="thumb">${icon('bell')}</span><span class="grow"><strong>${notifText(n)}</strong><small>${fmtDateTime(n.created_at)}</small></span></a>`)}</section>` : empty(T('Уведомлений пока нет.'))}`;
});

// ── Disputes ──
const D_STATUS = { open: 'Открыт', in_review: 'На рассмотрении', proposal: 'Есть предложение', resolved: 'Урегулирован', closed: 'Закрыт' };
route('disputes', async () => {
  if (!state.company) return empty(T('Сначала создайте профиль компании.'));
  const list = await get('/disputes');
  return h`<div class="intro"><div><h1>${T('Споры и гарантия')}</h1><p>${T('Открыть спор можно на странице объекта.')} <a href="#/legal/geschillenregeling">${T('Порядок рассмотрения споров')}</a></p></div></div>
    ${list.length ? h`<section class="box orderlist">${list.map((d) => h`<a class="orderrow" href="#/dispute/${d.id}"><span class="thumb">${icon(d.kind === 'warranty' ? 'shield' : 'alert')}</span><span class="grow"><strong>${d.kind === 'warranty' ? T('Гарантийная претензия') : T('Спор')} · ${d.title}</strong><small>${d.number} · ${fmtDate(d.created_at)}</small></span><span class="right">${T(D_STATUS[d.status] || d.status)}</span></a>`)}</section>` : empty(T('Открытых споров нет.'))}`;
});
route('dispute', async (id) => {
  const d = await get(`/disputes/${id}`);
  const closed = ['resolved', 'closed'].includes(d.status);
  const open = d.proposals.filter((p) => p.status === 'open');
  return h`<p><a class="back" href="#/disputes">← ${T('Споры и гарантия')}</a></p>
  <div class="intro"><div><h1>${d.kind === 'warranty' ? T('Гарантийная претензия') : T('Спор')} · ${d.title}</h1><p>${T(D_STATUS[d.status] || d.status)} · <a href="#/job/${d.job_id}">${T('К объекту')}</a></p></div></div>
  <div class="jobgrid"><section class="box"><h2>${T('Переписка и доказательства')}</h2>
    <div class="timeline">${d.entries.map((e) => h`<article class="report ${e.staff ? 'staff' : ''}"><header><strong>${e.staff ? T('Администратор Davylen') : e.author || ''}</strong><small>${fmtDateTime(e.created_at)}</small></header>
      ${e.body ? h`<p class="pre">${e.body}</p>` : ''}${e.document_id ? h`<a href="${docUrl(e.document_id)}" target="_blank" rel="noopener">${icon('doc')}${T('Доказательство')}</a>` : ''}</article>`)}</div>
    ${!closed ? h`<form data-form="dispute-msg" class="stack" data-id="${d.id}">${field(T('Сообщение'), raw('<textarea name="body" rows="3" required maxlength="4000"></textarea>'))}<div class="row"><button class="btn primary" type="submit">${T('Отправить')}</button>
      ${d.side !== 'staff' ? h`<label class="btn softbtn">${icon('clip')}${T('Добавить доказательство')}<input type="file" hidden accept="image/*,application/pdf,video/mp4" data-change="dispute-evidence" data-id="${d.id}"></label>` : ''}</div></form>` : ''}</section>
  <div class="stack"><section class="box"><h2>${T('Урегулирование')}</h2>
    <p>${T('Доступно к возврату')}: <strong>${money(d.refundable_cents)}</strong></p>
    ${d.proposals.map((p) => h`<div class="note"><strong>${p.proposed_by_staff ? T('Предложение администратора') : T('Предложение стороны')}</strong> · ${money(p.refund_cents)} · ${p.remedy}<br>
      <small>${T('Заказчик')}: ${p.client_agreed_at ? T('согласен') : '—'} · ${T('Исполнитель')}: ${p.contractor_agreed_at ? T('согласен') : '—'} · ${p.status}</small>
      ${p.status === 'open' && d.side !== 'staff' && !(d.side === 'client' ? p.client_agreed_at : p.contractor_agreed_at) ? h`<div class="actions"><button class="btn primary" data-act="proposal-respond" data-id="${p.id}" data-agree="1" data-dispute="${d.id}">${T('Согласиться')}</button><button class="btn" data-act="proposal-respond" data-id="${p.id}" data-agree="0" data-dispute="${d.id}">${T('Отклонить')}</button></div>` : ''}</div>`)}
    ${!closed ? h`<form data-form="proposal" class="stack" data-id="${d.id}"><h3>${T('Предложить решение')}</h3>${field(T('Возврат, €'), raw('<input name="refund" inputmode="decimal" value="0">'))}${field(T('Решение'), raw('<textarea name="remedy" rows="2" required minlength="5" maxlength="2000" placeholder=""></textarea>'))}<button class="btn" type="submit">${T('Отправить предложение')}</button></form>` : ''}
    ${d.refunds.length ? h`<h3>${T('Возвраты')}</h3>${d.refunds.map((r) => h`<p>${money(r.amount_cents)} · ${r.status} · ${fmtDate(r.created_at)}</p>`)}` : ''}
    <p class="formhint">${T('Возврат выполняется только после согласия обеих сторон и подтверждения платёжного провайдера. Администратор не может самостоятельно списывать или переводить деньги.')}</p></section></div></div>`;
});
form('dispute-msg', async (d, f) => { await post(`/disputes/${f.dataset.id}/messages`, d); go(`dispute/${f.dataset.id}`); });
change('dispute-evidence', async (el) => { await upload(`/disputes/${el.dataset.id}/evidence`, el.files[0]); toast(T('Доказательство добавлено')); go(`dispute/${el.dataset.id}`); });
form('proposal', async (d, f) => { await post(`/disputes/${f.dataset.id}/proposals`, { refundCents: toCents(d.refund || 0), remedy: d.remedy }); toast(T('Предложение отправлено')); go(`dispute/${f.dataset.id}`); });
action('proposal-respond', async (el) => {
  const r = await post(`/proposals/${el.dataset.id}/respond`, { agree: el.dataset.agree === '1' });
  toast(r.resolved ? T('Спор урегулирован. Возврат будет выполнен через платёжного провайдера.') : T('Ответ сохранён'));
  go(`dispute/${el.dataset.dispute}`);
});

// ── Legal pages (drafts, see /legal) ──
export const LEGAL = [
  ['algemene-voorwaarden', 'Общие условия (Algemene voorwaarden)'], ['gebruikersovereenkomst', 'Пользовательское соглашение'], ['privacyverklaring', 'Политика конфиденциальности'],
  ['cookiebeleid', 'Политика cookie'], ['onderaannemingsovereenkomst', 'Договор субподряда (шаблон)'], ['annuleringsbeleid', 'Правила отмены'],
  ['geschillenregeling', 'Порядок рассмотрения споров'], ['klachtenprocedure', 'Процедура жалоб'], ['reviewregels', 'Правила публикации и модерации отзывов'], ['dsa', 'Информация по DSA и DAC7'], ['colofon', 'Реквизиты и контакты'],
];
route('legal', async (slug) => {
  if (!slug) {
    return h`<div class="intro"><div><h1>${T('Правовая информация')}</h1><p>${T('Проекты документов. Требуют проверки нидерландским юристом перед коммерческим запуском.')}</p></div></div>
      <section class="box orderlist">${LEGAL.map(([s, t]) => h`<a class="orderrow" href="#/legal/${s}"><span class="thumb">${icon('doc')}</span><span class="grow"><strong>${T(t)}</strong></span></a>`)}</section>`;
  }
  if (!LEGAL.some(([s]) => s === slug)) return empty(T('Документ не найден'));
  if (slug === 'colofon') return colofon();
  const lang = ['nl', 'en'].includes(LANG) ? LANG : 'en';
  let html = await fetch(`/legal/${lang}/${slug}.html`).then((r) => (r.ok ? r.text() : null)).catch(() => null);
  if (!html && lang !== 'nl') html = await fetch(`/legal/nl/${slug}.html`).then((r) => (r.ok ? r.text() : null)).catch(() => null);
  return h`<p><a class="back" href="#/legal">← ${T('Правовая информация')}</a></p>
    ${!['nl', 'en'].includes(LANG) ? h`<p class="note">${T('Юридические документы доступны на нидерландском и английском. Профессиональный перевод на другие языки ещё не выполнен; обязательной является нидерландская версия.')}</p>` : ''}
    <article class="box legaltext">${html ? raw(html) : T('Документ временно недоступен')}</article>`;
});
function colofon() {
  const e = state.meta?.legalEntity || {};
  return h`<p><a class="back" href="#/legal">← ${T('Правовая информация')}</a></p><article class="box legaltext"><h1>${T('Реквизиты и контакты')}</h1>
    <p><strong>${e.name || ''}</strong><br>${e.address || ''}<br>KVK: ${e.kvk || ''} · BTW: ${e.btw || ''}<br>E-mail: ${e.email || ''} · ${T('Телефон')}: ${e.phone || ''}</p>
    <p>${T('Единая контактная точка по DSA')}: ${e.dsa_contact || ''}</p>
    <p class="muted">${T('Реквизиты заполняет владелец платформы в панели администратора.')}</p></article>`;
}
export { $ };
