// Job form (extended, with drafts, copy, invitations) and the job page.
import { T } from '../i18n.js';
import { h, raw, route, action, form, change, get, post, patch, state, icon, money, fmtDate, fmtRange, modal, closeModal, field, opt, checked, keyrow, $, go, toast, upload, docUrl, can, today, addDays, esc, confirmBox, fromCents, toCents, ApiError } from '../core.js';
import { tag, stageBar, catName, verifyBadge, LOCATION, SECTOR, BUILDING, SURFACES, WHO, PAY_STATUS, yesno } from '../ui.js';
import { dealPanel } from './deal.js';
import { reportModal } from './company.js';

const MISSING = { title: 'Название', description: 'Описание', street: 'Улица и дом', postcode: 'Индекс', city: 'Город', start_date: 'Начало', end_date: 'Окончание', location_type: 'Тип работ', materials_by: 'Кто предоставляет материалы', equipment_by: 'Кто предоставляет оборудование', sector: 'Тип объекта', area: 'Площадь стен или потолков' };

function jobForm(j = {}) {
  const cats = state.meta?.categories || [];
  const sel = (name, map, value, empty = true) => h`<select name="${name}">${empty ? opt('', '—', value ?? '') : ''}${Object.entries(map).map(([k, v]) => opt(k, T(v), value))}</select>`;
  const yes = (name, label, v) => h`<label class="check"><input type="checkbox" name="${name}" ${checked(v)}> ${label}</label>`;
  const num = (name, v, extra = '') => raw(`<input type="number" name="${name}" ${extra} value="${v ?? ''}">`);
  const inp = (name, v, extra = '') => raw(`<input name="${name}" ${extra} value="${esc(v ?? '')}">`);
  return h`<form data-form="job-save" class="jobform stack" data-id="${j.id || ''}">
    <fieldset><legend>${T('Основное')}</legend>
      ${field(T('Название объекта'), inp('title', j.title, 'required minlength="3" maxlength="100"'))}
      ${field(T('Описание работ'), raw(`<textarea name="description" rows="5" maxlength="5000">${esc(j.description || '')}</textarea>`), T('Что нужно сделать, состояние поверхностей, доступ к объекту, особые требования.'))}
      <div class="grid">
        ${field(T('Специализация'), h`<select name="categoryCode">${opt('', '—', j.category_code || '')}${cats.map((c) => opt(c.code, catName(state.meta, c.code), j.category_code))}</select>`)}
        ${field(T('Тип здания'), sel('buildingType', BUILDING, j.building_type))}
        ${field(T('Тип объекта'), sel('sector', SECTOR, j.sector))}
        ${field(T('Тип работ'), sel('locationType', LOCATION, j.location_type))}
      </div>
    </fieldset>
    <fieldset><legend>${T('Адрес объекта')}</legend>
      <div class="grid">${field(T('Улица и дом'), inp('street', j.street, 'autocomplete="address-line1"'))}${field(T('Индекс'), inp('postcode', j.postcode, 'placeholder="1234 AB" maxlength="7" autocomplete="postal-code"'))}${field(T('Город'), inp('city', j.city, 'autocomplete="address-level2"'))}</div>
      ${yes('hideAddress', T('Скрывать точный адрес до подтверждения договора (рекомендуется для жилых объектов)'), j.hide_address ?? true)}
      <small class="formhint">${T('Точный адрес видят только участники сделки. На карте показывается примерная точка.')}</small>
    </fieldset>
    <fieldset><legend>${T('Сроки и люди')}</legend>
      <div class="grid">${field(T('Начало'), raw(`<input type="date" name="startDate" min="${today()}" value="${j.start_date || ''}">`))}${field(T('Окончание'), raw(`<input type="date" name="endDate" min="${today()}" value="${j.end_date || ''}">`))}${field(T('Нужно маляров'), num('peopleNeeded', j.people_needed, 'min="1" max="999"'))}</div>
    </fieldset>
    <fieldset><legend>${T('Объём работ')}</legend>
      <div class="grid">${field(T('Площадь стен, м²'), num('wallAreaM2', j.wall_area_m2, 'min="0" step="0.1"'))}${field(T('Площадь потолков, м²'), num('ceilingAreaM2', j.ceiling_area_m2, 'min="0" step="0.1"'))}${field(T('Количество слоёв'), num('coats', j.coats, 'min="0" max="10"'))}</div>
      <p class="label">${T('Поверхности')}</p>
      <div class="checks">${Object.entries(SURFACES).map(([k, v]) => h`<label class="check"><input type="checkbox" name="surfaces" data-list value="${k}" ${checked((j.surfaces || []).includes(k))}> ${T(v)}</label>`)}</div>
      ${field(T('Подготовка поверхностей'), raw(`<textarea name="prepWork" rows="2" maxlength="1000">${esc(j.prep_work || '')}</textarea>`))}
      <div class="checks">${yes('filler', T('Шпаклёвка'), j.filler)}${yes('sanding', T('Шлифовка'), j.sanding)}${yes('primer', T('Грунтовка'), j.primer)}${yes('scaffolding', T('Нужны леса'), j.scaffolding)}${yes('lift', T('Нужен подъёмник'), j.lift)}</div>
      <div class="grid">${field(T('Тип краски'), inp('paintType', j.paint_type, 'maxlength="80"'))}${field(T('Цвет'), inp('paintColor', j.paint_color, 'maxlength="80" placeholder="RAL 9010"'))}</div>
      <div class="grid">${field(T('Кто предоставляет материалы'), sel('materialsBy', WHO, j.materials_by))}${field(T('Кто предоставляет оборудование'), sel('equipmentBy', WHO, j.equipment_by))}</div>
    </fieldset>
    <fieldset><legend>${T('Условия')}</legend>
      <div class="grid">${field(T('Ориентировочный бюджет, €'), raw(`<input name="budget" inputmode="decimal" value="${fromCents(j.budget_cents)}">`), T('Необязательно. Исполнители предлагают свою цену.'))}${field(T('НДС'), h`<select name="budgetVat">${opt('excl', T('без НДС'), j.budget_vat || 'excl')}${opt('incl', T('с НДС'), j.budget_vat)}</select>`)}</div>
      ${field(T('Требуемая квалификация'), raw(`<textarea name="qualifications" rows="2" maxlength="1000" placeholder="VCA, ...">${esc(j.qualifications || '')}</textarea>`))}
      ${field(T('Гарантийные условия'), raw(`<textarea name="warrantyTerms" rows="2" maxlength="1000">${esc(j.warranty_terms || '')}</textarea>`))}
      ${field(T('Условия оплаты'), raw(`<textarea name="paymentTerms" rows="2" maxlength="1000">${esc(j.payment_terms || '')}</textarea>`))}
    </fieldset>
    <div class="actions sticky"><a class="btn" href="${j.id ? `#/job/${j.id}` : '#/orders'}">${T('Отмена')}</a><button class="btn primary" type="submit">${T('Сохранить черновик')}</button></div>
  </form>`;
}

route('job-new', () => {
  if (!can('jobs')) return h`<div class="box empty"><p>${T('У вас нет права создавать объекты в этой компании.')}</p></div>`;
  return h`<div class="intro"><div><h1>${T('Новый объект')}</h1><p>${T('Сохраните черновик, добавьте фотографии и документы, затем опубликуйте на карте.')}</p></div></div>${jobForm()}`;
});
route('job-edit', async (id) => {
  const j = await get(`/jobs/${id}`);
  return h`<div class="intro"><div><h1>${T('Редактировать объект')}</h1><p>${j.number}</p></div></div>${jobForm(j)}`;
});
form('job-save', async (d, f) => {
  const b = {
    title: d.title, description: d.description, categoryCode: d.categoryCode, buildingType: d.buildingType, sector: d.sector || undefined, locationType: d.locationType || undefined,
    street: d.street, postcode: d.postcode, city: d.city, hideAddress: d.hideAddress, startDate: d.startDate || undefined, endDate: d.endDate || undefined,
    peopleNeeded: d.peopleNeeded ? Number(d.peopleNeeded) : undefined, wallAreaM2: d.wallAreaM2 ? Number(d.wallAreaM2) : undefined, ceilingAreaM2: d.ceilingAreaM2 ? Number(d.ceilingAreaM2) : undefined,
    coats: d.coats ? Number(d.coats) : undefined, surfaces: d.surfaces, prepWork: d.prepWork, filler: d.filler, sanding: d.sanding, primer: d.primer, scaffolding: d.scaffolding, lift: d.lift,
    paintType: d.paintType, paintColor: d.paintColor, materialsBy: d.materialsBy || undefined, equipmentBy: d.equipmentBy || undefined,
    budgetCents: d.budget ? toCents(d.budget) : undefined, budgetVat: d.budgetVat, qualifications: d.qualifications, warrantyTerms: d.warrantyTerms, paymentTerms: d.paymentTerms,
  };
  if (b.endDate && b.startDate && b.endDate < b.startDate) { toast(T('Окончание раньше начала'), 'error'); return; }
  const id = f.dataset.id;
  const j = id ? await patch(`/jobs/${id}`, b) : await post('/jobs', b);
  toast(T('Сохранено'));
  go(`job/${id || j.id}`);
});

// ── Job page ──
action('report-job', (el) => reportModal('job', el.dataset.id));
route('job', async (id, sub, paymentId) => {
  // Return from the payment provider's checkout: ask the provider for the status (never assume "paid").
  if (sub === 'payment' && paymentId) {
    const r = await post(`/payments/${paymentId}/refresh`).catch(() => null);
    if (r) toast(r.status === 'paid' ? T('Платёж подтверждён провайдером') : T('Статус платежа: {s}', { s: T(PAY_STATUS[r.status] || r.status) }));
    history.replaceState(null, '', `#/job/${id}`);
  }
  const j = await get(`/jobs/${id}`);
  const party = !!j.side;
  const images = (j.media || []).filter((m) => m.mime?.startsWith('image/'));
  const files = (j.media || []).filter((m) => !m.mime?.startsWith('image/'));
  const area = (j.wall_area_m2 || 0) + (j.ceiling_area_m2 || 0);
  const route = j.address_visible && j.lat ? `https://www.google.com/maps/dir/?api=1&destination=${j.lat},${j.lng}` : null;
  const html = h`
  <p><a href="${party ? '#/orders' : '#/map'}" class="back">← ${party ? T('Мои заказы') : T('К карте')}</a></p>
  <div class="intro jobhead"><div>${tag(j.status)}<h1>${j.title}</h1><p>${j.number} · ${icon('pin')}${j.city} · ${icon('cal')}${fmtRange(j.start_date, j.end_date)}</p></div>
    ${state.user && j.side !== 'client' ? h`<button class="btn" data-act="report-job" data-id="${j.id}">${icon('flag')}${T('Пожаловаться')}</button>` : ''}</div>
  ${party && j.status !== 'draft' && j.status !== 'cancelled' ? stageBar(j) : ''}
  <div class="jobgrid">
    <div class="stack">
      <section class="box">
        <h2>${T('Объект')}</h2>
        <p class="pre">${j.description || ''}</p>
        <div class="keys">
          ${keyrow(T('Заказчик'), h`${j.client_name} ${verifyBadge(j.client_verification)}`)}
          ${j.contractor_name ? keyrow(T('Исполнитель'), j.contractor_name) : ''}
          ${keyrow(T('Специализация'), catName(state.meta, j.category_code))}
          ${keyrow(T('Тип объекта'), h`${T(SECTOR[j.sector] || '—')} · ${T(BUILDING[j.building_type] || '—')}`)}
          ${keyrow(T('Тип работ'), T(LOCATION[j.location_type] || '—'))}
          ${keyrow(T('Площадь'), area ? h`${j.wall_area_m2 || 0} m² ${T('стены')} · ${j.ceiling_area_m2 || 0} m² ${T('потолки')}` : '—')}
          ${keyrow(T('Поверхности'), (j.surfaces || []).map((s) => T(SURFACES[s] || s)).join(', ') || '—')}
          ${keyrow(T('Подготовка'), [j.filler && T('Шпаклёвка'), j.sanding && T('Шлифовка'), j.primer && T('Грунтовка')].filter(Boolean).join(', ') || '—')}
          ${j.prep_work ? keyrow(T('Подготовка поверхностей'), j.prep_work) : ''}
          ${keyrow(T('Слоёв'), j.coats ?? '—')}
          ${keyrow(T('Краска'), [j.paint_type, j.paint_color].filter(Boolean).join(' · ') || '—')}
          ${keyrow(T('Леса / подъёмник'), `${yesno(j.scaffolding)} / ${yesno(j.lift)}`)}
          ${keyrow(T('Материалы предоставляет'), T(WHO[j.materials_by] || '—'))}
          ${keyrow(T('Оборудование предоставляет'), T(WHO[j.equipment_by] || '—'))}
          ${keyrow(T('Нужно маляров'), j.people_needed ?? '—')}
          ${keyrow(T('Бюджет'), j.budget_cents ? h`${money(j.budget_cents)} ${j.budget_vat === 'incl' ? T('с НДС') : T('без НДС')}` : T('Цена по смете'))}
          ${j.qualifications ? keyrow(T('Квалификация'), j.qualifications) : ''}
          ${j.warranty_terms ? keyrow(T('Гарантия'), j.warranty_terms) : ''}
          ${j.payment_terms ? keyrow(T('Условия оплаты'), j.payment_terms) : ''}
        </div>
      </section>
      <section class="box">
        <h2>${T('Адрес')}</h2>
        ${j.address_visible ? h`<p><strong>${j.street}</strong><br>${j.postcode} ${j.city}</p>${route ? h`<a class="btn" href="${route}" target="_blank" rel="noopener">${icon('route')}${T('Маршрут до объекта')}</a>` : ''}`
          : h`<p>${j.postcode || ''} ${j.city}</p><p class="muted small">${T('Точный адрес будет виден после подтверждения договора.')}</p>`}
        ${j.location_type && j.location_type !== 'interior' ? h`<div id="weather" data-job="${j.id}"></div>` : ''}
      </section>
      <section class="box">
        <div class="sectionhead"><h2>${T('Фото и документы')}</h2>${j.side === 'client' && ['draft', 'published', 'offers_received'].includes(j.status) ? h`<label class="btn softbtn">${icon('camera')}${T('Добавить')}<input type="file" hidden multiple accept="image/*,video/mp4,application/pdf" data-change="job-media" data-id="${j.id}"></label>` : ''}</div>
        ${images.length ? h`<div class="gallery">${images.map((m) => h`<a href="${docUrl(m.id)}" target="_blank" rel="noopener"><img src="${docUrl(m.id)}" alt="${m.filename}" loading="lazy"></a>`)}</div>` : h`<p class="muted">${T('Фото пока нет.')}</p>`}
        ${files.length ? h`<ul class="files">${files.map((m) => h`<li><a href="${docUrl(m.id)}" target="_blank" rel="noopener">${icon('doc')}${m.filename}</a></li>`)}</ul>` : ''}
        ${j.side === 'client' && j.status === 'draft' ? h`<p class="formhint">${T('Фото по умолчанию видны только исполнителям, отправившим предложение или приглашённым. Отметьте «публично», чтобы показать фото на карте.')}</p>` : ''}
      </section>
    </div>
    <div class="stack" id="dealpanel">${await dealPanel(j)}</div>
  </div>`;
  setTimeout(() => weather(j), 0);
  return html;
});

