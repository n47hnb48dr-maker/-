// The deal side of a job page: quotes and negotiation, contract, payments, execution,
// meerwerk, rescheduling, cancellation, disputes and reviews. Every action is checked again
// on the server; the UI only hides what the active company cannot do.
import { T } from '../i18n.js';
import { h, raw, action, form, change, get, post, state, icon, money, fmtDate, fmtDateTime, fmtRange, modal, closeModal, field, opt, checked, keyrow, $, $$, go, toast, upload, docUrl, can, today, addDays, toCents, fromCents, esc, confirmBox, isContractor, empty } from '../core.js';
import { stars, verifyBadge, PAY_KIND, PAY_STATUS, DUE, CHECK, STATUS as STATUS_RU } from '../ui.js';

const OPEN = ['published', 'offers_received'];
const OFFER_STATUS = { submitted: 'Отправлено', countered: 'Идёт согласование', accepted: 'Принято', declined: 'Отклонено', withdrawn: 'Отозвано', expired: 'Истекло' };
const TAX = { NL21: 'НДС 21%', NL9: 'НДС 9% (только при выполнении условий)', VERLEGD: 'НДС перенесён на заказчика (btw verlegd)' };
const TAX_HELP = {
  nine_pct_conditions: 'Ставка 9% применяется только к стоимости работ (без материалов) по покраске и оштукатуриванию жилых помещений старше 2 лет. Подтвердите, что условия выполнены. Проверьте применение у вашего бухгалтера.',
  reverse_charge_conditions: 'Перенос НДС (verleggingsregeling) применяется при субподряде в строительстве между предпринимателями. Подтвердите, что условия выполнены. Проверьте применение у вашего бухгалтера.',
};
const SCHEDULES = {
  final: [{ kind: 'final', pct: 100, due: 'on_acceptance' }],
  d30: [{ kind: 'deposit', pct: 30, due: 'on_booking' }, { kind: 'final', pct: 70, due: 'on_acceptance' }],
  d30m40: [{ kind: 'deposit', pct: 30, due: 'on_booking' }, { kind: 'milestone', pct: 40, due: 'on_progress' }, { kind: 'final', pct: 30, due: 'on_acceptance' }],
};
const SCHEDULE_LABEL = { final: '100% после приёмки', d30: '30% предоплата · 70% после приёмки', d30m40: '30% предоплата · 40% по ходу · 30% после приёмки' };

export async function dealPanel(j) {
  if (!state.user) return h`<section class="box"><h2>${T('Интересует объект?')}</h2><p>${T('Зарегистрируйте компанию, чтобы отправить смету и общаться с заказчиком.')}</p><a class="btn primary" href="#/register">${T('Зарегистрироваться')}</a> <a class="btn" href="#/login">${T('Войти')}</a></section>`;
  if (j.side === 'client') {
    if (j.status === 'draft') return draftBox(j);
    if (OPEN.includes(j.status)) return h`${await offersBox(j)}${clientManage(j)}`;
    if (j.status === 'cancelled') return h`<section class="box"><p>${T('Объект отменён.')}</p><button class="btn" data-act="job-copy" data-id="${j.id}">${icon('copy')}${T('Создать копию')}</button></section>${history(j)}`;
    return h`${await partyBoxes(j)}`;
  }
  if (j.side === 'contractor') return h`${await partyBoxes(j)}`;
  // A (potential) bidder.
  if (OPEN.includes(j.status)) return h`${await bidderBox(j)}`;
  if (j.my_offer) return h`<section class="box"><h2>${T('Ваше предложение')}</h2><p>${T(OFFER_STATUS[j.my_offer.status] || j.my_offer.status)}</p></section>`;
  return h`<section class="box"><p class="muted">${T('Объект больше не принимает предложения.')}</p></section>`;
}

async function partyBoxes(j) {
  const parts = [];
  if (j.contract || ['contractor_selected', 'contract_confirmed'].includes(j.status)) parts.push(await contractBox(j));
  if (j.booking) parts.push(bookingBox(j));
  if (j.payments?.length) parts.push(paymentsBox(j));
  if (['booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted', 'paid', 'warranty', 'closed'].includes(j.status)) parts.push(executionBox(j));
  if (['booked', 'started', 'in_progress', 'submitted', 'revision_requested'].includes(j.status)) parts.push(changesBox(j));
  parts.push(chatBox(j));
  if (['paid', 'warranty', 'closed'].includes(j.status)) parts.push(await reviewBox(j));
  parts.push(disputeBox(j));
  parts.push(history(j));
  return parts;
}

// ── Client: draft and open job ──
const draftBox = (j) => h`<section class="box"><h2>${T('Черновик')}</h2><p>${T('Проверьте данные, добавьте фото и опубликуйте объект. Можно пригласить конкретных исполнителей.')}</p>
  <div class="stack"><button class="btn primary" data-act="job-publish" data-id="${j.id}">${icon('map')}${T('Опубликовать на карте')}</button>
  <a class="btn" href="#/job-edit/${j.id}">${T('Редактировать')}</a><button class="btn" data-act="job-invite" data-id="${j.id}">${icon('users')}${T('Пригласить исполнителей')}</button>
  <button class="btn" data-act="job-copy" data-id="${j.id}">${icon('copy')}${T('Копировать')}</button><button class="btn danger" data-act="job-cancel" data-id="${j.id}">${T('Удалить черновик')}</button></div></section>`;
const clientManage = (j) => h`<section class="box"><h2>${T('Управление')}</h2><div class="stack">
  <a class="btn" href="#/job-edit/${j.id}">${T('Редактировать')}</a><button class="btn" data-act="job-invite" data-id="${j.id}">${icon('users')}${T('Пригласить исполнителей')}</button>
  <button class="btn" data-act="job-copy" data-id="${j.id}">${icon('copy')}${T('Копировать')}</button><button class="btn danger" data-act="job-cancel" data-id="${j.id}">${T('Отменить объект')}</button></div></section>`;

