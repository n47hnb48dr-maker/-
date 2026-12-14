// Company: registration in 3 steps (as in the prototype), profile, verification documents,
// staff and rights, portfolio and verified experience, payment account, plan; public profile;
// finance (payments, refunds, invoices, exports, tax overview).
import { T } from '../i18n.js';
import { h, raw, route, action, form, change, get, post, patch, del, upload, state, icon, money, fmtDate, fmtDateTime, modal, closeModal, field, opt, checked, keyrow, go, toast, can, today, docUrl, loadMe, setCompany, confirmBox, esc, empty, $ } from '../core.js';
import { verifyBadge, stars, catName, years, PAY_KIND, PAY_STATUS, VERIFY } from '../ui.js';

const LEGAL_FORMS = ['Eenmanszaak', 'BV', 'VOF', 'Maatschap', 'CV', 'NV', 'Coöperatie', 'Stichting', 'Other'];
const CHECK_NAME = { kvk: 'Регистрация в KVK', legal_name: 'Юридическое название', legal_form: 'Правовая форма', btw: 'BTW-id', address: 'Адрес', representative: 'Право представительства', bank: 'Банковский счёт (через платёжного провайдера)', avb: 'Страхование ответственности (AVB)', vca: 'Сертификат VCA', certificate: 'Сертификат', permit: 'Разрешение' };
const MODES = { client: 'Нанимаю маляров', contractor: 'Ищу работу', both: 'И то и другое' };

// ── Registration (3 steps) ──
let draft = {};
const steps = (n) => h`<div class="stepbar">${[1, 2, 3].map((i) => h`<i class="${i <= n ? 'done' : ''}"></i>`)}</div><p class="stepnum">${T('Шаг')} ${n} / 3</p>`;
route('company-new', (step = '1') => {
  const n = Number(step) || 1;
  const d = draft;
  const inp = (name, extra = '') => raw(`<input name="${name}" ${extra} value="${esc(d[name] || '')}">`);
  const body = n === 1 ? h`
      ${field(T('Торговое название'), inp('tradeName', 'required minlength="2" maxlength="80"'))}
      ${field(T('Юридическое название'), inp('legalName', 'maxlength="110"'), T('Если отличается от торгового'))}
      <div class="grid">${field(T('Правовая форма'), h`<select name="legalForm" required>${LEGAL_FORMS.map((f) => opt(f, f === 'Other' ? T('Другая форма') : f, d.legalForm || 'Eenmanszaak'))}</select>`)}
      ${field(T('Номер KVK'), inp('kvk', 'required pattern="[0-9]{8}" inputmode="numeric" maxlength="8"'), T('8 цифр'))}</div>
      <div class="grid">${field(T('BTW-id'), inp('btwId', 'pattern="NL[0-9]{9}B[0-9]{2}" placeholder="NL123456789B01"'), T('NL, 9 цифр, B и 2 цифры'))}${field(T('Дата основания'), raw(`<input type="date" name="founded" max="${today()}" value="${esc(d.founded || '')}">`))}</div>`
    : n === 2 ? h`
      <div class="grid">${field(T('Улица и дом'), inp('street', 'required autocomplete="address-line1"'))}${field(T('Индекс'), inp('postcode', 'required pattern="[1-9][0-9]{3} ?[A-Za-z]{2}" maxlength="7" autocomplete="postal-code"'))}${field(T('Город'), inp('city', 'required autocomplete="address-level2"'))}</div>
      ${field(T('Публичный e-mail для заказов'), raw(`<input type="email" name="publicContactEmail" value="${esc(d.publicContactEmail || '')}">`), T('Необязательно. Будет виден в профиле компании.'))}
      <label class="check"><input type="checkbox" name="isRepresentative" ${checked(d.isRepresentative ?? true)}> ${T('Я уполномочен представлять компанию (владелец или указан в KVK)')}</label>
      <p class="formhint">${T('Адрес и номер KVK не показываются другим пользователям. В профиле видны только город и проверенные отметки.')}</p>`
      : h`
      <fieldset><legend>${T('Как будете работать')}</legend><div class="checks">${Object.entries(MODES).map(([k, v]) => h`<label class="check"><input type="radio" name="mode" value="${k}" ${checked((d.mode || 'both') === k)}> ${T(v)}</label>`)}</div></fieldset>
      <p class="label">${T('Какие работы выполняете?')}</p>
      <div class="checks">${(state.meta?.categories || []).map((c) => h`<label class="check"><input type="checkbox" name="specialties" data-list value="${c.code}" ${checked((d.specialties || []).includes(c.code))}> ${catName(state.meta, c.code)}</label>`)}</div>
      <div class="grid">${field(T('В профессии с'), raw(`<input type="number" name="sinceYear" min="1950" max="${new Date().getFullYear()}" value="${esc(d.sinceYear || '')}">`))}${field(T('Радиус выезда, км'), raw(`<input type="number" name="travelRadiusKm" min="1" max="400" value="${esc(d.travelRadiusKm || 50)}">`))}${field(T('Маляров в бригаде'), raw(`<input type="number" name="crewSize" min="1" max="999" value="${esc(d.crewSize || 2)}">`))}</div>
      ${field(T('О себе или компании'), raw(`<textarea name="bio" rows="3" maxlength="900">${esc(d.bio || '')}</textarea>`))}
      <p class="formhint">${T('Вы работаете как самостоятельный предприниматель: сами устанавливаете цены, выбираете объекты и организуете работу. Davylen — посредник между компаниями, а не агентство по найму персонала.')}</p>`;
  return h`<section class="authpage"><div class="authcard box wide"><h1>${T('Профиль компании')}</h1>${steps(n)}
    <form data-form="company-step" data-step="${n}" class="stack">${body}<div class="actions">${n > 1 ? h`<a class="btn" href="#/company-new/${n - 1}">${T('Назад')}</a>` : ''}<button class="btn primary" type="submit">${n < 3 ? T('Далее') : T('Создать профиль')}</button></div></form></div></section>`;
});
form('company-step', async (d, f) => {
  draft = { ...draft, ...d };
  const n = Number(f.dataset.step);
  if (n < 3) { go(`company-new/${n + 1}`); return; }
  const b = { ...draft };
  for (const k of ['sinceYear', 'travelRadiusKm', 'crewSize']) b[k] = b[k] ? Number(b[k]) : undefined;
  for (const k of Object.keys(b)) if (b[k] === '') delete b[k];
  const co = await post('/companies', b);
  draft = {};
  setCompany(co.id);
  await loadMe(); setCompany(co.id);
  toast(T('Профиль компании создан'));
  location.hash = '#/company'; location.reload();
});

