// Registration, e-mail verification, login (+2FA), password recovery, company invitations.
import { T } from '../i18n.js';
import { h, raw, route, form, action, post, get, state, loadMe, go, toast, field, icon, ApiError, $, on } from '../core.js';

const page = (title, sub, body) => h`<section class="authpage"><div class="authcard box"><span class="logo big">${icon('roller')}</span><h1>${title}</h1>${sub ? h`<p class="muted">${sub}</p>` : ''}${body}</div></section>`;
const pwHint = () => T('Минимум 10 символов. Не используйте пароль от других сайтов.');
let startedAt = 0;

route('login', async () => {
  if (state.user) { go('map'); return undefined; }
  const pending = state.me?.mfaPending;
  if (pending) return mfaForm();
  return page(T('Вход'), T('Платформа для сотрудничества малярных компаний'), h`
    <form data-form="login" class="stack" autocomplete="on">
      ${field(T('E-mail'), raw('<input name="email" type="email" autocomplete="username" required>'))}
      ${field(T('Пароль'), raw('<input name="password" type="password" autocomplete="current-password" required>'))}
      <button class="btn primary" type="submit">${T('Войти')}</button>
    </form>
    <p class="row between"><a href="#/forgot">${T('Забыли пароль?')}</a><a href="#/register">${T('Создать аккаунт')}</a></p>`);
});
const mfaForm = () => page(T('Двухфакторная проверка'), T('Введите 6-значный код из приложения-аутентификатора.'), h`
  <form data-form="mfa" class="stack">
    ${field(T('Код'), raw('<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7">'))}
    <details><summary>${T('Нет доступа к приложению?')}</summary>${field(T('Резервный код'), raw('<input name="recoveryCode" autocomplete="off">'))}</details>
    <button class="btn primary" type="submit">${T('Подтвердить')}</button>
  </form>`);

form('login', async (d) => {
  const r = await post('/auth/login', { email: d.email, password: d.password });
  state.csrf = r.csrf;
  if (r.mfaRequired) { state.me = { ...state.me, mfaPending: true }; $('#app').innerHTML = String(mfaForm()); return; }
  await afterLogin();
});
form('mfa', async (d) => {
  await post('/auth/2fa/login', d.recoveryCode ? { recoveryCode: d.recoveryCode } : { code: d.code.replace(/\s/g, '') });
  await afterLogin();
});
async function afterLogin() {
  await loadMe();
  let pendingInvite; try { pendingInvite = sessionStorage.davylenInvite; } catch { /* ignore */ }
  if (pendingInvite) { location.hash = `#/invite/${pendingInvite}`; location.reload(); return; }
  location.hash = state.memberships.length ? '#/map' : '#/company-new';
  location.reload();
}

route('register', () => {
  if (state.user) { go('map'); return undefined; }
  startedAt = Date.now();
  const captcha = state.meta?.turnstileSiteKey;
  return page(T('Регистрация'), T('Создайте личный аккаунт. Компанию вы добавите на следующем шаге.'), h`
    <form data-form="register" class="stack" autocomplete="on">
      ${field(T('Имя и фамилия'), raw('<input name="name" autocomplete="name" required minlength="2" maxlength="100">'))}
      ${field(T('E-mail'), raw('<input name="email" type="email" autocomplete="email" required>'))}
      ${field(T('Пароль'), raw('<input name="password" type="password" autocomplete="new-password" required minlength="10">'), pwHint())}
      <div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
      ${captcha ? h`<div class="cf-turnstile" data-sitekey="${captcha}"></div>` : ''}
      <label class="check"><input type="checkbox" name="acceptTerms" required> <span>${T('Я принимаю')} <a href="#/legal/algemene-voorwaarden" target="_blank">${T('Общие условия')}</a> ${T('и')} <a href="#/legal/gebruikersovereenkomst" target="_blank">${T('Пользовательское соглашение')}</a>, ${T('и ознакомился с')} <a href="#/legal/privacyverklaring" target="_blank">${T('Политикой конфиденциальности')}</a>.</span></label>
      <p class="formhint">${T('Davylen предназначен для предпринимателей (B2B). Мы не запрашиваем копии удостоверений личности и BSN.')}</p>
      <button class="btn primary" type="submit">${T('Зарегистрироваться')}</button>
    </form>
    <p><a href="#/login">${T('Уже есть аккаунт? Войти')}</a></p>`);
});
// Cloudflare Turnstile (only when TURNSTILE_SITEKEY is configured; the server verifies the token
// with TURNSTILE_SECRET). Loaded on demand and rendered explicitly, because the app renders views itself.
let turnstileLoading;
function loadTurnstile() {
  turnstileLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true; s.onload = resolve; s.onerror = reject;
    document.head.append(s);
  });
  return turnstileLoading;
}
on('rendered', async (r) => {
  const el = r.name === 'register' && $('.cf-turnstile');
  if (!el) return;
  try { await loadTurnstile(); if (el.isConnected && !el.childElementCount) window.turnstile.render(el, { sitekey: el.dataset.sitekey, language: document.documentElement.lang }); } catch { /* the server reports a failed check */ }
});
form('register', async (d, f) => {
  const captchaToken = f.querySelector('[name="cf-turnstile-response"]')?.value;
  await post('/auth/register', { name: d.name, email: d.email, password: d.password, acceptTerms: d.acceptTerms, website: d.website, startedAt, captchaToken, locale: document.documentElement.lang });
  $('#app').innerHTML = String(page(T('Проверьте почту'), T('Если адрес ещё не зарегистрирован, мы отправили на него ссылку для подтверждения. Ссылка действует 24 часа.'), h`
    <form data-form="resend" class="stack"><input type="hidden" name="email" value="${d.email}"><button class="btn" type="submit">${T('Отправить письмо ещё раз')}</button></form>`));
});
form('resend', async (d) => { await post('/auth/resend-verification', { email: d.email }); toast(T('Письмо отправлено повторно')); });