async function offersBox(j) {
  const offers = await get(`/jobs/${j.id}/offers`);
  if (!offers.length) return h`<section class="box"><h2>${T('Предложения')}</h2><p class="muted">${T('Пока нет предложений. Исполнители видят объект на карте; вы также можете пригласить компании.')}</p></section>`;
  const best = Math.min(...offers.filter((o) => ['submitted', 'countered'].includes(o.status)).map((o) => o.current.total_cents));
  return h`<section class="box"><h2>${T('Сравнение предложений')} <span class="count">${offers.length}</span></h2>
    <div class="tablewrap"><table class="compare"><thead><tr><th>${T('Компания')}</th><th>${T('Итого')}</th><th>${T('Даты')}</th><th>${T('Маляров')}</th><th>${T('Действует до')}</th><th></th></tr></thead><tbody>
    ${offers.map((o) => { const v = o.current; return h`<tr class="${o.status}">
      <td><a href="#/company-public/${o.company_id}"><strong>${o.trade_name}</strong></a><br>${verifyBadge(o.verification_status)} ${stars(o.rating, o.review_count)}<br><small>${o.completed} ${T('завершённых работ')} · ${o.city}</small></td>
      <td><strong>${money(v.total_cents)}</strong>${v.total_cents === best ? h`<br><small class="good">${T('Лучшая цена')}</small>` : ''}<br><small>${money(v.net_cents)} ${T('без НДС')} · ${T(TAX[v.tax_code] || v.tax_code)}</small></td>
      <td>${fmtRange(v.start_date, v.end_date)}</td><td>${v.people}</td><td>${fmtDate(v.valid_until)}</td>
      <td><small>${T(OFFER_STATUS[o.status])}</small>${['submitted', 'countered'].includes(o.status) ? h`<br><button class="btn" data-act="offer-open" data-id="${o.id}">${T('Подробнее')}</button>` : ''}</td></tr>`; })}
    </tbody></table></div></section>`;
}

// ── Bidder (contractor that is not yet chosen) ──
async function bidderBox(j) {
  if (!isContractor()) return h`<section class="box"><p class="muted">${T('Чтобы отправить смету, режим компании должен включать работу исполнителем.')}</p></section>`;
  const chat = h`<button class="btn" data-act="chat-open" data-job="${j.id}">${icon('chat')}${T('Написать заказчику')}</button>`;
  if (j.my_offer && ['submitted', 'countered'].includes(j.my_offer.status)) {
    return h`<section class="box"><h2>${T('Ваше предложение')}</h2><p>${T(OFFER_STATUS[j.my_offer.status])} · ${T('версия')} ${j.my_offer.current_version}</p>
      <div class="stack"><button class="btn primary" data-act="offer-open" data-id="${j.my_offer.id}">${T('Открыть и согласовать')}</button>${chat}</div></section>`;
  }
  if (!can('offers')) return h`<section class="box"><p class="muted">${T('У вас нет права отправлять сметы от имени компании.')}</p>${chat}</section>`;
  return h`<section class="box"><h2>${T('Подать смету')}</h2><p>${T('Вы сами определяете цену, сроки и организацию работ. Вы можете отказаться от объекта в любой момент до подписания договора.')}</p>
    <div class="stack"><button class="btn primary" data-act="offer-new" data-job="${j.id}">${icon('euro')}${T('Подготовить смету')}</button>${chat}
    ${j.invited ? h`<button class="btn" data-act="job-decline-invite" data-id="${j.id}">${T('Отклонить приглашение')}</button>` : ''}</div></section>`;
}

