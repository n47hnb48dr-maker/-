// Account: personal data, language, notifications (e-mail/push), password, two-factor
// authentication, active sessions, personal data export, account deletion.
import { T, LANGS, LANG, setLang } from '../i18n.js';
import { h, raw, route, action, form, change, get, post, patch, del, api, state, icon, fmtDateTime, modal, closeModal, field, opt, checked, go, toast, confirmBox, esc, loadMe } from '../core.js';

route('account', async () => {
  const [me, sessions] = [state.user, await get('/auth/sessions')];
  const pushOk = 'PushManager' in window && 'serviceWorker' in navigator && !!state.meta?.vapidPublicKey;
  return h`<div class="intro"><div><h1>${T('Аккаунт и безопасность')}</h1><p>${me.email}</p></div></div>
  <div class="jobgrid"><div class="stack">
    <section class="box"><h2>${T('Личные данные')}</h2><form data-form="account-save" class="stack">
      ${field(T('Имя и фамилия'), raw(`<input name="name" required minlength="2" maxlength="100" value="${esc(me.name)}">`))}
      ${field(T('Телефон'), raw(`<input name="phone" type="tel" maxlength="30" value="${esc(me.phone || '')}">`), T('Необязательно'))}
      ${field(T('Язык интерфейса и уведомлений'), h`<select name="locale">${LANGS.map(([c, n]) => opt(c, n, me.locale || LANG))}</select>`)}
      <label class="check"><input type="checkbox" name="notifyEmail" ${checked(me.notify_email !== false)}> ${T('Уведомления по e-mail')}</label>
      <button class="btn primary" type="submit">${T('Сохранить')}</button></form></section>
    <section class="box"><h2>${T('Push-уведомления')}</h2>${pushOk ? h`<p>${T('Получайте уведомления о сообщениях и этапах сделки на этом устройстве.')}</p><div class="row"><button class="btn" data-act="push-on">${icon('bell')}${T('Включить на этом устройстве')}</button><button class="btn" data-act="push-off">${T('Выключить')}</button></div>
      <p class="formhint">${T('На iPhone push-уведомления работают после установки Davylen на главный экран (iOS 16.4+).')}</p>` : h`<p class="muted">${T('Push-уведомления недоступны в этом браузере или ещё не настроены на сервере.')}</p>`}</section>
    <section class="box"><h2>${T('Пароль')}</h2><form data-form="password" class="stack">
      ${field(T('Текущий пароль'), raw('<input type="password" name="current" autocomplete="current-password" required>'))}${field(T('Новый пароль'), raw('<input type="password" name="password" autocomplete="new-password" minlength="10" required>'))}
      <button class="btn" type="submit">${T('Сменить пароль')}</button></form></section>
  </div><div class="stack">
    <section class="box"><h2>${T('Двухфакторная аутентификация')}</h2>${me.totp_enabled ? h`<p class="good">${icon('shield')}${T('Включена')}</p><form data-form="2fa-off" class="stack">${field(T('Пароль'), raw('<input type="password" name="password" required>'))}${field(T('Код из приложения'), raw('<input name="code" inputmode="numeric" required>'))}<button class="btn danger" type="submit">${T('Отключить 2FA')}</button></form>`
      : h`<p>${T('Защитите аккаунт кодом из приложения-аутентификатора (например, Google Authenticator, Microsoft Authenticator, 1Password).')}</p><button class="btn primary" data-act="2fa-setup">${T('Включить 2FA')}</button>`}</section>
    <section class="box"><h2>${T('Активные сеансы')}</h2>${sessions.map((s) => h`<div class="orderrow"><span class="grow"><strong>${s.device || T('Неизвестное устройство')}</strong><small>${T('Последняя активность')}: ${fmtDateTime(s.last_seen_at || s.created_at)}${s.current ? ` · ${T('этот сеанс')}` : ''}</small></span>${s.current ? '' : h`<button class="btn" data-act="session-revoke" data-id="${s.id}">${T('Завершить')}</button>`}</div>`)}
      ${sessions.length > 1 ? h`<button class="btn" data-act="sessions-revoke-others">${T('Завершить все другие сеансы')}</button>` : ''}</section>
    <section class="box"><h2>${T('Мои данные (GDPR/AVG)')}</h2><p>${T('Вы можете скачать копию своих персональных данных или удалить аккаунт.')}</p>
      <div class="stack"><a class="btn" href="/api/account/export" download>${icon('download')}${T('Скачать мои данные (JSON)')}</a><button class="btn danger" data-act="account-delete">${T('Удалить аккаунт')}</button></div>
      <p class="formhint">${T('Данные, которые мы обязаны хранить по закону (например, счета — 7 лет), сохраняются до конца срока хранения.')} <a href="#/legal/privacyverklaring">${T('Политика конфиденциальности')}</a></p></section>
  </div></div>`;
});
form('account-save', async (d) => {
  await patch('/account', { name: d.name, phone: d.phone || undefined, locale: d.locale, notifyEmail: d.notifyEmail });
  toast(T('Сохранено'));
  if (d.locale !== LANG) setLang(d.locale); else { await loadMe(); go('account'); }
});
form('password', async (d) => { await post('/auth/password/change', d); toast(T('Пароль изменён. Другие сеансы завершены.')); go('account'); });
action('2fa-setup', async () => {
  const s = await post('/auth/2fa/setup');
  modal(T('Включить 2FA'), h`<ol class="stack"><li>${T('Отсканируйте QR-код в приложении-аутентификаторе')}<br><img class="qr" alt="QR" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(s.qrSvg || '')}"><br><a href="${s.otpauth}">${T('Открыть в приложении')}</a> · <span class="mono">${s.secret.match(/.{1,4}/g).join(' ')}</span></li>
    <li><form data-form="2fa-enable" class="stack">${field(T('Введите код из приложения'), raw('<input name="code" inputmode="numeric" autocomplete="one-time-code" required>'))}<button class="btn primary" type="submit">${T('Подтвердить')}</button></form></li></ol>`);
});
form('2fa-enable', async (d) => {
  const r = await post('/auth/2fa/enable', { code: d.code.replace(/\s/g, '') });
  modal(T('Резервные коды'), h`<p>${T('Сохраните эти коды в надёжном месте. Каждый код можно использовать один раз, если нет доступа к приложению.')}</p><pre class="codes">${r.recoveryCodes.join('\n')}</pre><button class="btn primary" data-act="close-reload">${T('Я сохранил коды')}</button>`);
});
action('close-reload', async () => { closeModal(); await loadMe(); go('account'); });
form('2fa-off', async (d) => { await post('/auth/2fa/disable', d); await loadMe(); toast(T('2FA отключена')); go('account'); });
action('session-revoke', async (el) => { await del(`/auth/sessions/${el.dataset.id}`); go('account'); });
action('sessions-revoke-others', async () => { const r = await post('/auth/sessions/revoke-others'); toast(T('Завершено сеансов: {n}', { n: r.revoked })); go('account'); });
action('account-delete', () => modal(T('Удалить аккаунт'), h`<form data-form="account-delete" class="stack">
  <p>${T('Аккаунт будет удалён, персональные данные — анонимизированы. Удаление невозможно, пока у ваших компаний есть активные сделки.')}</p>
  ${field(T('Пароль'), raw('<input type="password" name="password" required>'))}${state.user.totp_enabled ? field(T('Код 2FA'), raw('<input name="code" inputmode="numeric" required>')) : ''}
  <label class="check"><input type="checkbox" name="confirm" required> ${T('Я понимаю, что это действие нельзя отменить')}</label><button class="btn danger" type="submit">${T('Удалить навсегда')}</button></form>`));
form('account-delete', async (d) => {
  await api('POST', '/account/delete', { password: d.password, code: d.code || undefined, confirm: d.confirm });
  try { localStorage.clear(); } catch { /* ignore */ }
  location.hash = '#/map'; location.reload();
});

// ── Web push ──
const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw2 = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw2].map((c) => c.charCodeAt(0))); };
action('push-on', async () => {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast(T('Уведомления запрещены в настройках браузера'), 'error'); return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(state.meta.vapidPublicKey) });
  const j = sub.toJSON();
  await post('/push/subscribe', { endpoint: j.endpoint, keys: j.keys });
  await patch('/account', { notifyPush: true });
  toast(T('Push-уведомления включены'));
});
action('push-off', async () => {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await post('/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
  toast(T('Push-уведомления выключены'));
});
export { change };
