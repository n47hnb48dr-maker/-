// Interactive map of the Netherlands (Leaflet + PDOK tiles): jobs and contractors, address/postcode
// search, distance filter, contractor travel radius, clustering, filters. Public points are approximate
// (≈1 km); exact addresses are only shown to deal participants on the job page.
import { T } from '../i18n.js';
import { h, raw, route, action, form, change, get, state, icon, money, fmtRange, modal, closeModal, field, opt, $, isContractor, go, esc, today } from '../core.js';
import { tag, legend, statusColor, catName, verifyBadge, stars, LOCATION, SECTOR } from '../ui.js';

const NL = { center: [52.15, 5.3], zoom: 7.4 };
const RADII = [0, 10, 25, 50, 100, 200];
const view = { mode: 'jobs', center: null, place: '', radius: 50, mine: false, filters: {}, items: [], selected: null };
let map, cluster, circle, centerMarker;

route('map', async () => {
  const isJobs = view.mode === 'jobs';
  const f = view.filters;
  const active = Object.values(f).some((v) => v !== '' && v != null && v !== false);
  const html = h`
  <div class="intro hero"><div><span class="country"><i class="flag"></i> ${T('Нидерланды')}</span>
    <h1>${isJobs ? T('Карта объектов') : T('Карта исполнителей')}</h1>
    <p>${isJobs ? T('Найдите малярные работы в своём регионе') : T('Бригады и специалисты в вашем регионе')}</p></div>
    ${state.user ? h`<a class="btn primary" href="#/job-new">${icon('plus')}${T('Разместить объект')}</a>` : h`<a class="btn primary" href="#/register">${icon('plus')}${T('Разместить объект')}</a>`}
  </div>
  <div class="tools">
    <div class="tabs" role="tablist">${['jobs', 'contractors'].map((k) => h`<button role="tab" aria-selected="${view.mode === k}" class="${view.mode === k ? 'sel' : ''}" data-act="map-mode" data-mode="${k}">${icon(k === 'jobs' ? 'building' : 'users')}${k === 'jobs' ? T('Объекты') : T('Исполнители')}</button>`)}</div>
    <span class="vr"></span>
    <form data-form="map-search" class="searchbox" role="search">
      ${icon('pin')}<input name="q" value="${view.place}" placeholder="${T('Адрес, город или индекс')}" aria-label="${T('Адрес, город или индекс')}" autocomplete="off" list="geo-suggest">
      <button class="btn" type="submit">${T('Найти')}</button>
    </form>
    <label class="chip"><span class="sr-only">${T('Радиус')}</span><select data-change="map-radius" aria-label="${T('Радиус')}">${RADII.map((r) => opt(r, r ? `${r} km` : T('Любое расстояние'), view.radius))}</select></label>
    ${state.user && isContractor() && isJobs ? h`<label class="chip checkchip"><input type="checkbox" data-change="map-mine" ${view.mine ? raw('checked') : ''}> ${T('В моём радиусе выезда')}</label>` : ''}
    <button class="chip" data-act="map-filters">${icon('filter')}${T('Фильтры')}${active ? ' •' : ''}</button>
    ${view.center ? h`<button class="chip" data-act="map-clear">${icon('x')}${T('Сбросить')}</button>` : ''}
  </div>
  <div class="layout">
    <section class="map leaflet-host" aria-label="${T('Карта Нидерландов')}"><div id="leaflet"></div>${isJobs ? legend() : h`<div class="legend"><span style="--color:#7760d9"><i class="dot"></i>${T('Малярные бригады')}</span></div>`}</section>
    <aside class="side" aria-label="${isJobs ? T('Объекты на карте') : T('Исполнители')}"><div class="listhead"><h2>${isJobs ? T('Объекты на карте') : T('Исполнители')}</h2><span class="count" id="count">…</span></div><div id="list"></div></aside>
  </div>
  <p class="muted small">${T('На карте показано примерное расположение (около 1 км). Точный адрес видят только участники сделки после подтверждения договора.')}</p>`;
  $('#app').innerHTML = String(html);
  initMap();
  await load();
  return undefined;
});