function quoteForm(j, { crews = [], prev = null, side = 'contractor', feePct = null, offerId = null } = {}) {
  const v = prev || {};
  const rules = state.meta?.taxRules || [];
  const schedKey = prev ? Object.keys(SCHEDULES).find((k) => JSON.stringify(SCHEDULES[k].map((x) => x.pct)) === JSON.stringify((v.payment_schedule || []).map((x) => x.pct))) || 'final' : 'd30';
  const money2 = (name, val, label) => field(label, raw(`<input name="${name}" inputmode="decimal" data-change="quote-calc" value="${fromCents(val)}">`));
  return h`<form data-form="quote" class="stack" data-job="${j.id}" data-offer="${offerId || ''}" data-fee="${feePct ?? ''}">
    ${side === 'contractor' && !prev ? field(T('Бригада'), h`<select name="crewId" required>${crews.filter((c) => c.active).map((c) => opt(c.id, `${c.name} · ${c.size} ${T('маляров')}`, crews[0]?.id))}</select>`) : ''}
    <div class="grid">${money2('labour', v.labour_cents, T('Работа, €'))}${money2('materials', v.materials_cents, T('Материалы, €'))}${money2('transport', v.transport_cents, T('Транспорт, €'))}${money2('equipment', v.equipment_cents, T('Аренда оборудования, €'))}${money2('extras', v.extras_cents, T('Дополнительно, €'))}</div>
    ${field(T('НДС'), h`<select name="taxCode" data-change="quote-calc">${rules.map((r) => opt(r.code, T(TAX[r.code] || r.code), v.tax_code || 'NL21'))}</select>`)}
    <div id="taxconfirm"></div>
    <div class="grid">${field(T('Начало'), raw(`<input type="date" name="startDate" min="${today()}" value="${v.start_date || j.start_date || ''}">`))}${field(T('Окончание'), raw(`<input type="date" name="endDate" min="${today()}" value="${v.end_date || j.end_date || ''}">`))}
    ${side === 'contractor' && !prev ? field(T('Маляров'), raw(`<input type="number" name="people" min="1" value="${j.people_needed || 1}">`)) : ''}${field(T('Действует до'), raw(`<input type="date" name="validUntil" min="${today()}" value="${v.valid_until && v.valid_until >= today() ? v.valid_until : addDays(today(), 14)}">`))}</div>
    ${field(T('График оплаты'), h`<select name="schedule">${Object.keys(SCHEDULES).map((k) => opt(k, T(SCHEDULE_LABEL[k]), schedKey))}</select>`)}
    ${field(T('Условия оплаты'), raw(`<textarea name="paymentTerms" rows="2" maxlength="1000">${esc(v.payment_terms || '')}</textarea>`))}
    ${field(T('Комментарий'), raw('<textarea name="note" rows="2" maxlength="2000"></textarea>'))}
    <div class="box calc" id="quotecalc"></div>
    <div class="actions"><button class="btn" type="button" data-act="close-modal">${T('Отмена')}</button><button class="btn primary" type="submit">${prev ? T('Отправить новую версию') : T('Отправить смету')}</button></div>
  </form>`;
}
function calc() {
  const f = $('form[data-form="quote"]');
  if (!f) return;
  const n = (k) => toCents(f.elements[k]?.value || 0) || 0;
  const net = ['labour', 'materials', 'transport', 'equipment', 'extras'].reduce((a, k) => a + n(k), 0);
  const rule = (state.meta?.taxRules || []).find((r) => r.code === f.elements.taxCode.value) || { rate_pct: 21 };
  const vat = rule.reverse_charge ? 0 : Math.round(net * rule.rate_pct / 100);
  const fee = f.dataset.fee ? Number(f.dataset.fee) : null;
  $('#quotecalc').innerHTML = String(h`${keyrow(T('Сумма без НДС'), money(net))}${keyrow(rule.reverse_charge ? T('НДС перенесён') : `${T('НДС')} ${rule.rate_pct}%`, money(vat))}${keyrow(T('Итого для заказчика'), money(net + vat))}
    ${fee != null ? h`<hr>${keyrow(`${T('Комиссия платформы')} ${fee}% ${T('(платит исполнитель, + НДС)')}`, money(Math.round(net * fee / 100)))}<small class="formhint">${T('Комиссия удерживается платёжным провайдером из каждого платежа и фиксируется в договоре.')}</small>` : ''}`);
  const tc = $('#taxconfirm');
  tc.innerHTML = rule.needs_confirmation ? String(h`<label class="check warnbox"><input type="checkbox" name="taxConfirmed" required> ${T(TAX_HELP[rule.needs_confirmation] || 'Подтвердите применимость налоговой ставки.')}</label>`) : '';
}
change('quote-calc', calc);

action('offer-new', async (el) => {
  const j = await get(`/jobs/${el.dataset.job}`);
  const [crews, co] = await Promise.all([get('/crews'), get(`/companies/${state.company}`)]);
  if (!crews.some((c) => c.active)) { modal(T('Нужна бригада'), h`<p>${T('Сначала добавьте бригаду в календаре.')}</p><a class="btn primary" href="#/calendar">${T('Календарь')}</a>`); return; }
  modal(T('Смета'), quoteForm(j, { crews, feePct: co.fee_pct }), { wide: true });
  calc();
});
form('quote', async (d, f) => {
  const body = {
    labourCents: toCents(d.labour || 0), materialsCents: toCents(d.materials || 0), transportCents: toCents(d.transport || 0), equipmentCents: toCents(d.equipment || 0), extrasCents: toCents(d.extras || 0),
    taxCode: d.taxCode, taxConfirmed: d.taxConfirmed || undefined, startDate: d.startDate, endDate: d.endDate, validUntil: d.validUntil,
    paymentSchedule: SCHEDULES[d.schedule], paymentTerms: d.paymentTerms || undefined, note: d.note || undefined,
  };
  if ([body.labourCents, body.materialsCents, body.transportCents, body.equipmentCents, body.extrasCents].some(Number.isNaN)) { toast(T('Проверьте суммы'), 'error'); return; }
  if (f.dataset.offer) await post(`/offers/${f.dataset.offer}/versions`, body);
  else await post(`/jobs/${f.dataset.job}/offers`, { ...body, crewId: d.crewId, people: Number(d.people) });
  closeModal(); toast(T('Смета отправлена')); go(`job/${f.dataset.job}`);
});