async function weather(j) {
  const el = $('#weather');
  if (!el) return;
  const w = await get(`/jobs/${j.id}/weather`).catch(() => null);
  if (!w || !w.relevant) return;
  if (!w.available) { el.innerHTML = String(h`<p class="muted small">${icon('sun')}${T('Прогноз погоды для наружных работ сейчас недоступен.')}</p>`); return; }
  if (!w.days.length) { el.innerHTML = String(h`<p class="muted small">${icon('sun')}${T('Прогноз появится за 2 недели до начала работ.')}</p>`); return; }
  el.innerHTML = String(h`<h3>${T('Погода для наружных работ')}</h3><div class="weather">${w.days.map((d) => h`<div class="wday ${d.risks?.length ? 'risk' : ''}"><strong>${fmtDate(d.day, { weekday: 'short', day: 'numeric' })}</strong><span>${T('мин.')} ${Math.round(d.tmin)}°</span><small>${d.rain} mm · ${Math.round(d.wind)} km/h</small>${d.risks?.length ? h`<small class="warn">${d.risks.map((r) => T({ rain: 'дождь', cold: 'холодно', wind: 'ветер' }[r] || r)).join(', ')}</small>` : ''}</div>`)}</div><p class="muted small">${T('Решение о переносе принимает исполнитель вместе с заказчиком.')}</p>`);
}

