// Calendar: project planning for the company's own crews (not labour control). Bookings,
// partial occupation, vacations/days off/blocks, pending reschedules. Capacity is enforced
// on the server; this view only shows it.
import { T } from '../i18n.js';
import { h, raw, route, action, form, get, post, patch, del, state, icon, fmtDate, fmtRange, modal, closeModal, field, opt, checked, go, toast, can, today, addDays, isContractor, confirmBox, empty } from '../core.js';
import { statusColor } from '../ui.js';

let month = today().slice(0, 7);
const KIND = { vacation: 'Отпуск', holiday: 'Выходной / праздник', blocked: 'Заблокировано вручную' };

route('calendar', async (m) => {
  if (!state.company) return empty(T('Сначала создайте профиль компании.'), h`<a class="btn primary" href="#/company-new">${T('Создать профиль')}</a>`);
  if (m && /^\d{4}-\d{2}$/.test(m)) month = m;
  const first = `${month}-01`;
  const last = addDays(`${addMonth(month, 1)}-01`, -1);
  const cal = await get(`/calendar?from=${first}&to=${last}`);
  const days = []; for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
  const lead = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7;
  const dayNames = [...Array(7)].map((_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(document.documentElement.lang, { weekday: 'short' }));
  const label = new Date(`${first}T12:00:00Z`).toLocaleDateString(document.documentElement.lang, { month: 'long', year: 'numeric' });
  const onDay = (d) => [
    ...cal.bookings.filter((b) => b.start_date <= d && b.end_date >= d).map((b) => h`<a class="ev" style="--color:${statusColor(b.status)}" href="#/job/${b.job_id}" title="${b.title}">${crewName(cal, b.crew_id)} · ${b.people}p · ${b.title}</a>`),
    ...cal.projects.filter((p) => p.start_date <= d && p.end_date >= d).map((p) => h`<a class="ev own" href="#/job/${p.job_id}" title="${p.title}">${icon('building')}${p.title}</a>`),
    ...cal.blocks.filter((u) => u.start_date <= d && u.end_date >= d).map((u) => h`<span class="ev block">${crewName(cal, u.crew_id)} · ${T(KIND[u.kind])}${u.people ? ` · ${u.people}p` : ''}</span>`),
  ];
  const usageCell = (d) => cal.crews.filter((c) => c.active).map((c) => {
    const u = cal.usage[c.id]?.find((x) => x.day === d);
    const used = u ? Number(u.booked) + Number(u.blocked) : 0;
    return h`<meter min="0" max="${c.size}" value="${Math.min(used, c.size)}" title="${c.name}: ${used}/${c.size}" aria-label="${c.name}: ${used}/${c.size}"></meter>`;
  });
  return h`
  <div class="intro"><div><h1>${T('Календарь')}</h1><p>${T('Планирование проектов и загрузки бригад')}</p></div>
    <div class="row">${isContractor() && can('crews') ? h`<button class="btn" data-act="crew-block">${icon('lock')}${T('Отпуск / блокировка')}</button><button class="btn primary" data-act="crew-new">${icon('plus')}${T('Бригада')}</button>` : ''}</div></div>
  ${cal.pendingChanges.length ? h`<div class="box note">${T('Ожидают согласования переносы')}: ${cal.pendingChanges.map((s) => h`<a href="#/job/${s.job_id}">${s.title} → ${fmtRange(s.new_start, s.new_end)}</a> `)}</div>` : ''}
  ${isContractor() ? h`<section class="box"><h2>${T('Бригады')}</h2><div class="crews">${cal.crews.map((c) => h`<div class="crew ${c.active ? '' : 'inactive'}"><strong>${c.name}</strong><small>${c.size} ${T('маляров')}${c.works_weekends ? ` · ${T('работает в выходные')}` : ''}${c.active ? '' : ` · ${T('неактивна')}`}</small>
    ${can('crews') ? h`<button class="btn softbtn" data-act="crew-edit" data-id="${c.id}" data-name="${c.name}" data-size="${c.size}" data-weekends="${c.works_weekends ? 1 : 0}" data-active="${c.active ? 1 : 0}">${T('Изменить')}</button>` : ''}</div>`)}</div></section>` : ''}
  <section class="box">
    <div class="sectionhead"><a class="btn" href="#/calendar/${addMonth(month, -1)}" aria-label="${T('Предыдущий месяц')}">‹</a><h2>${label}</h2><a class="btn" href="#/calendar/${addMonth(month, 1)}" aria-label="${T('Следующий месяц')}">›</a></div>
    <div class="week calgrid">${dayNames.map((n) => h`<div class="dayname">${n}</div>`)}${[...Array(lead)].map(() => h`<div class="day pad"></div>`)}
      ${days.map((d) => h`<div class="day ${d === today() ? 'today' : ''}"><small>${Number(d.slice(8))}</small>${isContractor() ? h`<div class="usage">${usageCell(d)}</div>` : ''}${onDay(d)}</div>`)}</div>
    <p class="formhint">${T('Шкала показывает занятость каждой бригады (забронировано + недоступно) из её размера. Двойное бронирование сервер не допускает.')}</p>
  </section>
  ${cal.blocks.length ? h`<section class="box"><h2>${T('Отпуска и блокировки')}</h2>${cal.blocks.map((u) => h`<div class="orderrow"><span class="grow"><strong>${crewName(cal, u.crew_id)} · ${T(KIND[u.kind])}</strong><small>${fmtRange(u.start_date, u.end_date)}${u.people ? ` · ${u.people} ${T('маляров')}` : ` · ${T('вся бригада')}`}${u.note ? ` · ${u.note}` : ''}</small></span>${can('crews') ? h`<button class="btn" data-act="block-del" data-id="${u.id}">${T('Удалить')}</button>` : ''}</div>`)}</section>` : ''}`;
});
const crewName = (cal, id) => cal.crews.find((c) => c.id === id)?.name || '—';
function addMonth(m, n) { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return d.toISOString().slice(0, 7); }

const crewForm = (c = {}) => h`<form data-form="crew-save" class="stack" data-id="${c.id || ''}">
  ${field(T('Название'), raw(`<input name="name" required maxlength="60" value="${c.name || ''}">`))}${field(T('Количество маляров'), raw(`<input type="number" name="size" min="1" max="999" required value="${c.size || 2}">`))}
  <label class="check"><input type="checkbox" name="worksWeekends" ${checked(c.weekends === '1')}> ${T('Работает в выходные')}</label>
  ${c.id ? h`<label class="check"><input type="checkbox" name="active" ${checked(c.active !== '0')}> ${T('Активна')}</label>` : ''}
  <button class="btn primary" type="submit">${T('Сохранить')}</button></form>`;
action('crew-new', () => modal(T('Новая бригада'), crewForm()));
action('crew-edit', (el) => modal(T('Бригада'), crewForm(el.dataset)));
form('crew-save', async (d, f) => {
  const b = { name: d.name, size: Number(d.size), worksWeekends: d.worksWeekends };
  if (f.dataset.id) await patch(`/crews/${f.dataset.id}`, { ...b, active: d.active }); else await post('/crews', b);
  closeModal(); toast(T('Сохранено')); go(`calendar/${month}`);
});
action('crew-block', async () => {
  const crews = (await get('/crews')).filter((c) => c.active);
  modal(T('Отпуск / блокировка'), h`<form data-form="block" class="stack">
    ${field(T('Бригада'), h`<select name="crew">${crews.map((c) => opt(c.id, `${c.name} (${c.size})`))}</select>`)}
    ${field(T('Тип'), h`<select name="kind">${Object.entries(KIND).map(([k, v]) => opt(k, T(v)))}</select>`)}
    <div class="grid">${field(T('С'), raw(`<input type="date" name="start" required min="${today()}">`))}${field(T('По'), raw(`<input type="date" name="end" required min="${today()}">`))}</div>
    ${field(T('Сколько маляров недоступно'), raw('<input type="number" name="people" min="1">'), T('Пусто — вся бригада'))}
    ${field(T('Заметка'), raw('<input name="note" maxlength="200">'))}
    <button class="btn primary" type="submit">${T('Сохранить')}</button></form>`);
});
form('block', async (d) => {
  await post(`/crews/${d.crew}/unavailability`, { kind: d.kind, start: d.start, end: d.end, people: d.people ? Number(d.people) : undefined, note: d.note || undefined });
  closeModal(); toast(T('Сохранено')); go(`calendar/${month}`);
});
action('block-del', async (el) => { if (!await confirmBox(T('Удалить блокировку?'), '')) return; await del(`/unavailability/${el.dataset.id}`); go(`calendar/${month}`); });
export { fmtDate };