// ── Own company ──
route('company', async (tab = 'profile') => {
  if (!state.company) { go('company-new'); return undefined; }
  const co = await get(`/companies/${state.company}`);
  const tabs = [['profile', 'Профиль'], ['verification', 'Проверка'], ['members', 'Сотрудники'], ['portfolio', 'Портфолио и опыт'], ['payments', 'Платежи и тариф']];
  let body;
  if (tab === 'verification') body = verification(co);
  else if (tab === 'members') body = await members(co);
  else if (tab === 'portfolio') body = portfolio(co);
  else if (tab === 'payments') body = await payments(co);
  else body = profile(co);
  return h`<div class="intro"><div><h1>${co.trade_name}</h1><p>${verifyBadge(co.verification_status)} · ${co.city} · <a href="#/company-public/${co.id}">${T('Как видят другие')}</a></p></div></div>
    <div class="tabs pagetabs" role="tablist">${tabs.map(([k, t]) => h`<a role="tab" class="${k === tab ? 'sel' : ''}" href="#/company/${k}">${T(t)}</a>`)}</div>${body}`;
});

function profile(co) {
  const ro = can('company') ? '' : 'disabled';
  const inp = (name, val, extra = '') => raw(`<input name="${name}" ${extra} ${ro} value="${esc(val ?? '')}">`);
  return h`<section class="box"><form data-form="company-save" class="stack">
    <div class="grid">${field(T('Торговое название'), inp('tradeName', co.trade_name, 'required'))}${field(T('Юридическое название'), inp('legalName', co.legal_name))}
    ${field(T('Правовая форма'), h`<select name="legalForm" ${raw(ro)}>${LEGAL_FORMS.map((f) => opt(f, f, co.legal_form))}</select>`)}${field(T('Номер KVK'), inp('kvk', co.kvk, 'pattern="[0-9]{8}"'))}${field(T('BTW-id'), inp('btwId', co.btw_id))}</div>
    <div class="grid">${field(T('Улица и дом'), inp('street', co.street))}${field(T('Индекс'), inp('postcode', co.postcode))}${field(T('Город'), inp('city', co.city))}</div>
    ${field(T('Режим'), h`<select name="mode" ${raw(ro)}>${Object.entries(MODES).map(([k, v]) => opt(k, T(v), co.mode))}</select>`)}
    <div class="checks">${(state.meta?.categories || []).map((c) => h`<label class="check"><input type="checkbox" name="specialties" data-list value="${c.code}" ${checked((co.specialties || []).includes(c.code))} ${raw(ro)}> ${catName(state.meta, c.code)}</label>`)}</div>
    <div class="grid">${field(T('В профессии с'), inp('sinceYear', co.since_year, 'type="number"'))}${field(T('Радиус выезда, км'), inp('travelRadiusKm', co.travel_radius_km, 'type="number" min="1" max="400"'))}${field(T('Публичный e-mail для заказов'), inp('publicContactEmail', co.public_contact_email, 'type="email"'))}</div>
    ${field(T('О себе или компании'), raw(`<textarea name="bio" rows="3" maxlength="900" ${ro}>${esc(co.bio || '')}</textarea>`))}
    <p class="formhint">${T('Изменение KVK, названия, формы, BTW-id или адреса снова отправит соответствующие данные на проверку.')}</p>
    ${can('company') ? h`<button class="btn primary" type="submit">${T('Сохранить')}</button>` : ''}</form></section>`;
}
form('company-save', async (d) => {
  const b = { ...d };
  for (const k of ['sinceYear', 'travelRadiusKm']) b[k] = b[k] ? Number(b[k]) : undefined;
  for (const k of Object.keys(b)) if (b[k] === '') delete b[k];
  await patch(`/companies/${state.company}`, b);
  toast(T('Сохранено')); go('company/profile');
});