// Offer detail with version history and negotiation (both sides).
action('offer-open', async (el) => {
  const o = await get(`/offers/${el.dataset.id}`);
  const cur = o.versions.find((v) => v.version === o.current_version);
  const mineAgreed = o.side === 'client' ? o.client_agreed_version === cur.version : o.contractor_agreed_version === cur.version;
  const otherAgreed = o.side === 'client' ? o.contractor_agreed_version === cur.version : o.client_agreed_version === cur.version;
  const showFee = o.side === 'contractor' || true; // transparent for both parties
  modal(`${T('Смета')} · ${T('версия')} ${cur.version}`, h`
    ${quoteSummary(cur, showFee)}
    <p class="${otherAgreed ? 'good' : 'muted'}">${otherAgreed ? T('Другая сторона согласна с этой версией.') : T('Другая сторона ещё не согласовала эту версию.')}</p>
    ${cur.note ? h`<p class="note">${cur.note}</p>` : ''}
    <div class="actions">
      ${!mineAgreed ? h`<button class="btn primary" data-act="offer-agree" data-id="${o.id}" data-version="${cur.version}" data-job="${o.job_id}">${icon('check')}${otherAgreed ? T('Принять окончательные условия') : T('Согласен с этой версией')}</button>` : h`<span class="good">${T('Вы согласны с этой версией')}</span>`}
      <button class="btn" data-act="offer-counter" data-id="${o.id}" data-job="${o.job_id}">${T('Предложить изменения')}</button>
      ${o.side === 'client' ? h`<button class="btn danger" data-act="offer-decline" data-id="${o.id}" data-job="${o.job_id}">${T('Отклонить')}</button>` : h`<button class="btn danger" data-act="offer-withdraw" data-id="${o.id}" data-job="${o.job_id}">${T('Отозвать')}</button>`}
    </div>
    <details class="history"><summary>${T('История изменений')} (${o.versions.length})</summary>${o.versions.slice().reverse().map((v) => h`<p><strong>v${v.version}</strong> · ${v.author_name} · ${fmtDateTime(v.created_at)} · ${money(v.total_cents)} · ${fmtRange(v.start_date, v.end_date)}</p>`)}</details>`, { wide: true });
});
function quoteSummary(v, showFee) {
  return h`<div class="keys">
    ${keyrow(T('Работа'), money(v.labour_cents))}${keyrow(T('Материалы'), money(v.materials_cents))}${keyrow(T('Транспорт'), money(v.transport_cents))}${keyrow(T('Аренда оборудования'), money(v.equipment_cents))}${keyrow(T('Дополнительно'), money(v.extras_cents))}
    ${keyrow(T('Сумма без НДС'), money(v.net_cents))}${keyrow(T(TAX[v.tax_code] || v.tax_code), money(v.vat_cents))}${keyrow(T('Итого'), h`<span class="big">${money(v.total_cents)}</span>`)}
    ${showFee ? keyrow(`${T('Комиссия платформы')} ${v.fee_pct}% ${T('(платит исполнитель, + НДС)')}`, money(v.fee_cents)) : ''}
    ${keyrow(T('Даты'), fmtRange(v.start_date, v.end_date))}${keyrow(T('Маляров'), v.people)}${keyrow(T('Действует до'), fmtDate(v.valid_until))}
    ${keyrow(T('График оплаты'), (v.payment_schedule || []).map((p) => `${p.pct}% ${T(PAY_KIND[p.kind] || p.kind)}`).join(' · '))}
    ${v.payment_terms ? keyrow(T('Условия оплаты'), v.payment_terms) : ''}</div>`;
}
action('offer-agree', async (el) => {
  const r = await post(`/offers/${el.dataset.id}/agree`, { version: Number(el.dataset.version) });
  closeModal();
  toast(r.accepted ? T('Условия согласованы обеими сторонами. Договор сформирован — подпишите его.') : T('Ваше согласие сохранено. Ждём другую сторону.'));
  go(`job/${el.dataset.job}`);
});
action('offer-counter', async (el) => {
  const o = await get(`/offers/${el.dataset.id}`);
  const j = await get(`/jobs/${el.dataset.job}`);
  const cur = o.versions.find((v) => v.version === o.current_version);
  let fee = null;
  if (o.side === 'contractor') fee = (await get(`/companies/${state.company}`)).fee_pct;
  modal(T('Изменить условия'), quoteForm(j, { prev: cur, side: o.side, feePct: fee, offerId: o.id }), { wide: true });
  calc();
});
action('offer-decline', async (el) => { if (!await confirmBox(T('Отклонить предложение?'), T('Исполнитель получит уведомление.'), { danger: true, ok: T('Отклонить') })) return; await post(`/offers/${el.dataset.id}/decline`); go(`job/${el.dataset.job}`); });
action('offer-withdraw', async (el) => { if (!await confirmBox(T('Отозвать смету?'), T('Заказчик получит уведомление.'), { danger: true, ok: T('Отозвать') })) return; await post(`/offers/${el.dataset.id}/withdraw`); go(`job/${el.dataset.job}`); });

// ── Contract ──
async function contractBox(j) {
  let k;
  try { k = await get(`/jobs/${j.id}/contract`); } catch { return h`<section class="box"><p class="muted">${T('Договор не найден.')}</p></section>`; }
  const c = k.current.content;
  const sigs = k.signatures.filter((s) => s.content_hash === k.current.content_hash);
  const signedByMe = sigs.some((s) => s.company_id === state.company);
  const needSign = k.status === 'pending_signatures' && !signedByMe;
  return h`<section class="box contract"><div class="sectionhead"><h2>${T('Договор субподряда')}</h2><a class="btn softbtn" href="/api/contracts/${k.id}/pdf" target="_blank" rel="noopener">${icon('download')}PDF</a></div>
    ${!k.approved ? h`<p class="warnbox">${T('Шаблон договора — проект и ещё не проверен нидерландским юристом. Перед коммерческим использованием необходима юридическая проверка.')}</p>` : ''}
    <p>${k.number} · ${T('версия')} ${k.current.version} · <span class="mono" title="SHA-256">${k.current.content_hash.slice(0, 12)}…</span></p>
    <div class="keys">${keyrow(T('Заказчик'), c.client.legalName || c.client.tradeName)}${keyrow(T('Исполнитель'), c.contractor.legalName || c.contractor.tradeName)}
      ${keyrow(T('Итого'), money(c.price.total))}${keyrow(T('Комиссия платформы'), h`${c.platformFee.pct}% · ${money(c.platformFee.gross)} ${T('с НДС, платит исполнитель')}`)}
      ${keyrow(T('Даты'), fmtRange(c.dates.start, c.dates.end))}${keyrow(T('Гарантия'), `${c.warranty.months} ${T('мес.')}`)}
      ${keyrow(T('Оплата'), c.payment.schedule.map((p) => `${p.pct}% ${T(DUE[p.due] || p.due)}`).join(' · '))}</div>
    <details><summary>${T('Текст договора')}</summary><div class="contracttext">${(k.current.sections || []).map((s) => h`<h4>${s.title}</h4>${String(s.text || '').split('\n').map((p) => h`<p>${p}</p>`)}`)}</div></details>
    <p>${T('Подписи')}: ${sigs.length ? sigs.map((s) => h`<span class="chip small">${icon('check')}${s.signer_name} · ${fmtDateTime(s.signed_at)}</span>`) : T('пока нет')}</p>
    ${needSign && can('sign') ? h`<form data-form="sign" class="stack" data-id="${k.id}" data-hash="${k.current.content_hash}" data-job="${j.id}">
      ${field(T('Имя подписывающего (уполномоченного представителя)'), raw(`<input name="signerName" required minlength="3" value="${esc(state.user.name)}">`))}
      <label class="check"><input type="checkbox" name="agree" required> ${T('Я прочитал договор, уполномочен подписать его от имени компании и подтверждаю электронную подпись.')}</label>
      <button class="btn primary" type="submit">${T('Подписать договор')}</button></form>` : ''}
    ${needSign && !can('sign') ? h`<p class="muted">${T('Подписать договор может только сотрудник с правом подписи.')}</p>` : ''}
    ${k.status === 'pending_signatures' && signedByMe ? h`<p class="good">${T('Вы подписали. Ожидаем подпись другой стороны.')}</p>` : ''}
    ${k.versions.length > 1 ? h`<details class="history"><summary>${T('Версии договора')} (${k.versions.length})</summary>${k.versions.map((v) => h`<p>v${v.version} · ${v.reason} · ${fmtDateTime(v.created_at)} · <a href="/api/contracts/${k.id}/pdf?version=${v.version}" target="_blank" rel="noopener">PDF</a></p>`)}</details>` : ''}
  </section>`;
}
form('sign', async (d, f) => {
  const r = await post(`/contracts/${f.dataset.id}/sign`, { contentHash: f.dataset.hash, signerName: d.signerName, agree: d.agree });
  toast(r.booked ? T('Договор подписан обеими сторонами. Даты забронированы.') : T('Подпись сохранена'));
  go(`job/${f.dataset.job}`);
});