function initMap() {
  if (typeof L === 'undefined') { $('#leaflet').innerHTML = String(h`<p class="box">${T('Карта недоступна')}</p>`); return; }
  const m = state.meta?.map || {};
  map = L.map('leaflet', { zoomSnap: 0.2, minZoom: 6, maxBounds: [[50.2, 2.0], [54.2, 8.2]] }).setView(view.center ? [view.center.lat, view.center.lng] : NL.center, view.center ? 10 : NL.zoom);
  L.tileLayer(m.tileUrl || 'https://service.pdok.nl/brt/achtergrondkaart/wmts/v2_0/standaard/EPSG:3857/{z}/{x}/{y}.png', { maxZoom: m.maxZoom || 19, attribution: esc(m.attribution || 'Kadaster') }).addTo(map);
  cluster = L.markerClusterGroup ? L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45 }) : L.layerGroup();
  map.addLayer(cluster);
  drawCenter();
}
function drawCenter() {
  if (!map) return;
  if (circle) { circle.remove(); circle = null; }
  if (centerMarker) { centerMarker.remove(); centerMarker = null; }
  if (!view.center) return;
  centerMarker = L.circleMarker([view.center.lat, view.center.lng], { radius: 7, color: '#6251d9', fillOpacity: 1 }).addTo(map);
  if (view.radius) { circle = L.circle([view.center.lat, view.center.lng], { radius: view.radius * 1000, color: '#6251d9', weight: 1, fillOpacity: 0.06 }).addTo(map); map.fitBounds(circle.getBounds(), { padding: [20, 20] }); }
  else map.setView([view.center.lat, view.center.lng], 10);
}

function pinIcon(color, svg) {
  return L.divIcon({ className: '', iconSize: [36, 38], iconAnchor: [18, 36], html: `<span class="pin" style="--color:${color}">${svg}</span>` });
}

async function load() {
  const q = new URLSearchParams();
  if (view.center) { q.set('lat', view.center.lat); q.set('lng', view.center.lng); if (view.radius) q.set('radius', view.radius); }
  for (const [k, v] of Object.entries(view.filters)) if (v !== '' && v != null && v !== false) q.set(k, v);
  let items;
  if (view.mode === 'jobs') {
    if (view.mine) q.set('withinMyRadius', 'true');
    items = await get(`/jobs?${q}`);
  } else {
    items = await get(`/contractors?${q}`);
  }
  view.items = items;
  $('#count').textContent = items.length;
  list(); markers();
}

function markers() {
  if (!map) return;
  cluster.clearLayers();
  const svg = String(icon(view.mode === 'jobs' ? 'roller' : 'users'));
  for (const it of view.items) {
    if (it.lat == null) continue;
    const mk = L.marker([it.lat, it.lng], { icon: pinIcon(view.mode === 'jobs' ? statusColor(it.status) : '#7760d9', svg), title: it.title || it.trade_name, keyboard: true });
    mk.on('click', () => select(it.id, true));
    mk.bindTooltip(esc(it.title || it.trade_name), { direction: 'top', offset: [0, -30] });
    it._marker = mk;
    cluster.addLayer(mk);
  }
}

function list() {
  const el = $('#list');
  if (!view.items.length) { el.innerHTML = String(h`<div class="box empty"><p class="muted">${view.mode === 'jobs' ? T('Нет объектов по этим условиям.') : T('Нет исполнителей по этим условиям.')}</p></div>`); return; }
  el.innerHTML = String(h`${view.mode === 'jobs' ? view.items.map(jobCard) : view.items.map(contractorCard)}`);
}
const jobCard = (j) => h`
  <article class="card ${view.selected === j.id ? 'selected' : ''}" data-id="${j.id}">
    <a class="cardlink" href="#/job/${j.id}" data-act="map-select" data-id="${j.id}">
      <div class="cover nocover" style="--color:${statusColor(j.status)}">${icon('roller')}${tag(j.status)}</div>
      <div class="cardbody">
        <span class="city">${icon('pin')}${j.city}${j.distance_km != null ? h` · ${Math.round(j.distance_km)} km` : ''}</span>
        <h3>${j.title}</h3>
        <div class="meta"><span>${icon('cal')}${fmtRange(j.start_date, j.end_date)}</span><span>${icon('users')}${j.people_needed || '—'}</span>${j.wall_area_m2 ? h`<span>${icon('area')}${Math.round(j.wall_area_m2 + (j.ceiling_area_m2 || 0))} m²</span>` : ''}</div>
        <div class="cardfoot"><span>${[j.category_code && catName(state.meta, j.category_code), LOCATION[j.location_type] && T(LOCATION[j.location_type])].filter(Boolean).join(' · ')}</span><strong>${j.budget_cents ? money(j.budget_cents, { decimals: false }) : T('Цена по смете')}</strong></div>
      </div>
    </a>
  </article>`;
const contractorCard = (c) => h`
  <article class="card" data-id="${c.id}">
    <a class="cardlink" href="#/company-public/${c.id}">
      <div class="cardbody">
        <span class="city">${icon('pin')}${c.city}${c.distance_km != null ? h` · ±${c.distance_km} km` : ''}</span>
        <h3>${c.trade_name}</h3>
        <div class="meta">${verifyBadge(c.verification_status)}<span>${icon('users')}${c.painters} ${T('маляров')}</span><span>${icon('target')}${T('выезд до')} ${c.travel_radius_km} km</span></div>
        <div class="cardfoot"><span>${(c.specialties || []).map((s) => catName(state.meta, s)).join(', ')}</span>${stars(c.rating, c.review_count)}</div>
      </div>
    </a>
  </article>`;