function verification(co) {
  const expiring = (c) => c.valid_until && c.valid_until < new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  return h`<section class="box"><h2>${T('Проверка компании')} ${verifyBadge(co.verification_status)}</h2>
    <p>${T('Компания получает статус «Проверено», когда все обязательные пункты подтверждены модератором или официальным источником. Документы видят только ваша компания и модераторы платформы.')}</p>
    ${state.meta?.integrations?.kvk ? h`<button class="btn" data-act="verify-auto">${icon('shield')}${T('Проверить в реестре KVK и VIES')}</button>` : h`<p class="muted small">${T('Автоматическая проверка KVK ещё не подключена: данные проверяет модератор по документам.')}</p>`}
    <div class="checks-table">${co.checks.map((c) => h`<div class="orderrow"><span class="grow"><strong>${T(CHECK_NAME[c.kind] || c.kind)}${c.label && !CHECK_NAME[c.label] ? ` · ${c.label}` : ''}</strong>
      <small>${T(VERIFY[c.status] || c.status)}${c.valid_until ? ` · ${T('действует до')} ${fmtDate(c.valid_until)}` : ''}${c.note ? ` · ${c.note}` : ''}</small>${expiring(c) ? h`<small class="warn">${T('Срок действия скоро истекает — загрузите новый документ')}</small>` : ''}</span>
      ${verifyBadge(c.status)}</div>`)}</div></section>
    ${can('company') ? h`<section class="box"><h2>${T('Загрузить документ')}</h2><form data-form="verify-doc" class="stack">
      ${field(T('Что подтверждает документ'), h`<select name="kinds">${['kvk', 'address', 'representative', 'avb', 'vca', 'certificate', 'permit'].map((k) => opt(k, T(CHECK_NAME[k])))}</select>`)}
      <div class="grid">${field(T('Действует до'), raw(`<input type="date" name="validUntil" min="${today()}">`), T('Обязательно для AVB и VCA'))}${field(T('Название (для сертификатов)'), raw('<input name="label" maxlength="80">'))}</div>
      ${field(T('Файл (PDF, JPG, PNG)'), raw('<input type="file" name="file" accept="application/pdf,image/jpeg,image/png,image/webp" required>'))}
      <p class="formhint">${T('Не загружайте копии удостоверений личности и документы с BSN — они не нужны для проверки.')}</p>
      <button class="btn primary" type="submit">${T('Отправить на проверку')}</button></form></section>` : ''}`;
}
action('verify-auto', async () => { await post('/verification/auto'); toast(T('Проверка выполнена')); go('company/verification'); });
form('verify-doc', async (d) => {
  await upload('/verification/documents', d.file[0], { kinds: d.kinds, validUntil: d.validUntil, label: d.label });
  toast(T('Документ отправлен на проверку')); go('company/verification');
});