const bookingBox = (j) => h`<section class="box"><h2>${T('Бронирование')}</h2>${keyrow(T('Бригада'), j.booking.crew_name || '—')}${keyrow(T('Даты'), fmtRange(j.booking.start_date, j.booking.end_date))}${keyrow(T('Маляров'), j.booking.people)}
  ${j.booking.status !== 'active' ? h`<p class="muted">${T('Бронь отменена')}</p>` : ''}</section>`;

// ── Payments ──
function paymentsBox(j) {
  const payNow = (p) => j.side === 'client' && can('finance') && ['due', 'open', 'failed', 'expired', 'canceled'].includes(p.status) && dueNow(p, j.status);
  return h`<section class="box"><h2>${T('Оплата')}</h2>
    ${state.meta?.integrations?.paymentsTestmode ? h`<p class="note">${T('Платёжный провайдер работает в тестовом режиме: реальные деньги не списываются.')}</p>` : ''}
    <ul class="paylist">${j.payments.map((p) => h`<li class="pay-${p.status}"><div><strong>${p.label || T(PAY_KIND[p.kind] || p.kind)}</strong><small>${T(DUE[p.due_on] || '')}</small></div>
      <div class="right"><strong>${money(p.amount_cents)}</strong><small>${T(PAY_STATUS[p.status] || p.status)}${p.paid_at ? ` · ${fmtDate(p.paid_at)}` : ''}${p.refunded_cents ? ` · ${T('возвращено')} ${money(p.refunded_cents)}` : ''}</small>
      ${j.side === 'contractor' ? h`<small>${T('Комиссия')} ${money(p.fee_cents)}</small>` : ''}
      ${payNow(p) ? h`<button class="btn primary" data-act="pay" data-id="${p.id}">${T('Оплатить')}</button>` : ''}
      ${['open', 'pending'].includes(p.status) ? h`<button class="btn" data-act="pay-refresh" data-id="${p.id}" data-job="${j.id}">${T('Проверить статус')}</button>` : ''}</div></li>`)}</ul>
    <p class="formhint">${T('Платежи проходят через лицензированного платёжного провайдера (Mollie). Davylen не хранит деньги на своём счёте. Статус «Оплачено» появляется только после подтверждения провайдера.')}</p></section>`;
}
const DUE_FROM = { on_booking: ['booked', 'started', 'in_progress', 'submitted', 'revision_requested', 'accepted'], on_start: ['started', 'in_progress', 'submitted', 'revision_requested', 'accepted'], on_progress: ['in_progress', 'submitted', 'revision_requested', 'accepted'], on_acceptance: ['accepted'] };
const dueNow = (p, status) => (DUE_FROM[p.due_on] || DUE_FROM.on_acceptance).includes(status);
action('pay', async (el) => {
  const r = await post(`/payments/${el.dataset.id}/checkout`, {});
  location.href = r.checkoutUrl; // provider-hosted checkout (iDEAL, card, bank transfer)
});
action('pay-refresh', async (el) => { const r = await post(`/payments/${el.dataset.id}/refresh`); toast(T(PAY_STATUS[r.status] || r.status)); go(`job/${el.dataset.job}`); });