change('job-media', async (el) => {
  const files = [...el.files];
  let pub = false;
  if (files.some((f) => f.type.startsWith('image/'))) pub = await confirmBox(T('Показывать фото публично?'), T('Публичные фото видят все пользователи на карте. Не публикуйте фото с людьми, номерами домов или личными вещами.'), { ok: T('Да, публично') });
  for (const f of files) await upload(`/jobs/${el.dataset.id}/media`, f, { kind: f.type.startsWith('image/') ? 'photo' : f.type === 'video/mp4' ? 'video' : 'document', public: String(pub) });
  toast(T('Файлы загружены'));
  go(`job/${el.dataset.id}`);
});

// Client actions on drafts / open jobs
action('job-publish', async (el) => {
  try {
    const r = await post(`/jobs/${el.dataset.id}/publish`);
    toast(r.approximate ? T('Опубликовано. Адрес определён приблизительно — проверьте индекс.') : T('Объект опубликован на карте'));
    go(`job/${el.dataset.id}`);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'job.incomplete') {
      modal(T('Заполните обязательные поля'), h`<ul>${(e.params.missing || []).map((m) => h`<li>${T(MISSING[m] || m)}</li>`)}</ul><a class="btn primary" href="#/job-edit/${el.dataset.id}">${T('Редактировать')}</a>`);
    } else throw e;
  }
});
action('job-copy', async (el) => { const c = await post(`/jobs/${el.dataset.id}/copy`); toast(T('Создана копия-черновик')); go(`job-edit/${c.id}`); });
action('job-cancel', async (el) => {
  if (!await confirmBox(T('Отменить объект?'), T('Объект исчезнет с карты, все предложения будут отклонены.'), { danger: true, ok: T('Отменить объект') })) return;
  await post(`/jobs/${el.dataset.id}/cancel`, {});
  toast(T('Объект отменён')); go(`job/${el.dataset.id}`);
});
action('job-invite', async (el) => {
  const id = el.dataset.id;
  modal(T('Пригласить исполнителей'), h`<form data-form="invite-search" class="row" data-id="${id}"><input name="q" placeholder="${T('Название компании')}" aria-label="${T('Название компании')}"><button class="btn" type="submit">${T('Найти')}</button></form><div id="invite-results" class="stack"></div>`);
});
form('invite-search', async (d, f) => {
  const rows = await get(`/contractors?q=${encodeURIComponent(d.q || '')}&limit=20`);
  $('#invite-results').innerHTML = String(rows.length ? h`${rows.map((c) => h`<div class="orderrow"><div><strong>${c.trade_name}</strong><small>${c.city} · ${c.painters} ${T('маляров')}</small></div><button class="btn" data-act="invite-company" data-job="${f.dataset.id}" data-company="${c.id}">${T('Пригласить')}</button></div>`)}` : h`<p class="muted">${T('Ничего не найдено')}</p>`);
});
action('invite-company', async (el) => { await post(`/jobs/${el.dataset.job}/invite`, { companyId: el.dataset.company }); el.textContent = T('Приглашён'); el.disabled = true; });
action('job-decline-invite', async (el) => { await post(`/jobs/${el.dataset.id}/invitation/decline`); toast(T('Приглашение отклонено')); go('orders'); });
export { addDays, closeModal };