async function members(co) {
  const m = await get(`/companies/${co.id}/members`);
  const PERM = { jobs: 'Объекты', offers: 'Сметы', sign: 'Подпись договоров', crews: 'Бригады и выполнение', finance: 'Финансы', chat: 'Чат', members: 'Сотрудники', company: 'Данные компании' };
  const ROLE = { owner: 'Владелец', manager: 'Менеджер', member: 'Сотрудник' };
  return h`<section class="box"><h2>${T('Сотрудники')}</h2><p class="formhint">${T('Одна компания может управлять несколькими бригадами. Сотрудники получают только выданные права.')}</p>
    ${m.members.map((u) => h`<div class="orderrow"><span class="grow"><strong>${u.name}</strong><small>${u.email} · ${T(ROLE[u.role])}${u.is_representative ? ` · ${T('представитель')}` : ''}</small><small>${(u.permissions || []).map((p) => T(PERM[p] || p)).join(', ')}</small></span>
      ${can('members') && u.role !== 'owner' ? h`<button class="btn" data-act="member-edit" data-id="${u.id}" data-role="${u.role}" data-perms="${(u.permissions || []).join(',')}">${T('Права')}</button><button class="btn danger" data-act="member-remove" data-id="${u.id}">${T('Удалить')}</button>` : ''}</div>`)}
    ${m.invites.length ? h`<h3>${T('Отправленные приглашения')}</h3>${m.invites.map((i) => h`<p>${i.email} · ${T(ROLE[i.role])} · ${T('до')} ${fmtDate(i.expires_at)}</p>`)}` : ''}
    ${can('members') ? h`<form data-form="invite" class="stack"><h3>${T('Пригласить сотрудника')}</h3><div class="grid">${field(T('E-mail'), raw('<input type="email" name="email" required>'))}${field(T('Роль'), h`<select name="role">${opt('member', T('Сотрудник'))}${opt('manager', T('Менеджер'))}</select>`)}</div>
      <div class="checks">${Object.entries(PERM).map(([k, v]) => h`<label class="check"><input type="checkbox" name="permissions" data-list value="${k}" ${checked(k === 'chat')}> ${T(v)}</label>`)}</div><button class="btn primary" type="submit">${T('Отправить приглашение')}</button></form>` : ''}</section>`;
}
form('invite', async (d) => { await post(`/companies/${state.company}/invites`, d); toast(T('Приглашение отправлено')); go('company/members'); });
action('member-remove', async (el) => { if (!await confirmBox(T('Удалить сотрудника?'), T('Сотрудник потеряет доступ к компании.'), { danger: true, ok: T('Удалить') })) return; await del(`/companies/${state.company}/members/${el.dataset.id}`); go('company/members'); });
action('member-edit', (el) => {
  const PERM = ['jobs', 'offers', 'sign', 'crews', 'finance', 'chat', 'members', 'company'];
  const has = el.dataset.perms.split(',');
  modal(T('Права сотрудника'), h`<form data-form="member-perms" class="stack" data-id="${el.dataset.id}">${field(T('Роль'), h`<select name="role">${opt('member', T('Сотрудник'), el.dataset.role)}${opt('manager', T('Менеджер'), el.dataset.role)}</select>`)}
    <div class="checks">${PERM.map((p) => h`<label class="check"><input type="checkbox" name="permissions" data-list value="${p}" ${checked(has.includes(p))}> ${p}</label>`)}</div><button class="btn primary" type="submit">${T('Сохранить')}</button></form>`);
});
form('member-perms', async (d, f) => { await patch(`/companies/${state.company}/members/${f.dataset.id}`, d); closeModal(); go('company/members'); });