// ── Execution: start, reports with photos, submit, acceptance ──
function executionBox(j) {
  const contractor = j.side === 'contractor';
  const reports = j.reports || [];
  return h`<section class="box"><h2>${T('Выполнение работ')}</h2>
    ${contractor && j.status === 'booked' && can('crews') ? h`<button class="btn primary" data-act="job-start" data-id="${j.id}">${T('Начать работы')}</button>` : ''}
    ${contractor && ['started', 'in_progress', 'revision_requested'].includes(j.status) && can('crews') ? h`
      <form data-form="report" class="stack" data-id="${j.id}">
        ${field(T('Тип отчёта'), h`<select name="kind">${opt('progress', T('Отчёт о ходе работ'))}${opt('before', T('Фото «до»'))}</select>`)}
        ${field(T('Комментарий'), raw('<textarea name="text" rows="2" maxlength="3000"></textarea>'))}
        <label class="btn softbtn">${icon('camera')}${T('Фото')}<input type="file" name="photos" accept="image/*" multiple hidden></label>
        <button class="btn" type="submit">${T('Отправить отчёт')}</button></form>
      <form data-form="submit-work" class="stack" data-id="${j.id}">
        <h3>${T('Сдать работу на проверку')}</h3>
        ${field(T('Комментарий'), raw('<textarea name="text" rows="2" maxlength="3000"></textarea>'))}
        <label class="btn softbtn">${icon('camera')}${T('Фото «после» (обязательно)')}<input type="file" name="photos" accept="image/*" multiple hidden></label>
        <button class="btn primary" type="submit">${T('Отправить на приёмку')}</button></form>` : ''}
    ${j.side === 'client' && j.status === 'submitted' && can('sign') ? acceptanceForm(j) : ''}
    ${j.status === 'submitted' && j.side === 'contractor' ? h`<p class="muted">${T('Работа отправлена на приёмку. Ожидаем решение заказчика.')}</p>` : ''}
    ${(j.acceptance || []).map((a) => h`<p class="${a.decision === 'accepted' ? 'good' : 'note'}">${icon(a.decision === 'accepted' ? 'check' : 'alert')}${a.decision === 'accepted' ? T('Акт приёмки подписан') : T('Запрошена доработка')} ${fmtDateTime(a.created_at)} · ${a.signer_name}${a.remarks ? h`<br><small>${a.remarks}</small>` : ''}<br><small class="mono">SHA-256 ${a.content_hash.slice(0, 16)}…</small></p>`)}
    <div class="timeline">${reports.length ? reports.slice().reverse().map((r) => h`<article class="report"><header><strong>${T({ before: 'Фото «до»', progress: 'Ход работ', after: 'Фото «после»', submission: 'Сдача работы', revision: 'Доработка' }[r.kind] || r.kind)}</strong><small>${r.author || ''} · ${fmtDateTime(r.created_at)}</small></header>
      ${r.text ? h`<p class="pre">${r.text}</p>` : ''}${(r.document_ids || []).length ? h`<div class="gallery small">${r.document_ids.map((id) => h`<a href="${docUrl(id)}" target="_blank" rel="noopener"><img src="${docUrl(id)}" alt="" loading="lazy"></a>`)}</div>` : ''}</article>`) : h`<p class="muted">${T('Отчётов пока нет.')}</p>`}</div>
  </section>`;
}
const acceptanceForm = (j) => h`<form data-form="acceptance" class="stack acceptance" data-id="${j.id}">
  <h3>${T('Приёмка работы')}</h3><p class="formhint">${T('Отметьте пункты контрольного списка. При замечаниях запросите доработку — исполнитель исправит и снова сдаст работу.')}</p>
  ${(state.meta?.checklist || Object.keys(CHECK)).map((k) => h`<label class="check"><input type="checkbox" name="check_${k}" checked> ${T(CHECK[k] || k)}</label>`)}
  ${field(T('Замечания'), raw('<textarea name="remarks" rows="3" maxlength="3000"></textarea>'))}
  ${field(T('Имя подписывающего'), raw(`<input name="signerName" required minlength="3" value="${esc(state.user.name)}">`))}
  <div class="actions"><button class="btn" type="submit" name="decision" value="revision" data-decision="revision">${T('Запросить доработку')}</button><button class="btn primary" type="submit" data-decision="accepted">${T('Принять работу и подписать акт')}</button></div></form>`;
let lastDecision = 'accepted';
if (typeof document !== 'undefined') document.addEventListener('click', (e) => { const b = e.target.closest('[data-decision]'); if (b) lastDecision = b.dataset.decision; }, true);
form('acceptance', async (d, f) => {
  const checklist = Object.keys(d).filter((k) => k.startsWith('check_')).map((k) => ({ item: k.slice(6), ok: d[k] }));
  if (lastDecision === 'accepted' && checklist.some((c) => !c.ok) && !await confirmBox(T('Не все пункты отмечены'), T('Принять работу, несмотря на отмеченные недостатки?'))) return;
  await post(`/jobs/${f.dataset.id}/review`, { decision: lastDecision, checklist, remarks: d.remarks || undefined, signerName: d.signerName });
  toast(lastDecision === 'accepted' ? T('Работа принята. Акт приёмки подписан.') : T('Запрошена доработка'));
  go(`job/${f.dataset.id}`);
});
action('job-start', async (el) => { await post(`/jobs/${el.dataset.id}/start`); toast(T('Работы начаты')); go(`job/${el.dataset.id}`); });
async function uploadPhotos(id, files) {
  const ids = [];
  for (const f of files || []) ids.push((await upload(`/jobs/${id}/photos`, f)).id);
  return ids;
}
form('report', async (d, f) => {
  const documentIds = await uploadPhotos(f.dataset.id, d.photos);
  await post(`/jobs/${f.dataset.id}/reports`, { kind: d.kind, text: d.text || undefined, documentIds });
  toast(T('Отчёт отправлен')); go(`job/${f.dataset.id}`);
});
form('submit-work', async (d, f) => {
  if (!d.photos?.length) { toast(T('Добавьте фото выполненной работы'), 'error'); return; }
  const documentIds = await uploadPhotos(f.dataset.id, d.photos);
  await post(`/jobs/${f.dataset.id}/submit`, { text: d.text || undefined, documentIds });
  toast(T('Работа отправлена на приёмку')); go(`job/${f.dataset.id}`);
});

