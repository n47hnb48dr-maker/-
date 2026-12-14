# Установка для разработки

## Требования

- Node.js 22.5 или новее
- PostgreSQL 16 или новее (используются `gen_random_uuid()`, `LISTEN/NOTIFY`, advisory locks)
- Для e2e-теста: Chromium для Playwright (`npx playwright install chromium`, если его нет)

## База данных

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE davylen LOGIN PASSWORD 'davylen';
CREATE DATABASE davylen_dev OWNER davylen;
CREATE DATABASE davylen_test OWNER davylen;
SQL
```

Пароль `davylen` годится только для локальной разработки. Без `DATABASE_URL` приложение
подключается к `davylen_dev` (demo) или `davylen_test` (test) на `127.0.0.1:5432`.

## Запуск

```bash
npm ci
cp .env.example .env        # оставьте APP_ENV=demo
npm run migrate             # миграции также выполняются при старте сервера
npm run seed:demo           # только в APP_ENV=demo
npm start
```

Демо-аккаунты (`seed:demo`): `opdrachtgever@demo.davylen.nl` и `schilder@demo.davylen.nl`,
пароль `Demo-Davylen-2026` (переопределяется переменной `DEMO_PASSWORD`). Их компании отмечены
как проверенные с пометкой `demo` — в production этот скрипт не запускается.

В режиме demo:
- письма не отправляются, а сохраняются в таблицу `email_outbox` (`MAIL_TRANSPORT=log`);
  ссылку подтверждения e-mail можно взять оттуда;
- фоновые задачи выполняются в процессе веб-сервера (`WORKER_IN_PROCESS=true`);
- вверху страницы показывается полоса «Демо-среда».

## Сотрудник платформы

```bash
ADMIN_PASSWORD='минимум-12-символов' npm run create-admin -- --email owner@example.nl --name "Eigenaar" --role admin
```

Роль `admin` получает все права, `moderator` — verify, disputes, reviews, reports. Без пароля в
переменной скрипт спросит его интерактивно. После первого входа включите 2FA в настройках
аккаунта (`/#/account`) — без неё панель `/admin/` не откроется.

## Тесты

```bash
npm test             # 39 серверных тестов + проверка переводов + проверки прототипа
npm run test:e2e     # Playwright: два аккаунта (компьютер и телефон) через всю сделку + панель владельца
```

Серверные тесты и e2e **удаляют и пересоздают схему** базы `davylen_test`. Не указывайте в
`DATABASE_URL` рабочую базу при `APP_ENV=test`.

E2E использует локальный тестовый двойник Mollie (`tests/fake-mollie.js`): страницы оплаты и
OAuth провайдера имитируются, но статус платежа меняется только после запроса к API провайдера —
как в настоящем потоке. Скриншоты сохраняются в `E2E_SHOTS` (по умолчанию во временную папку).

## Переводы

Ключ — русская фраза. Таблицы: `web/js/i18n-base.js` (прототип), `web/js/i18n-app.js`
(коммерческая версия, порядок `[nl, en, uk, pl, ro, de, fr, es]`), `shared/texts.js` (письма и
уведомления). Тест `tests/web/i18n.test.js` не пропустит фразу без всех 8 переводов и код ошибки
сервера без фразы. Переводы интерфейса сделаны машинно с ручной правкой — перед запуском их
должен вычитать носитель языка.