function portfolio(co) {
  const p = co.public;
  return h`<section class="box"><div class="sectionhead"><h2>${T('Портфолио')}</h2>${can('company') ? h`<label class="btn softbtn">${icon('camera')}${T('Добавить фото')}<input type="file" hidden multiple accept="image/*" data-change="portfolio-add"></label>` : ''}</div>
    ${p.portfolio.length ? h`<div class="gallery">${p.portfolio.map((id) => h`<figure><img src="${docUrl(id)}" alt="" loading="lazy">${can('company') ? h`<button class="linkbtn" data-act="portfolio-del" data-id="${id}">${T('Удалить')}</button>` : ''}</figure>`)}</div>` : h`<p class="muted">${T('Добавьте фото выполненных работ (без людей и номеров домов).')}</p>`}</section>
    <section class="box"><h2>${T('Опыт работы · CV')}</h2>
      ${p.experience.map((e) => h`<div class="cvrow"><strong>${e.partner}</strong> · ${e.start_month} – ${e.end_month || T('по настоящее время')}<p>${e.work}</p>${e.status === 'verified' ? h`<span class="verified">${icon('check')}${e.job_id ? T('Подтверждено сделкой на Davylen') : T('Подтверждено')}</span>` : h`<small>${T(VERIFY[e.status] || e.status)}</small>${can('company') && !e.job_id && e.status !== 'pending' ? h` <label class="linkbtn">${T('Загрузить подтверждение (счёт)')}<input type="file" hidden accept="application/pdf,image/*" data-change="exp-proof" data-id="${e.id}"></label>` : ''}`}</div>`)}
      ${can('company') ? h`<form data-form="exp-add" class="stack"><h3>${T('Добавить проект')}</h3><div class="grid">${field(T('Компания-партнёр'), raw('<input name="partner" required minlength="2">'))}${field(T('Начало (месяц)'), raw('<input type="month" name="startMonth" required>'))}${field(T('Окончание (месяц)'), raw('<input type="month" name="endMonth">'), T('Для текущего проекта оставьте окончание пустым.'))}</div>${field(T('Что делали'), raw('<textarea name="work" rows="2" required maxlength="500"></textarea>'))}<button class="btn" type="submit">${T('Добавить')}</button></form>` : ''}</section>`;
}
change('portfolio-add', async (el) => { for (const f of el.files) await upload(`/companies/${state.company}/portfolio`, f); toast(T('Фото добавлены')); go('company/portfolio'); });
action('portfolio-del', async (el) => { await del(`/companies/${state.company}/portfolio/${el.dataset.id}`); go('company/portfolio'); });
form('exp-add', async (d) => { await post(`/companies/${state.company}/experience`, { ...d, endMonth: d.endMonth || '' }); toast(T('Проект добавлен')); go('company/portfolio'); });
change('exp-proof', async (el) => { await upload(`/experience/${el.dataset.id}/proof`, el.files[0]); toast(T('Документ отправлен на проверку')); go('company/portfolio'); });