// ── Meerwerk, rescheduling, cancellation (always by agreement) ──
function changesBox(j) {
  const mine = (x) => (x.proposed_by_company || x.requested_by_company) === state.company;
  const open = (list) => (list || []).filter((x) => x.status === 'proposed');
  return h`<section class="box"><h2>${T('Изменения по договорённости')}</h2>
    ${open(j.change_orders).map((c) => h`<div class="note"><strong>${T('Доп. работы (meerwerk)')}</strong>: ${c.description} · ${money(c.net_cents)} ${T('без НДС')} · +${c.extra_days || 0} ${T('дн.')}
      ${!mine(c) && can('sign') ? h`<div class="actions"><button class="btn primary" data-act="co-respond" data-id="${c.id}" data-accept="1" data-job="${j.id}">${T('Согласовать')}</button><button class="btn" data-act="co-respond" data-id="${c.id}" data-accept="0" data-job="${j.id}">${T('Отклонить')}</button></div>` : h`<small> · ${T('ожидает ответа')}</small>`}</div>`)}
    ${open(j.schedule_changes).map((s) => h`<div class="note"><strong>${T('Перенос сроков')}</strong>: ${fmtRange(s.new_start, s.new_end)}${s.reason ? ` · ${s.reason}` : ''}
      ${!mine(s) && can('sign') ? h`<div class="actions"><button class="btn primary" data-act="sc-respond" data-id="${s.id}" data-accept="1" data-job="${j.id}">${T('Согласовать')}</button><button class="btn" data-act="sc-respond" data-id="${s.id}" data-accept="0" data-job="${j.id}">${T('Отклонить')}</button></div>` : h`<small> · ${T('ожидает ответа')}</small>`}</div>`)}
    ${open(j.cancellations).map((c) => h`<div class="note"><strong>${T('Отмена по соглашению')}</strong>${c.reason ? `: ${c.reason}` : ''}${c.refund_cents ? ` · ${T('возврат')} ${money(c.refund_cents)}` : ''}
      ${!mine(c) && can('sign') ? h`<div class="actions"><button class="btn danger" data-act="cancel-respond" data-id="${c.id}" data-accept="1" data-job="${j.id}">${T('Согласиться на отмену')}</button><button class="btn" data-act="cancel-respond" data-id="${c.id}" data-accept="0" data-job="${j.id}">${T('Отклонить')}</button></div>` : h`<small> · ${T('ожидает ответа')}</small>`}</div>`)}
    <div class="stack">
      ${j.side === 'contractor' ? h`<button class="btn" data-act="co-new" data-id="${j.id}">${icon('plus')}${T('Предложить доп. работы')}</button>` : ''}
      <button class="btn" data-act="sc-new" data-id="${j.id}" data-start="${j.start_date}" data-end="${j.end_date}">${icon('cal')}${T('Предложить перенос / продление')}</button>
      ${j.status === 'booked' && can('sign') ? h`<button class="btn danger" data-act="cancel-new" data-id="${j.id}">${T('Предложить отмену')}</button>` : ''}
    </div>
    <p class="formhint">${T('Дополнительные работы, перенос и отмена вступают в силу только после согласия обеих сторон и фиксируются в новой версии договора.')}</p></section>`;
}
action('co-new', (el) => {
  const rules = state.meta?.taxRules || [];
  modal(T('Дополнительные работы'), h`<form data-form="co-new" class="stack" data-id="${el.dataset.id}">
    ${field(T('Описание'), raw('<textarea name="description" rows="3" required minlength="3" maxlength="2000"></textarea>'))}
    <div class="grid">${field(T('Цена без НДС, €'), raw('<input name="net" inputmode="decimal" required>'))}${field(T('Доп. дней'), raw('<input type="number" name="extraDays" min="0" value="0">'))}</div>
    ${field(T('НДС'), h`<select name="taxCode">${rules.map((r) => opt(r.code, T(TAX[r.code] || r.code), 'NL21'))}</select>`)}
    <label class="check"><input type="checkbox" name="taxConfirmed"> ${T('Подтверждаю условия применения выбранной ставки НДС (для 9% и переноса НДС)')}</label>
    <button class="btn primary" type="submit">${T('Отправить заказчику')}</button></form>`);
});
form('co-new', async (d, f) => {
  await post(`/jobs/${f.dataset.id}/change-orders`, { description: d.description, netCents: toCents(d.net), taxCode: d.taxCode, taxConfirmed: d.taxConfirmed || undefined, extraDays: Number(d.extraDays || 0) });
  closeModal(); toast(T('Предложение отправлено')); go(`job/${f.dataset.id}`);
});
action('co-respond', async (el) => { await post(`/change-orders/${el.dataset.id}/respond`, { accept: el.dataset.accept === '1' }); toast(T('Ответ сохранён')); go(`job/${el.dataset.job}`); });
action('sc-new', (el) => modal(T('Перенос или продление'), h`<form data-form="sc-new" class="stack" data-id="${el.dataset.id}">
  <div class="grid">${field(T('Новое начало'), raw(`<input type="date" name="start" required value="${el.dataset.start}">`))}${field(T('Новое окончание'), raw(`<input type="date" name="end" required value="${el.dataset.end}">`))}</div>
  ${field(T('Причина'), raw('<textarea name="reason" rows="2" maxlength="500"></textarea>'))}<button class="btn primary" type="submit">${T('Отправить')}</button></form>`));
form('sc-new', async (d, f) => { await post(`/jobs/${f.dataset.id}/schedule-changes`, d); closeModal(); toast(T('Предложение отправлено')); go(`job/${f.dataset.id}`); });
action('sc-respond', async (el) => { await post(`/schedule-changes/${el.dataset.id}/respond`, { accept: el.dataset.accept === '1' }); toast(T('Ответ сохранён')); go(`job/${el.dataset.job}`); });
action('cancel-new', (el) => modal(T('Отмена по соглашению'), h`<form data-form="cancel-new" class="stack" data-id="${el.dataset.id}">
  <p>${T('Отмена после подписания договора возможна только с согласия другой стороны. Без согласия откройте спор.')}</p>
  ${field(T('Причина'), raw('<textarea name="reason" rows="2" maxlength="500" required></textarea>'))}${field(T('Предлагаемый возврат уже оплаченной суммы, €'), raw('<input name="refund" inputmode="decimal" value="0">'))}
  <button class="btn danger" type="submit">${T('Предложить отмену')}</button></form>`));
