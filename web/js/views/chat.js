// Real-time chat per job: text, photos, documents, voice messages, read receipts,
// automatic translation (when a translation provider is configured), abuse reports.
import { T } from '../i18n.js';
import { h, raw, route, action, form, change, get, post, upload, state, icon, fmtDateTime, docUrl, $, on, toast, modal, closeModal, field, opt, empty, can } from '../core.js';

let current = null;

route('chat', async (id) => {
  if (!state.company) return empty(T('Сначала создайте профиль компании.'));
  if (!can('chat')) return empty(T('У вас нет доступа к чату компании.'));
  const list = await get('/conversations');
  current = id || null;
  const conv = id ? await get(`/conversations/${id}/messages`) : null;
  if (conv) post(`/conversations/${id}/read`).catch(() => {});
  return h`<div class="intro"><div><h1>${T('Сообщения')}</h1><p>${T('Переписка по объектам сохраняется в истории сделки')}</p></div></div>
  <div class="chatgrid ${id ? 'open' : ''}">
    <aside class="box convlist" aria-label="${T('Диалоги')}">${list.length ? list.map((c) => h`<a class="conv ${c.id === id ? 'sel' : ''}" href="#/chat/${c.id}"><strong>${c.other_name}</strong><small>${c.number} · ${c.title}</small>${c.last ? h`<small class="muted">${c.last.kind === 'text' ? c.last.body : T('Вложение')}</small>` : ''}${Number(c.unread) ? h`<span class="count">${c.unread}</span>` : ''}</a>`) : h`<p class="muted">${T('Диалогов пока нет. Откройте чат на странице объекта.')}</p>`}</aside>
    <section class="box chatpane">${conv ? pane(conv) : h`<p class="muted">${T('Выберите диалог')}</p>`}</section>
  </div>`;
});

function pane(conv) {
  return h`<div class="sectionhead"><a class="btn softbtn mobileOnly" href="#/chat">←</a><h2><a href="#/job/${conv.conversation.job_id}">${conv.conversation.title || T('Объект')}</a></h2></div>
    <div class="messages" id="messages" aria-live="polite">${conv.messages.map((m) => msg(m, conv.translationAvailable))}</div>
    <form data-form="chat-send" class="composer" data-id="${conv.conversation.id}">
      <label class="btn softbtn" title="${T('Фото или документ')}">${icon('clip')}<span class="sr-only">${T('Фото или документ')}</span><input type="file" hidden accept="image/*,application/pdf,video/mp4" data-change="chat-file" data-id="${conv.conversation.id}"></label>
      ${typeof MediaRecorder !== 'undefined' ? h`<button type="button" class="btn softbtn" data-act="chat-voice" data-id="${conv.conversation.id}" title="${T('Голосовое сообщение')}">${icon('mic')}<span class="sr-only">${T('Голосовое сообщение')}</span></button>` : ''}
      <textarea name="body" rows="1" maxlength="4000" placeholder="${T('Сообщение')}" aria-label="${T('Сообщение')}" required></textarea>
      <button class="btn primary" type="submit" aria-label="${T('Отправить')}">${icon('send')}</button>
    </form>
    <p class="formhint">${T('Не передавайте пароли и банковские данные в чате. Платежи — только через платформу.')}</p>`;
}
function msg(m, canTranslate) {
  const mine = m.sender_company === state.company;
  const att = m.document_id ? (m.kind === 'image' ? h`<a href="${docUrl(m.document_id)}" target="_blank" rel="noopener"><img src="${docUrl(m.document_id)}" alt="" loading="lazy"></a>`
    : m.kind === 'voice' ? h`<audio controls preload="none" src="${docUrl(m.document_id)}"></audio>`
      : h`<a href="${docUrl(m.document_id)}" target="_blank" rel="noopener">${icon('doc')}${T('Документ')}</a>`) : '';
  return h`<div class="msg ${mine ? 'mine' : ''}" data-id="${m.id}">
    <small>${m.sender_name || ''} · ${m.sender_company_name} · ${fmtDateTime(m.created_at)}</small>
    ${m.deleted ? h`<p class="muted">${T('Сообщение удалено')}</p>` : h`${m.body ? h`<p class="pre">${m.body}</p>` : ''}${att}`}
    ${m.translation ? h`<p class="translation">${icon('translate')}${m.translation}</p>` : ''}
    <span class="msgtools">${mine ? h`<small>${m.read_by_other ? T('Прочитано') : T('Доставлено')}</small>` : h`${canTranslate && m.body && m.lang !== document.documentElement.lang && !m.translation ? h`<button class="linkbtn" data-act="chat-translate" data-id="${m.id}">${T('Перевести')}</button>` : ''}<button class="linkbtn" data-act="chat-report" data-id="${m.id}">${T('Пожаловаться')}</button>`}</span>
  </div>`;
}
const scrollDown = () => { const el = $('#messages'); if (el) el.scrollTop = el.scrollHeight; };
on('rendered', (r) => { if (r.name === 'chat') scrollDown(); });

