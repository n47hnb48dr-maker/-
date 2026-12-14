// Runs inside each phone frame before the Davylen web client. Routes the client's API calls to the
// Davylen server running in the parent page (postMessage), replaces EventSource, opens files
// served by the API, and shows the simulated Mollie screens (test mode).
(() => {
  const ROLE = window.name || 'client';
  try {
    if (!localStorage.davylenLang) localStorage.davylenLang = 'ru';
    localStorage.davylenCookieNotice ||= new Date().toISOString();
  } catch { /* storage unavailable */ }
  try { delete Navigator.prototype.serviceWorker; } catch { /* ignore */ }

  let seq = 0; const waiting = new Map(); const streams = new Map();
  addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.__demo !== 'res' && m.__demo !== 'sse') return;
    if (m.__demo === 'res') { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); m.error ? w.reject(new Error(m.error)) : w.resolve(m.res); } return; }
    streams.get(m.sid)?._chunk(m.chunk, m.end);
  });
  const rpc = (type, payload) => new Promise((resolve, reject) => {
    const id = ++seq; waiting.set(id, { resolve, reject });
    parent.postMessage({ __demo: 'req', id, role: ROLE, type, payload }, '*');
  });
  window.__demoRpc = rpc;

  async function toPayload(url, opts = {}) {
    const headers = {};
    const src = opts.headers || {};
    if (src instanceof Headers) src.forEach((v, k) => { headers[k] = v; }); else Object.assign(headers, src);
    const p = { method: (opts.method || 'GET').toUpperCase(), url, headers };
    if (opts.body instanceof FormData) {
      p.parts = [];
      for (const [k, v] of opts.body.entries()) p.parts.push(typeof v === 'string' ? { type: 'field', fieldname: k, value: v } : { type: 'file', fieldname: k, filename: v.name, mimetype: v.type, blob: v });
    } else if (opts.body !== undefined) p.body = String(opts.body);
    return p;
  }
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, opts = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.startsWith('/api/')) {
      const r = await rpc('api', await toPayload(url, opts));
      return new Response(r.status === 204 || r.status === 304 ? null : r.body, { status: r.status, headers: r.headers });
    }
    if (url.startsWith('/legal/') || url.startsWith('/shared/')) return realFetch(url.slice(1), opts);
    return realFetch(input, opts);
  };

  class DemoEventSource extends EventTarget {
    constructor(url) {
      super(); this.url = url; this.readyState = 0; this.sid = `${ROLE}-${Date.now()}-${Math.random()}`; this.buf = '';
      streams.set(this.sid, this);
      rpc('sse-open', { sid: this.sid, url }).then((ok) => {
        if (!ok) { this.readyState = 2; this.dispatchEvent(new Event('error')); this.onerror?.(new Event('error')); return; }
        this.readyState = 1; this.dispatchEvent(new Event('open')); this.onopen?.(new Event('open'));
      });
    }
    _chunk(chunk, end) {
      if (end) { this.readyState = 2; return; }
      this.buf += chunk;
      let i;
      while ((i = this.buf.indexOf('\n\n')) >= 0) {
        const block = this.buf.slice(0, i); this.buf = this.buf.slice(i + 2);
        let type = 'message'; const data = [];
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) type = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        }
        if (!data.length) continue;
        const ev = new MessageEvent(type, { data: data.join('\n') });
        this.dispatchEvent(ev);
        if (type === 'message') this.onmessage?.(ev);
      }
    }
    close() { this.readyState = 2; streams.delete(this.sid); rpc('sse-close', { sid: this.sid }); }
  }
  window.EventSource = DemoEventSource;

  // ── files from the API (images, PDFs, exports) ──
  const blobCache = new Map();
  async function apiBlob(url) {
    if (blobCache.has(url)) return blobCache.get(url);
    const r = await rpc('api', { method: 'GET', url, headers: { 'X-Requested-With': 'davylen' } });
    const type = r.headers['content-type'] || 'application/octet-stream';
    const out = { status: r.status, type, blob: new Blob([r.body], { type }), name: /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '')?.[1] };
    out.url = URL.createObjectURL(out.blob);
    if (r.status < 400 && /^image|^video|^audio/.test(type)) blobCache.set(url, out);
    return out;
  }
  const fixMedia = (el) => {
    const src = el.getAttribute('src');
    if (!src || !src.startsWith('/api/') || el.dataset.demoSrc === src) return;
    el.dataset.demoSrc = src; el.removeAttribute('src');
    apiBlob(src).then((b) => { if (el.dataset.demoSrc === src) el.src = b.url; });
  };
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') { fixMedia(m.target); continue; }
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.matches('img,video,audio,source')) fixMedia(n);
        n.querySelectorAll?.('img[src^="/api/"],video[src^="/api/"],audio[src^="/api/"],source[src^="/api/"]').forEach(fixMedia);
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });

  const sheet = (html) => {
    let d = document.getElementById('demo-sheet');
    if (!d) { d = document.createElement('div'); d.id = 'demo-sheet'; document.body.appendChild(d); }
    d.innerHTML = `<div class="ds-back"></div><div class="ds-card">${html}</div>`;
    d.hidden = false;
    d.querySelector('.ds-back').onclick = () => { d.hidden = true; };
    return d;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  document.addEventListener('click', async (e) => {
    const a = e.target.closest?.('a[href^="/api/"]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    const d = sheet('<p>Готовлю файл…</p>');
    try {
      const b = await apiBlob(href);
      if (b.status >= 400) throw new Error(String(b.status));
      const kb = Math.max(1, Math.round(b.blob.size / 1024));
      let view = '';
      if (b.type.startsWith('image/')) view = `<img src="${b.url}" alt="" style="max-width:100%">`;
      else if (b.type.includes('pdf')) view = '<div class="ds-pdf"><p class="ds-dim">Отображаю страницы…</p></div>';
      else view = `<pre style="max-height:50vh;overflow:auto;font-size:12px;white-space:pre-wrap">${esc((await b.blob.text()).slice(0, 4000))}</pre>`;
      d.querySelector('.ds-card').innerHTML = `<h3>${esc(b.name || 'Файл')}</h3><p class="ds-dim">${esc(b.type.split(';')[0])} · ${kb} КБ — файл сформирован сервером Davylen.</p><p><button class="btn" data-x>Закрыть</button></p>${view}`;
    } catch (err) {
      d.querySelector('.ds-card').innerHTML = `<p>Не удалось открыть файл (${esc(err.message)}).</p><button class="btn" data-x>Закрыть</button>`;
    }
    d.querySelector('[data-x]').onclick = () => { d.hidden = true; };
    const box = d.querySelector('.ds-pdf');
    if (box) renderPdf(href, box).catch((err) => { box.innerHTML = `<p class="ds-dim">Не удалось показать PDF (${esc(err.message)}).</p>`; });
  }, true);
  let pdfLib;
  const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('script')); document.head.appendChild(s); });
  async function renderPdf(href, box) {
    if (!pdfLib) { await loadScript('vendor/pdfjs/pdf.min.js'); pdfLib = window.pdfjsLib; pdfLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js'; }
    const b = await apiBlob(href);
    const doc = await pdfLib.getDocument({ data: new Uint8Array(await b.blob.arrayBuffer()) }).promise;
    box.innerHTML = '';
    const w = box.clientWidth || 320;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp0 = page.getViewport({ scale: 1 });
      const scale = (w / vp0.width) * Math.min(2, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; c.style.cssText = 'width:100%;display:block;border:1px solid #ddd;border-radius:6px;margin:0 0 8px;background:#fff';
      box.appendChild(c);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    }
  }

  // ── simulated Mollie screens (test mode) ──
  const hashOf = (u) => { const i = String(u).indexOf('#'); return i >= 0 ? String(u).slice(i) : '#/'; };
  async function providerScreens() {
    const h = location.hash;
    if (h.startsWith('#demo-mollie-oauth')) {
      const q = new URLSearchParams(h.split('?')[1] || '');
      const d = sheet(`<div class="ds-mollie">mollie <small>тестовая среда</small></div><h3>Подключить Davylen к вашему счёту?</h3>
        <p class="ds-dim">Так выглядит экран согласия платёжного провайдера. Платежи будут поступать на счёт вашей компании в Mollie; Davylen получает только свою комиссию.</p>
        <p><button class="btn primary" data-ok>Разрешить</button> <button class="btn" data-no>Отмена</button></p>`);
      const go = async (ok) => {
        d.hidden = true;
        const qs = ok ? `code=demo_code&state=${encodeURIComponent(q.get('state') || '')}` : 'error=access_denied';
        const r = await rpc('api', { method: 'GET', url: `/api/payments/connect/callback?${qs}`, headers: {} });
        location.replace(hashOf(r.headers.location || '/#payments/error'));
      };
      d.querySelector('[data-ok]').onclick = () => go(true);
      d.querySelector('[data-no]').onclick = () => go(false);
    } else if (h.startsWith('#demo-checkout')) {
      const id = new URLSearchParams(h.split('?')[1] || '').get('id');
      const p = await rpc('mollie-info', { id });
      if (!p) return;
      const d = sheet(`<div class="ds-mollie">mollie <small>тестовая среда</small></div><h3>iDEAL — оплата</h3>
        <p class="ds-big">€ ${esc(p.amount?.value)}</p><p class="ds-dim">${esc(p.description)}</p>
        <p class="ds-dim">Настоящие деньги не списываются. В рабочей версии здесь страница банка; Davylen отмечает платёж оплаченным только после ответа провайдера.</p>
        <p><button class="btn primary" data-pay>Оплатить (тест)</button> <button class="btn" data-cancel>Отменить</button></p>`);
      const done = async (status) => { d.hidden = true; await rpc('mollie-settle', { id, status }); location.replace(hashOf(p.redirectUrl)); };
      d.querySelector('[data-pay]').onclick = () => done('paid');
      d.querySelector('[data-cancel]').onclick = () => done('canceled');
    }
  }
  addEventListener('hashchange', providerScreens);
  addEventListener('DOMContentLoaded', providerScreens);

  // Parent asks this phone to open a link (e.g. from the demo mailbox) or to reload after a quick login.
  addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.__demo === 'open') location.hash = hashOf(m.href);
    if (m.__demo === 'reload') location.reload();
  });

  // Map: the demo cannot load map tiles, so draw a plain background with the Dutch coastline.
  const patchLeaflet = () => {
    if (!window.L || L.__demo) return; L.__demo = true;
    const Plain = L.GridLayer.extend({
      createTile() { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); g.fillStyle = '#d3e6e8'; g.fillRect(0, 0, 256, 256); g.strokeStyle = '#c9dde0'; g.strokeRect(0, 0, 256, 256); return c; },
    });
    const orig = L.tileLayer;
    L.tileLayer = (url, o = {}) => {
      const layer = new Plain({ ...o, attribution: 'Демо: подложка карты упрощена' });
      const add = layer.onAdd.bind(layer);
      layer.onAdd = (map) => {
        add(map);
        if (window.DEMO_NL && !map.__nl) { map.__nl = true; L.geoJSON(window.DEMO_NL, { style: { color: '#9bb3a4', weight: 1.2, fillColor: '#f7f8f2', fillOpacity: 1 }, interactive: false }).addTo(map).bringToBack(); }
      };
      return layer;
    };
    L.tileLayer.__orig = orig;
  };
  document.addEventListener('DOMContentLoaded', patchLeaflet);
  window.__patchLeaflet = patchLeaflet;
})();