form('cancel-new', async (d, f) => { await post(`/jobs/${f.dataset.id}/cancellation`, { reason: d.reason, refundCents: toCents(d.refund || 0) }); closeModal(); toast(T('Предложение отправлено')); go(`job/${f.dataset.id}`); });
action('cancel-respond', async (el) => { await post(`/cancellations/${el.dataset.id}/respond`, { accept: el.dataset.accept === '1' }); toast(T('Ответ сохранён')); go(`job/${el.dataset.job}`); });

// ── Chat, disputes, reviews, history ──
const chatBox = (j) => h`<section class="box"><button class="btn" data-act="chat-open" data-job="${j.id}" data-contractor="${j.side === 'client' ? j.contractor_company_id || '' : ''}">${icon('chat')}${T('Чат по объекту')}</button></section>`;
action('chat-open', async (el) => {
  const body = el.dataset.contractor ? { contractorCompanyId: el.dataset.contractor } : {};
  const c = await post(`/jobs/${el.dataset.job}/conversations`, body);
  closeModal(); go(`chat/${c.id}`);
});
function disputeBox(j) {
  const warranty = ['paid', 'warranty'].includes(j.status) && j.side === 'client';
  return h`<section class="box"><h2>${T('Спор или гарантия')}</h2><p class="formhint">${T('Сначала попробуйте договориться в чате. Если не получается — откройте спор: администратор поможет, но деньги возвращаются только по соглашению сторон через платёжного провайдера.')}</p>
    <div class="stack"><button class="btn" data-act="dispute-new" data-id="${j.id}" data-kind="dispute">${icon('alert')}${T('Открыть спор')}</button>
    ${warranty ? h`<button class="btn" data-act="dispute-new" data-id="${j.id}" data-kind="warranty">${icon('shield')}${T('Гарантийная претензия')}${j.warranty_until ? ` (${T('до')} ${fmtDate(j.warranty_until)})` : ''}</button>` : ''}
    <a class="btn softbtn" href="#/disputes">${T('Мои споры')}</a></div></section>`;
}
action('dispute-new', (el) => modal(el.dataset.kind === 'warranty' ? T('Гарантийная претензия') : T('Открыть спор'), h`<form data-form="dispute-new" class="stack" data-id="${el.dataset.id}" data-kind="${el.dataset.kind}">
  ${field(T('Опишите ситуацию'), raw('<textarea name="reason" rows="5" required minlength="10" maxlength="4000"></textarea>'))}<p class="formhint">${T('Фото и документы можно добавить после открытия.')}</p><button class="btn primary" type="submit">${T('Открыть')}</button></form>`));
form('dispute-new', async (d, f) => { const r = await post(`/jobs/${f.dataset.id}/disputes`, { kind: f.dataset.kind, reason: d.reason }); closeModal(); go(`dispute/${r.id}`); });

async function reviewBox(j) {
  if ((j.reviews || []).some((r) => r.author_company_id === state.company)) return h`<section class="box"><p class="muted">${icon('star')}${T('Отзыв по этой сделке уже оставлен.')}</p></section>`;
  const client = j.side === 'client';
  const starField = (name, label) => h`<fieldset class="starfield"><legend>${label}</legend><div class="stars-input">${[1, 2, 3, 4, 5].map((n) => h`<label><input type="radio" name="${name}" value="${n}" required><span>★</span><span class="sr-only">${n}</span></label>`)}</div></fieldset>`;
  return h`<section class="box"><h2>${T('Оставить отзыв')}</h2><form data-form="review" class="stack" data-id="${j.id}">
    ${client ? h`${starField('quality', T('Качество'))}${starField('timeliness', T('Соблюдение сроков'))}` : starField('paymentReliability', T('Надёжность оплаты'))}
    ${starField('communication', T('Коммуникация'))}
    ${field(T('Отзыв'), raw('<textarea name="text" rows="4" required minlength="10" maxlength="2000"></textarea>'))}
    ${client ? h`<label class="btn softbtn">${icon('camera')}${T('Фото')}<input type="file" name="photos" accept="image/*" multiple hidden></label>` : ''}
    <p class="formhint">${T('Отзывы публикуются по правилам модерации. Пишите о работе, без персональных данных.')} <a href="#/legal/reviewregels">${T('Правила отзывов')}</a></p>
    <button class="btn primary" type="submit">${T('Опубликовать отзыв')}</button></form></section>`;
}
form('review', async (d, f) => {
  const photoIds = [];
  for (const file of d.photos || []) photoIds.push((await upload('/reviews/photos', file)).id);
  const b = { communication: Number(d.communication), text: d.text, photoIds };
  for (const k of ['quality', 'timeliness', 'paymentReliability']) if (d[k]) b[k] = Number(d[k]);
  await post(`/jobs/${f.dataset.id}/reviews`, b);
  toast(T('Отзыв опубликован')); go(`job/${f.dataset.id}`);
});

const history = (j) => (j.events?.length ? h`<section class="box"><details class="history"><summary>${T('История объекта')} (${j.events.length})</summary>${j.events.map((e) => h`<p><small>${fmtDateTime(e.created_at)}</small> · ${e.actor || ''} · ${e.to_status ? T(STATUS_RU[e.to_status] || e.to_status) : T(EVENT[e.kind] || e.kind)}${e.note ? ` · ${e.note}` : ''}</p>`)}</details></section>` : '');
const EVENT = { created: 'Создан', offer: 'Новое предложение', offer_withdrawn: 'Предложение отозвано', rescheduled: 'Сроки изменены', change_order: 'Доп. работы', report: 'Отчёт', cancelled_by_agreement: 'Отменено по соглашению' };
export { $$, empty };