async function refresh(id) {
  if (state.route?.name !== 'chat' || current !== id) return;
  const conv = await get(`/conversations/${id}/messages`);
  $('#messages').innerHTML = String(h`${conv.messages.map((m) => msg(m, conv.translationAvailable))}`);
  scrollDown();
  post(`/conversations/${id}/read`).catch(() => {});
}
on('live', (ev) => {
  if ((ev.t === 'message' || ev.t === 'read') && ev.conversation === current) refresh(current);
});

form('chat-send', async (d, f) => {
  await post(`/conversations/${f.dataset.id}/messages`, { body: d.body });
  f.reset();
  await refresh(f.dataset.id);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches?.('.composer textarea') && matchMedia('(pointer:fine)').matches) { e.preventDefault(); e.target.form.requestSubmit(); }
});
change('chat-file', async (el) => {
  const f = el.files[0];
  if (!f) return;
  await upload(`/conversations/${el.dataset.id}/attachments`, f);
  el.value = '';
  await refresh(el.dataset.id);
});

let rec = null;
action('chat-voice', async (el) => {
  if (rec) { rec.stop(); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast(T('Нет доступа к микрофону'), 'error'); return; }
  const type = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : MediaRecorder.isTypeSupported('audio/ogg') ? 'audio/ogg' : '';
  if (!type) { stream.getTracks().forEach((t) => t.stop()); toast(T('Браузер не поддерживает запись голосовых сообщений'), 'error'); return; }
  const chunks = [];
  rec = new MediaRecorder(stream, { mimeType: type });
  rec.ondataavailable = (e) => chunks.push(e.data);
  rec.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    el.classList.remove('recording'); rec = null;
    const blob = new Blob(chunks, { type });
    if (blob.size < 1000) return;
    await upload(`/conversations/${el.dataset.id}/attachments`, new File([blob], `voice.${type.includes('ogg') ? 'ogg' : 'webm'}`, { type }));
    await refresh(el.dataset.id);
  };
  rec.start();
  el.classList.add('recording');
  toast(T('Идёт запись… Нажмите ещё раз, чтобы отправить.'));
  setTimeout(() => rec?.state === 'recording' && rec.stop(), 120_000);
});
action('chat-translate', async (el) => {
  const r = await post(`/messages/${el.dataset.id}/translate`, { lang: document.documentElement.lang });
  el.replaceWith(Object.assign(document.createElement('p'), { className: 'translation', textContent: r.text }));
});
action('chat-report', (el) => modal(T('Пожаловаться'), h`<form data-form="report-abuse" class="stack" data-type="message" data-id="${el.dataset.id}">
  ${field(T('Причина'), h`<select name="reason">${opt('spam', T('Спам'))}${opt('fraud', T('Мошенничество'))}${opt('abuse', T('Оскорбления'))}${opt('illegal', T('Незаконный контент'))}${opt('other', T('Другое'))}</select>`)}
  ${field(T('Комментарий'), raw('<textarea name="text" rows="3" maxlength="2000"></textarea>'))}<button class="btn primary" type="submit">${T('Отправить жалобу')}</button></form>`));
form('report-abuse', async (d, f) => { await post('/reports', { targetType: f.dataset.type, targetId: f.dataset.id, reason: d.reason, text: d.text || undefined }); closeModal(); toast(T('Жалоба отправлена модераторам')); });