async function payments(co) {
  const [st, plans] = await Promise.all([get('/payments/status'), get('/plans')]);
  return h`<section class="box"><h2>${T('Приём платежей')}</h2>
    ${!st.providerConfigured ? h`<p class="warnbox">${T('Платёжный провайдер ещё не подключён администратором платформы. Оплата сделок недоступна.')}</p>`
      : st.connected ? h`<p class="good">${icon('check')}${T('Счёт Mollie подключён.')} ${st.payoutsEnabled ? T('Выплаты включены.') : T('Mollie ещё проверяет ваш счёт — выплаты пока недоступны.')}</p>`
        : h`<p>${T('Чтобы получать оплату от заказчиков, подключите собственный счёт Mollie. Деньги поступают напрямую на ваш счёт; комиссия платформы удерживается автоматически.')}</p>${can('finance') ? h`<button class="btn primary" data-act="mollie-connect">${T('Подключить Mollie')}</button>` : ''}`}
    ${st.testmode ? h`<p class="note">${T('Тестовый режим провайдера: реальные деньги не переводятся.')}</p>` : ''}</section>
    <section class="box"><h2>${T('Тариф')}</h2><p>${T('Текущий тариф')}: <strong>${co.plan_name || 'Free'}</strong> · ${T('комиссия для новых сделок')}: <strong>${co.fee_pct}%</strong></p>
      <div class="plans">${plans.map((p) => h`<div class="plan ${p.code === co.plan_code ? 'sel' : ''}"><h3>${p.name}</h3><p class="big">${p.price_month_cents ? `${money(p.price_month_cents, { decimals: false })} / ${T('мес.')}` : T('Бесплатно')}</p>
        <small>${T('Комиссия')}: ${p.fee_pct ?? state.meta?.defaultFeePct}% · ${T('бригад')}: ${p.max_crews || '∞'} · ${T('сотрудников')}: ${p.max_members || '∞'}</small>${p.price_month_cents ? h`<small>${T('без НДС')}</small>` : ''}
        ${can('finance') && p.code !== co.plan_code ? h`<button class="btn" data-act="plan-choose" data-code="${p.code}">${T('Выбрать')}</button>` : ''}</div>`)}</div>
      ${can('finance') ? h`<form data-form="promo" class="row"><input name="code" placeholder="${T('Промокод')}" aria-label="${T('Промокод')}" required><button class="btn" type="submit">${T('Применить')}</button></form>` : ''}
      <p class="formhint">${T('Комиссия показывается обеим сторонам до подтверждения и фиксируется в договоре. Изменения тарифа действуют только для новых сделок.')}</p></section>`;
}
action('mollie-connect', async () => { const r = await post('/payments/connect'); location.href = r.url; });
action('plan-choose', async (el) => {
  const r = await post('/subscriptions', { planCode: el.dataset.code });
  if (r.checkoutUrl) location.href = r.checkoutUrl; else { toast(T('Тариф изменён')); go('company/payments'); }
});
form('promo', async (d) => { const r = await post(`/companies/${state.company}/promo`, d); toast(T('Промокод применён: скидка {p}% на комиссию', { p: r.discountPct })); go('company/payments'); });
route('payments', (sub) => { toast(sub === 'connected' ? T('Счёт Mollie подключён') : T('Подключение Mollie не завершено')); go('company/payments'); return undefined; });
route('subscription', () => { toast(T('Статус подписки обновится после подтверждения платежа провайдером.')); go('company/payments'); return undefined; });

