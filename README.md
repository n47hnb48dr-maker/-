# Davylen

B2B-платформа для совместной работы независимых малярных компаний и бригад в Нидерландах:
заказы на карте, детальные предложения, договор субподряда с электронной подписью,
календарь бригад, чат, этапы сделки с фото и актом приёмки, оплата через лицензированного
платёжного провайдера (Mollie Connect), счета, отзывы, споры и отдельная панель владельца.

Основной язык интерфейса — нидерландский; доступны 9 языков (nl, en, ru, uk, pl, ro, de, fr, es).

> **Статус.** Это рабочий код, а не готовый к запуску бизнес. Внешние сервисы подключаются
> ключами (см. [docs/OPEN_INTEGRATIONS.md](docs/OPEN_INTEGRATIONS.md)); платежи до подключения
> коммерческого аккаунта работают только в официальном тестовом режиме Mollie. Юридические
> документы — **черновики**, их должен проверить нидерландский юрист
> ([docs/LEGAL_REVIEW.md](docs/LEGAL_REVIEW.md)). Соответствие законодательству без независимой
> юридической проверки не утверждается.

## Быстрый старт (демо)

```bash
npm ci
cp .env.example .env                # APP_ENV=demo
createdb davylen_dev                # PostgreSQL 16+, см. docs/INSTALL.md
npm run migrate
npm run seed:demo                   # два демо-аккаунта и три заказа
npm start                           # http://localhost:8080
npm run create-admin -- --email owner@example.nl --name "Eigenaar" --role admin
```

Панель владельца: `http://localhost:8080/admin/` (только сотрудники платформы, обязательна 2FA).

## Документация

| Документ | Содержание |
|---|---|
| [docs/INSTALL.md](docs/INSTALL.md) | Установка для разработки, тесты |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Развёртывание в production, среды demo/test/production, резервные копии |
| [docs/DATABASE.md](docs/DATABASE.md) | Схема базы данных |
| [docs/EXTERNAL_SERVICES.md](docs/EXTERNAL_SERVICES.md) | Внешние сервисы и какие данные они получают |
| [docs/OPEN_INTEGRATIONS.md](docs/OPEN_INTEGRATIONS.md) | Что не подключено или не доделано |
| [docs/LEGAL_REVIEW.md](docs/LEGAL_REVIEW.md) | Что должны проверить юрист и налоговый консультант |
| [docs/SECURITY.md](docs/SECURITY.md) | Меры безопасности, GDPR, порядок действий при утечке |
| [legal/](legal/) | Черновики юридических документов (nl, en) |
| `.env.example` | Все переменные окружения, без секретов |

## Структура

```
server/            Fastify API, PostgreSQL, фоновые задачи (worker.js)
  routes/          REST-эндпоинты (/api/...), все права проверяются здесь
  lib/             безопасность, аудит, деньги, договоры, PDF, уведомления
  integrations/    Mollie, KVK, VIES, PDOK, DeepL, погода, web push
  migrations/      SQL-схема
web/               PWA без сборки (ES-модули); web/admin/ — панель владельца
shared/texts.js    тексты писем и уведомлений на 9 языках
legal/             черновики юридических документов
tests/             server (node:test), web (переводы), e2e (Playwright, два устройства)
legacy/prototype/  исходный прототип (сохранён без изменений вместе с его проверками)
```

## Тесты

```bash
npm test            # сервер (нужна база davylen_test), переводы, проверки прототипа
npm run test:e2e    # браузерный сценарий: два аккаунта на двух устройствах + панель владельца
```