function select(id, scroll) {
  view.selected = id;
  document.querySelectorAll('#list .card').forEach((c) => c.classList.toggle('selected', c.dataset.id === id));
  const it = view.items.find((x) => x.id === id);
  if (scroll) document.querySelector(`#list .card[data-id="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  if (it?._marker && map) cluster.zoomToShowLayer ? cluster.zoomToShowLayer(it._marker, () => it._marker.openTooltip()) : map.setView(it._marker.getLatLng(), 11);
}
action('map-select', (el, ev) => {
  // On wide screens the first click highlights the pin; a second click opens the job.
  if (matchMedia('(min-width: 900px)').matches && view.selected !== el.dataset.id) { select(el.dataset.id, false); return; }
  go(`job/${el.dataset.id}`);
});
action('map-mode', (el) => { view.mode = el.dataset.mode; view.filters = {}; go('map'); });
change('map-radius', (el) => { view.radius = Number(el.value); drawCenter(); load(); });
change('map-mine', (el) => { view.mine = el.checked; load(); });
action('map-clear', () => { view.center = null; view.place = ''; go('map'); });
form('map-search', async (d) => {
  if (!d.q) return;
  const res = await get(`/geo/search?q=${encodeURIComponent(d.q)}`);
  if (!res.length) { modal(T('Поиск'), h`<p>${T('Адрес не найден. Попробуйте индекс (например, 3511 AB) или название города.')}</p>`); return; }
  if (res.length === 1) return useResult(res[0]);
  modal(T('Выберите место'), h`<div class="stack">${res.slice(0, 8).map((r, i) => h`<button class="btn" data-act="map-pick" data-i="${i}">${icon('pin')}${r.label}</button>`)}</div>`);
  action('map-pick', (el) => { closeModal(); useResult(res[Number(el.dataset.i)]); });
});
function useResult(r) { view.center = { lat: r.lat, lng: r.lng }; view.place = r.label; go('map'); }

action('map-filters', () => {
  const f = view.filters;
  const cats = state.meta?.categories || [];
  const isJobs = view.mode === 'jobs';
  modal(T('Фильтры'), h`<form data-form="map-filters" class="stack">
    ${isJobs ? h`
      <div class="grid">${field(T('С даты'), raw(`<input type="date" name="from" min="${today()}" value="${esc(f.from || '')}">`))}${field(T('По дату'), raw(`<input type="date" name="to" value="${esc(f.to || '')}">`))}</div>
      <div class="grid">${field(T('Бюджет от, €'), raw(`<input type="number" min="0" name="minBudget" value="${f.minBudget ? f.minBudget / 100 : ''}">`))}${field(T('Бюджет до, €'), raw(`<input type="number" min="0" name="maxBudget" value="${f.maxBudget ? f.maxBudget / 100 : ''}">`))}</div>
      ${field(T('Специализация'), h`<select name="category">${opt('', T('Все'), f.category || '')}${cats.map((c) => opt(c.code, catName(state.meta, c.code), f.category))}</select>`)}
      ${field(T('Тип работ'), h`<select name="locationType">${opt('', T('Все'), f.locationType || '')}${Object.entries(LOCATION).map(([k, v]) => opt(k, T(v), f.locationType))}</select>`)}
      ${field(T('Тип объекта'), h`<select name="sector">${opt('', T('Все'), f.sector || '')}${Object.entries(SECTOR).map(([k, v]) => opt(k, T(v), f.sector))}</select>`)}`
    : h`
      ${field(T('Специализация'), h`<select name="specialty">${opt('', T('Все'), f.specialty || '')}${cats.map((c) => opt(c.code, catName(state.meta, c.code), f.specialty))}</select>`)}
      <div class="grid">${field(T('Свободны в дату'), raw(`<input type="date" name="date" min="${today()}" value="${esc(f.date || '')}">`))}${field(T('Нужно маляров'), raw(`<input type="number" min="1" name="people" value="${esc(f.people || '')}">`))}</div>
      <label class="check"><input type="checkbox" name="verified" ${f.verified ? raw('checked') : ''}> ${T('Только проверенные компании')}</label>`}
    <div class="actions"><button class="btn" type="button" data-act="map-filters-reset">${T('Сбросить')}</button><button class="btn primary" type="submit">${T('Показать')}</button></div>
  </form>`);
});
form('map-filters', (d) => {
  const f = { ...d };
  if (f.minBudget) f.minBudget = Math.round(Number(f.minBudget) * 100);
  if (f.maxBudget) f.maxBudget = Math.round(Number(f.maxBudget) * 100);
  view.filters = f; closeModal(); go('map');
});
action('map-filters-reset', () => { view.filters = {}; closeModal(); go('map'); });
