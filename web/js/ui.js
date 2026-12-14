// Shared UI elements: job statuses (prototype colours), stage bar, badges, ratings.
import { T, TP } from './i18n.js';
import { h, raw, icon, esc } from './core.js';

export const STATUS = {
  draft: 'Черновик', published: 'Опубликован', offers_received: 'Получены предложения', contractor_selected: 'Исполнитель выбран',
  contract_confirmed: 'Договор подтверждён', booked: 'Забронировано', started: 'Работы начаты', in_progress: 'В работе',
  submitted: 'Сдано на проверку', revision_requested: 'Требуется доработка', accepted: 'Работа принята', paid: 'Оплата завершена',
  warranty: 'Гарантийный период', closed: 'Закрыт', cancelled: 'Отменён',
};
// The 12 stages of a deal (requirement 11).
export const STAGES = ['published', 'offers_received', 'contractor_selected', 'contract_confirmed', 'booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted', 'paid', 'warranty'];
// Prototype colour groups: open / booked / work / done.
const GROUPS = [
  { s: ['published', 'offers_received'], color: '#268568', ink: '#217857', bg: '#e5f5ec' },
  { s: ['contractor_selected', 'contract_confirmed', 'booked'], color: '#7760d9', ink: '#654ab0', bg: '#eeebfb' },
  { s: ['started', 'in_progress', 'submitted', 'revision_requested', 'accepted'], color: '#e69343', ink: '#a96521', bg: '#fff0df' },
  { s: ['paid', 'warranty', 'closed', 'draft', 'cancelled'], color: '#798798', ink: '#5e6b7b', bg: '#eaf0f4' },
];
export const group = (status) => GROUPS.find((g) => g.s.includes(status)) || GROUPS[3];
export const statusColor = (status) => group(status).color;
export const tag = (status) => { const g = group(status); return h`<span class="tag" style="--color:${g.color};--bg:${g.bg};--ink:${g.ink}"><i class="dot"></i>${T(STATUS[status] || status)}</span>`; };
export const legend = () => h`<div class="legend">${[['published', 'Ищут маляров'], ['booked', 'Забронировано'], ['in_progress', 'В работе'], ['paid', 'Завершено']].map(([s, l]) => h`<span style="--color:${statusColor(s)}"><i class="dot"></i>${T(l)}</span>`)}</div>`;

export function stageBar(job) {
  const reached = new Set((job.events || []).map((e) => e.to_status).filter(Boolean));
  reached.add(job.status);
  const idx = STAGES.indexOf(job.status);
  return h`<ol class="stages" aria-label="${T('Этапы сделки')}">${STAGES.map((s, i) => {
    const cls = s === job.status ? 'now' : (reached.has(s) || (idx >= 0 && i < idx && s !== 'revision_requested')) ? 'done' : '';
    return h`<li class="${cls}"><i>${cls === 'done' ? icon('check') : i + 1}</i><span>${T(STATUS[s])}</span></li>`;
  })}</ol>`;
}

export const VERIFY = { unverified: 'Не проверено', pending: 'На проверке', verified: 'Проверено', update_required: 'Требуется обновление', rejected: 'Отклонено', blocked: 'Заблокировано' };
export const verifyBadge = (s) => h`<span class="vbadge v-${s}">${s === 'verified' ? icon('shield') : ''}${T(VERIFY[s] || s)}</span>`;

export function stars(value, n) {
  if (value == null) return h`<span class="muted">${T('Нет отзывов')}</span>`;
  const v = Number(value);
  return h`<span class="rating" title="${v.toFixed(1)}"><span class="gold">${'★'.repeat(Math.round(v))}${raw('<span class="muted">' + '★'.repeat(5 - Math.round(v)) + '</span>')}</span> ${v.toFixed(1)}${n != null ? h` <small>(${n})</small>` : ''}</span>`;
}

export const WHO = { client: 'Заказчик', contractor: 'Исполнитель', shared: 'Совместно' };
export const LOCATION = { interior: 'Внутренние работы', exterior: 'Наружные работы', both: 'Внутри и снаружи' };
export const SECTOR = { residential: 'Жилой объект', commercial: 'Коммерческий объект' };
export const BUILDING = { house: 'Дом', apartment: 'Квартира', office: 'Офис', shop: 'Магазин', school: 'Школа', healthcare: 'Медицинское учреждение', industrial: 'Промышленный объект', other: 'Другое' };
export const SURFACES = { plaster: 'Штукатурка', drywall: 'Гипсокартон', concrete: 'Бетон', brick: 'Кирпич', wood: 'Дерево', metal: 'Металл', window_frames: 'Оконные рамы', doors: 'Двери', ceiling: 'Потолок', facade: 'Фасад' };
export const PAY_KIND = { deposit: 'Предоплата', milestone: 'Промежуточный платёж', final: 'Окончательный платёж', change_order: 'Доп. работы' };
export const PAY_STATUS = { due: 'К оплате', open: 'Ожидает оплаты', pending: 'Обрабатывается', paid: 'Оплачено', failed: 'Не удалось', expired: 'Истёк срок', canceled: 'Отменён', partially_refunded: 'Частично возвращено', refunded: 'Возвращено' };
export const DUE = { on_booking: 'после бронирования', on_start: 'при начале работ', on_progress: 'по ходу работ', on_acceptance: 'после приёмки' };
export const CHECK = {
  surfaces_prepared: 'Поверхности подготовлены', even_coverage: 'Равномерное покрытие', colour_as_agreed: 'Цвет как согласовано', clean_edges: 'Ровные края и стыки',
  no_drips: 'Нет подтёков', site_clean: 'Объект убран', protection_removed: 'Защитная плёнка снята', agreed_scope_complete: 'Весь согласованный объём выполнен',
};
export const yesno = (v) => (v == null ? '—' : v ? T('Да') : T('Нет'));
export const catName = (meta, code) => { const c = meta?.categories?.find((x) => x.code === code); return c ? (c.names[document.documentElement.lang] || c.names.nl || code) : (code || '—'); };
export const years = (since) => (since ? TP('years', new Date().getFullYear() - since) : '');
export { esc };