route('verify', async (token) => {
  try {
    await post('/auth/verify-email', { token });
    return page(T('E-mail подтверждён'), T('Теперь вы можете войти.'), h`<a class="btn primary" href="#/login">${T('Войти')}</a>`);
  } catch (e) {
    return page(T('Ссылка недействительна'), e instanceof ApiError ? e.text : '', h`<a class="btn" href="#/login">${T('Войти')}</a>`);
  }
});

route('forgot', () => page(T('Восстановление пароля'), T('Укажите e-mail аккаунта. Мы отправим ссылку для смены пароля.'), h`
  <form data-form="forgot" class="stack">${field(T('E-mail'), raw('<input name="email" type="email" autocomplete="email" required>'))}<button class="btn primary" type="submit">${T('Отправить ссылку')}</button></form>`));
form('forgot', async (d) => {
  await post('/auth/password/forgot', { email: d.email });
  $('#app').innerHTML = String(page(T('Проверьте почту'), T('Если такой аккаунт существует, ссылка уже в пути. Она действует 1 час.'), ''));
});
route('reset', (token) => page(T('Новый пароль'), T('После смены пароля все активные сеансы будут завершены.'), h`
  <form data-form="reset" class="stack"><input type="hidden" name="token" value="${token}">${field(T('Новый пароль'), raw('<input name="password" type="password" autocomplete="new-password" required minlength="10">'), pwHint())}<button class="btn primary" type="submit">${T('Сохранить пароль')}</button></form>`));
form('reset', async (d) => {
  await post('/auth/password/reset', { token: d.token, password: d.password });
  toast(T('Пароль изменён. Войдите с новым паролем.'));
  go('login');
});

route('invite', async (token) => {
  if (!state.user) {
    try { sessionStorage.davylenInvite = token; } catch { /* ignore */ }
    return page(T('Приглашение в компанию'), T('Войдите или зарегистрируйтесь с тем e-mail, на который пришло приглашение.'), h`<div class="actions"><a class="btn primary" href="#/login">${T('Войти')}</a><a class="btn" href="#/register">${T('Зарегистрироваться')}</a></div>`);
  }
  try { sessionStorage.removeItem('davylenInvite'); } catch { /* ignore */ }
  return page(T('Приглашение в компанию'), T('Принять приглашение и присоединиться к компании?'), h`<button class="btn primary" data-act="accept-invite" data-token="${token}">${T('Принять приглашение')}</button>`);
});
action('accept-invite', async (el) => {
  const r = await post('/invites/accept', { token: el.dataset.token });
  try { localStorage.davylenCompany = r.companyId; } catch { /* ignore */ }
  toast(T('Вы присоединились к компании'));
  location.hash = '#/map'; location.reload();
});

export { get };