// ── Public profile ──
route('company-public', async (id) => {
  const p = await get(`/companies/${id}/public`);
  const r = p.ratings || {};
  return h`<div class="profile-banner box"><div class="profile-info"><span class="avatar initials big">${p.trade_name.slice(0, 2).toUpperCase()}</span><div><h1>${p.trade_name}</h1>
    <p>${p.legal_form || ''} · ${icon('pin')}${p.city} · ${verifyBadge(p.verification_status)}</p><p>${years(p.since_year)}${p.travel_radius_km ? ` · ${T('выезд до')} ${p.travel_radius_km} km` : ''}</p></div></div>
    ${state.user && state.company !== id ? h`<button class="btn" data-act="chat-report-company" data-id="${id}">${icon('flag')}${T('Пожаловаться')}</button>` : ''}</div>
  <div class="jobgrid"><div class="stack">
    ${p.bio ? h`<section class="box"><p class="pre">${p.bio}</p></section>` : ''}
    <section class="box"><h2>${T('Проверенные данные')}</h2>${p.badges.length ? p.badges.map((b) => h`<span class="chip">${icon('shield')}${T(CHECK_NAME[b.kind] || b.kind)}${b.public_summary ? ` · ${b.public_summary}` : ''}${b.valid_until ? ` · ${T('до')} ${fmtDate(b.valid_until)}` : ''}</span>`) : h`<p class="muted">${T('Пока нет подтверждённых данных.')}</p>`}
      <p class="formhint">${T('Конфиденциальные документы не публикуются: показываются только отметки о проверке.')}</p></section>
    ${p.portfolio.length ? h`<section class="box"><h2>${T('Портфолио')}</h2><div class="gallery">${p.portfolio.map((d) => h`<img src="${docUrl(d)}" alt="" loading="lazy">`)}</div></section>` : ''}
    <section class="box"><h2>${T('Опыт работы · CV')}</h2>${p.experience.filter((e) => e.status === 'verified').map((e) => h`<div class="cvrow"><strong>${e.partner}</strong> · ${e.start_month} – ${e.end_month || T('по настоящее время')}<p>${e.work}</p><span class="verified">${icon('check')}${e.job_id ? T('Подтверждено сделкой на Davylen') : T('Подтверждено')}</span></div>`)}</section>
  </div><div class="stack">
    <section class="box scoreCard"><h2>${T('Рейтинг')}</h2>${stars(r.overall, r.n)}
      ${keyrow(T('Качество'), r.quality ?? '—')}${keyrow(T('Сроки'), r.timeliness ?? '—')}${keyrow(T('Коммуникация'), r.communication ?? '—')}${keyrow(T('Надёжность оплаты'), r.payment_reliability ?? '—')}
      ${keyrow(T('Выполнено работ на Davylen'), p.stats.completed_as_contractor)}${keyrow(T('Заказано работ на Davylen'), p.stats.completed_as_client)}
      ${keyrow(T('Бригад'), p.crews.length)}${keyrow(T('Маляров'), p.crews.reduce((a, c) => a + c.size, 0))}</section>
    <section class="box"><h2>${T('Отзывы')}</h2>${p.reviews.length ? p.reviews.map((rv) => h`<div class="reviewline"><p>${stars(rv.overall)} · <strong>${rv.author_name}</strong> · <small>${rv.job_title} · ${fmtDate(rv.created_at)}</small></p><p class="pre">${rv.text}</p>
      ${(rv.photo_ids || []).length ? h`<div class="gallery small">${rv.photo_ids.map((pid) => h`<img src="${docUrl(pid)}" alt="" loading="lazy">`)}</div>` : ''}
      ${rv.reply_text ? h`<p class="reviewcomment"><strong>${T('Ответ компании')}:</strong> ${rv.reply_text}</p>` : state.company === id ? h`<button class="linkbtn" data-act="review-reply" data-id="${rv.id}">${T('Ответить')}</button> <button class="linkbtn" data-act="review-appeal" data-id="${rv.id}">${T('Оспорить')}</button>` : ''}
      ${state.user && state.company !== id ? h`<button class="linkbtn" data-act="report-review" data-id="${rv.id}">${T('Пожаловаться')}</button>` : ''}</div>`) : h`<p class="muted">${T('Нет отзывов')}</p>`}
      <p class="formhint">${T('Отзывы могут оставлять только участники завершённых и оплаченных сделок.')} <a href="#/legal/reviewregels">${T('Правила отзывов')}</a></p></section>
  </div></div>`;
});
action('review-reply', (el) => modal(T('Ответ на отзыв'), h`<form data-form="review-reply" class="stack" data-id="${el.dataset.id}">${field(T('Ответ'), raw('<textarea name="text" rows="3" required minlength="2" maxlength="2000"></textarea>'))}<button class="btn primary" type="submit">${T('Опубликовать ответ')}</button></form>`));
form('review-reply', async (d, f) => { await post(`/reviews/${f.dataset.id}/reply`, d); closeModal(); toast(T('Ответ опубликован')); go(`company-public/${state.company}`); });
action('review-appeal', (el) => modal(T('Оспорить отзыв'), h`<form data-form="review-appeal" class="stack" data-id="${el.dataset.id}">${field(T('Почему отзыв нарушает правила?'), raw('<textarea name="reason" rows="4" required minlength="10" maxlength="2000"></textarea>'))}<button class="btn primary" type="submit">${T('Отправить модератору')}</button></form>`));
form('review-appeal', async (d, f) => { await post(`/reviews/${f.dataset.id}/appeal`, d); closeModal(); toast(T('Апелляция отправлена модератору')); });
action('report-review', (el) => reportModal('review', el.dataset.id));
action('chat-report-company', (el) => reportModal('company', el.dataset.id));
export function reportModal(type, id) {
  modal(T('Пожаловаться'), h`<form data-form="report-abuse" class="stack" data-type="${type}" data-id="${id}">${field(T('Причина'), h`<select name="reason">${opt('fraud', T('Мошенничество'))}${opt('spam', T('Спам'))}${opt('abuse', T('Оскорбления'))}${opt('illegal', T('Незаконный контент'))}${opt('other', T('Другое'))}</select>`)}${field(T('Комментарий'), raw('<textarea name="text" rows="3" maxlength="2000"></textarea>'))}<button class="btn primary" type="submit">${T('Отправить жалобу')}</button></form>`);
}

