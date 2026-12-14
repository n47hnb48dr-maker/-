// "My orders": jobs as client, as contractor, open quotes and invitations.
import { T } from '../i18n.js';
import { h, route, get, state, icon, money, fmtRange, docUrl, can, empty } from '../core.js';
import { tag } from '../ui.js';

const GROUPS = [
  ['client', 'Мои объекты (я заказчик)'],
  ['contractor', 'Мои работы (я исполнитель)'],
  ['bidder', 'Отправленные сметы'],
  ['invited', 'Приглашения'],
];
const ACTIVE = new Set(['contractor_selected', 'contract_confirmed', 'booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted']);

route('orders', async () => {
  if (!state.company) return empty(T('Сначала создайте профиль компании.'), h`<a class="btn primary" href="#/company-new">${T('Создать профиль')}</a>`);
  const rows = await get('/jobs/mine');
  const row = (j) => h`<a class="orderrow" href="#/job/${j.id}">
    ${j.cover ? h`<img src="${docUrl(j.cover)}" alt="" loading="lazy">` : h`<span class="thumb">${icon('roller')}</span>`}
    <span class="grow"><strong>${j.title}</strong><small>${j.number} · ${j.city} · ${fmtRange(j.start_date, j.end_date)}</small></span>
    <span class="right">${tag(j.status)}${j.budget_cents ? h`<small>${money(j.budget_cents, { decimals: false })}</small>` : ''}${ACTIVE.has(j.status) ? h`<small class="good">${T('Требует внимания')}</small>` : ''}</span></a>`;
  return h`<div class="intro"><div><h1>${T('Мои заказы')}</h1><p>${T('Объекты, работы, сметы и приглашения вашей компании')}</p></div>${can('jobs') ? h`<a class="btn primary" href="#/job-new">${icon('plus')}${T('Разместить объект')}</a>` : ''}</div>
    ${rows.length ? GROUPS.map(([k, title]) => { const list = rows.filter((r) => r.relation === k); return list.length ? h`<section class="box"><h2>${T(title)} <span class="count">${list.length}</span></h2><div class="orderlist">${list.map(row)}</div></section>` : ''; })
      : empty(T('Пока нет заказов. Разместите объект или найдите работу на карте.'), h`<a class="btn" href="#/map">${T('К карте')}</a>`)}`;
});