// ── Finance ──
route('finance', async () => {
  if (!can('finance')) return empty(T('Нет доступа к финансам компании.'));
  const y = new Date().getFullYear();
  const [pays, refunds, invoices, tax] = await Promise.all([get('/payments'), get('/refunds'), get('/invoices'), get(`/reports/tax?from=${y}-01-01&to=${y}-12-31`)]);
  const INV = { work: 'Счёт за работы', platform_fee: 'Счёт за комиссию платформы', subscription: 'Подписка', credit_note: 'Кредит-нота' };
  return h`<div class="intro"><div><h1>${T('Платежи и счета')}</h1><p>${T('История платежей, возвраты, счета и экспорт для бухгалтерии')}</p></div>
    <div class="row"><a class="btn" href="/api/exports/transactions.csv?from=${y}-01-01&to=${y}-12-31">${icon('download')}CSV</a><a class="btn" href="/api/exports/transactions.pdf?from=${y}-01-01&to=${y}-12-31" target="_blank">${icon('download')}PDF</a></div></div>
  <section class="box"><h2>${T('Платежи')}</h2>${pays.length ? h`<div class="tablewrap"><table><thead><tr><th>${T('Дата')}</th><th>${T('Объект')}</th><th>${T('Тип')}</th><th>${T('Сумма')}</th><th>${T('Комиссия')}</th><th>${T('Статус')}</th></tr></thead><tbody>
    ${pays.map((p) => h`<tr><td>${fmtDate(p.paid_at || p.created_at)}</td><td><a href="#/job/${p.job_id}">${p.number}</a></td><td>${T(PAY_KIND[p.kind] || p.kind)} · ${p.direction === 'incoming' ? T('входящий') : T('исходящий')}</td><td>${money(p.amount_cents)}</td><td>${p.direction === 'incoming' ? money(p.fee_cents) : '—'}</td><td>${T(PAY_STATUS[p.status] || p.status)}${p.provider_mode === 'test' ? ' · test' : ''}</td></tr>`)}</tbody></table></div>` : h`<p class="muted">${T('Платежей пока нет.')}</p>`}</section>
  ${refunds.length ? h`<section class="box"><h2>${T('Возвраты')}</h2>${refunds.map((r) => h`<p>${fmtDateTime(r.created_at)} · ${r.number} · ${money(r.amount_cents)} · ${r.status} · ${r.reason}</p>`)}</section>` : ''}
  <section class="box"><h2>${T('Счета')}</h2>${invoices.length ? h`<div class="tablewrap"><table><thead><tr><th>${T('Номер')}</th><th>${T('Дата')}</th><th>${T('Тип')}</th><th>${T('Без НДС')}</th><th>${T('НДС')}</th><th>${T('Итого')}</th><th></th></tr></thead><tbody>
    ${invoices.map((i) => h`<tr><td>${i.number}</td><td>${fmtDate(i.issued_at)}</td><td>${T(INV[i.kind] || i.kind)}${i.reverse_charge ? ' · btw verlegd' : ''}</td><td>${money(i.net_cents)}</td><td>${money(i.vat_cents)}</td><td>${money(i.gross_cents)}</td><td><a href="/api/invoices/${i.id}/pdf" target="_blank" rel="noopener">PDF</a></td></tr>`)}</tbody></table></div>` : h`<p class="muted">${T('Счетов пока нет.')}</p>`}</section>
  <section class="box"><h2>${T('Обзор НДС')} ${y}</h2><div class="grid">${['issued', 'received'].map((k) => h`<div><h3>${k === 'issued' ? T('Выставленные') : T('Полученные')}</h3>${tax[k].length ? tax[k].map((r) => h`<p>${T(INV[r.kind] || r.kind)} · ${r.tax_code}${r.reverse_charge ? ' (verlegd)' : ''}: ${money(r.net)} + ${money(r.vat)} ${T('НДС')}</p>`) : h`<p class="muted">—</p>`}</div>`)}</div>
    <p class="formhint">${T('Обзор помогает бухгалтеру, но не является налоговой декларацией. Применение ставок 9%/21% и переноса НДС должен проверить ваш бухгалтер.')}</p></section>`;
});
export { $ };
