# Схема базы данных

PostgreSQL 16. Источник истины — SQL-миграции в `server/migrations/` (применяются по порядку при
старте, учёт в таблице `schema_migrations`). Ниже — обзор таблиц; список полей сформирован
из базы после миграций.

Принципы:
- первичные ключи — UUID (`gen_random_uuid()`), суммы — целые центы (`bigint`);
- договоры, версии предложений, подписи, акты приёмки и журнал действий только дополняются;
- конфиденциальные данные (2FA-ключи, файлы) зашифрованы приложением (AES-256-GCM);
- права проверяются в API; база не доступна клиенту напрямую.

## Аккаунты и безопасность

| Таблица | Назначение | Поля |
|---|---|---|
| `users` | пользователи; пароль — scrypt-хеш, 2FA-ключ зашифрован, `platform_role` и `staff_permissions` для сотрудников | id, email, password_hash, name, phone, locale, email_verified_at, totp_secret_enc, totp_enabled, recovery_codes_hash, platform_role, staff_permissions, status, failed_logins, locked_until, notify_email, notify_push, terms_version, terms_accepted_at, created_at, deleted_at |
| `sessions` | сессии (хеш токена, CSRF-токен, признак пройденной 2FA) | id, user_id, token_hash, csrf_token, mfa_passed, device, ip_hash, created_at, last_seen_at, expires_at, revoked_at |
| `email_tokens` | одноразовые токены подтверждения e-mail и сброса пароля (хеш) | id, user_id, purpose, token_hash, expires_at, used_at, created_at |
| `email_outbox` | очередь писем | id, to_email, template, subject, body, status, attempts, error, created_at, sent_at |
| `oauth_states` | состояние OAuth (Mollie Connect) | state_hash, user_id, company_id, expires_at |
| `consent_records` | согласия пользователя (версии документов) | id, user_id, anon_id, categories, policy_version, created_at |
| `data_requests` | запросы на экспорт/удаление данных (GDPR) | id, user_id, kind, status, note, created_at, completed_at |
| `breach_register` | реестр утечек данных | id, detected_at, description, data_categories, affected_count, risk, ap_notified_at, subjects_notified_at, measures, created_by, created_at |
| `audit_log` | журнал действий с цепочкой хешей (`prev_hash`, `hash`) | id, at, actor_user, actor_company, staff, action, entity_type, entity_id, ip_hash, data, prev_hash, hash |

## Компании, роли, проверка

| Таблица | Назначение | Поля |
|---|---|---|
| `companies` | компании (KVK, BTW-id, адрес, режим client/contractor/both, статус проверки, индивидуальная комиссия, Mollie-организация) | id, trade_name, legal_name, legal_form, kvk, btw_id, founded, street, postcode, city, lat, lng, mode, specialties, since_year, bio, travel_radius_km, verification_status, plan_id, custom_fee_pct, mollie_org_id, mollie_tokens_enc, mollie_profile_id, payouts_enabled, public_contact_email, created_at, deleted_at, fee_promo_code, fee_promo_until |
| `company_members` | участники компании и их права | company_id, user_id, role, permissions, is_representative, created_at |
| `company_invites` | приглашения сотрудников | id, company_id, email, role, permissions, token_hash, invited_by, expires_at, accepted_at, created_at |
| `verification_checks` | проверки (kvk, btw, authority, insurance, certificate, permit, bank) со статусом и сроком действия | id, company_id, kind, status, source, label, public_summary, details, document_id, valid_until, expiry_notified_at, reviewed_by, reviewed_at, note, created_at, updated_at |
| `experience_entries` | подтверждённый опыт (проекты) | id, company_id, partner, start_month, end_month, work, status, document_id, job_id, created_at |
| `documents` | метаданные файлов (содержимое — зашифровано в STORAGE_DIR), назначение и видимость | id, company_id, uploaded_by, purpose, visibility, job_id, filename, mime, size_bytes, sha256, storage_key, encrypted, retention_until, created_at, deleted_at |
| `crews` | бригады | id, company_id, name, size, specialties, home_city, works_weekends, active, created_at |
| `crew_unavailability` | отпуска и ручные блокировки бригад | id, crew_id, kind, start_date, end_date, people, note, created_at |

## Заказы, предложения, договоры

| Таблица | Назначение | Поля |
|---|---|---|
| `categories` | виды работ (названия на 9 языках) | id, code, names, active, sort |
| `jobs` | заказы; точный адрес виден только участникам сделки, на карте — округлённые координаты | id, number, company_id, created_by, status, title, description, category_code, building_type, sector, street, postcode, city, lat, lng, approx_lat, approx_lng, hide_address, start_date, end_date, wall_area_m2, ceiling_area_m2, surfaces, location_type, prep_work, filler, sanding, primer, coats, paint_type, paint_color, scaffolding, lift, materials_by, equipment_by, budget_cents, budget_vat, people_needed, qualifications, warranty_terms, payment_terms, copied_from, published_at, contractor_company_id, accepted_offer_id, warranty_until, created_at, updated_at |
| `job_media` | фото и файлы заказа | job_id, document_id, kind, public, created_at |
| `job_invitations` | приглашения исполнителей | job_id, company_id, invited_by, declined_at, created_at |
| `job_events` | история статусов заказа | id, job_id, actor_user, actor_company, from_status, to_status, kind, note, data, created_at |
| `offers` | предложения | id, job_id, company_id, crew_id, status, current_version, client_agreed_version, contractor_agreed_version, created_at, updated_at |
| `offer_versions` | версии предложения (неизменяемые), включая зафиксированную комиссию `fee_pct` | id, offer_id, version, author_company_id, author_user, labour_cents, materials_cents, transport_cents, equipment_cents, extras_cents, tax_code, vat_rate, reverse_charge, net_cents, vat_cents, total_cents, fee_pct, fee_cents, valid_until, start_date, end_date, people, payment_terms, payment_schedule, note, created_at |
| `contracts` | договоры субподряда | id, number, job_id, offer_id, client_company_id, contractor_company_id, template_code, template_version, status, current_version, created_at |
| `contract_versions` | неизменяемые версии текста договора (хеш) | id, contract_id, version, reason, content, content_hash, prev_hash, created_at |
| `contract_signatures` | электронные подписи сторон | id, contract_version_id, company_id, user_id, signer_name, content_hash, ip_hash, user_agent, signed_at |
| `change_orders` | дополнительные работы (meerwerk) | id, job_id, proposed_by_company, proposed_by_user, description, net_cents, tax_code, vat_cents, total_cents, fee_cents, extra_days, status, responded_by, responded_at, contract_version, created_at |
| `cancellation_requests` | отмена по взаимному согласию | id, job_id, requested_by_company, requested_by_user, reason, refund_cents, status, responded_by, responded_at, created_at |
| `tax_rules` | налоговые правила (ставки, btw verlegd) — настраиваются, проверяются бухгалтером | code, rate_pct, reverse_charge, description, invoice_note, active, needs_confirmation |

## Календарь и выполнение

| Таблица | Назначение | Поля |
|---|---|---|
| `bookings` | бронирование бригады; пересечения запрещены на сервере | id, job_id, crew_id, start_date, end_date, people, status, cancelled_by, cancel_reason, created_at |
| `schedule_changes` | перенос сроков по согласию сторон | id, job_id, proposed_by_company, proposed_by_user, new_start, new_end, reason, status, responded_by, responded_at, created_at |
| `progress_reports` | отчёты о ходе работ | id, job_id, author_user, kind, text, document_ids, created_at |
| `acceptance_protocols` | акт приёмки с чек-листом | id, job_id, decision, checklist, remarks, signed_by, signer_name, content_hash, created_at |

## Деньги

| Таблица | Назначение | Поля |
|---|---|---|
| `payments` | платежи (статус только от провайдера, `provider_ref`, комиссия) | id, job_id, contract_id, change_order_id, kind, label, amount_cents, fee_cents, currency, status, provider, provider_ref, provider_mode, checkout_url, method, failure_reason, refunded_cents, seq, created_at, paid_at, updated_at, due_on |
| `payment_events` | события провайдера (webhooks) | id, provider, provider_ref, status, payload, received_at |
| `refunds` | возвраты с основанием (спор, отмена, договор) | id, payment_id, dispute_id, amount_cents, reason, basis, status, provider_ref, requested_by, created_at, updated_at |
| `invoices` | счета (платформы и сторон) | id, number, kind, issuer_company_id, recipient_company_id, job_id, payment_id, refund_id, lines, net_cents, vat_cents, gross_cents, tax_code, reverse_charge, issuer_snapshot, recipient_snapshot, issued_at |
| `invoice_counters` | нумерация счетов | series, year, last |
| `plans` | тарифы Free/Pro/Business | id, code, name, price_month_cents, fee_pct, max_crews, max_members, features, active, sort |
| `subscriptions` | подписки компаний | id, company_id, plan_id, status, promo_code, provider_ref, started_at, current_period_end, cancelled_at, amount_cents, payment_ref |
| `promo_codes` | промокоды | code, kind, value, valid_from, valid_until, max_uses, used, active, created_at |
| `platform_settings` | настройки платформы (базовая комиссия и др.) | key, value, updated_by, updated_at |

## Общение, отзывы, споры

| Таблица | Назначение | Поля |
|---|---|---|
| `conversations` | диалоги по заказу | id, job_id, client_company_id, contractor_company_id, created_at |
| `messages` | сообщения (текст, фото, документы, голос) | id, conversation_id, sender_user, sender_company, kind, body, document_id, lang, retention_until, created_at, deleted_at |
| `message_reads` | отметки о прочтении | message_id, user_id, read_at |
| `message_translations` | кэш машинных переводов | message_id, lang, text, provider |
| `notifications` | уведомления | id, user_id, type, data, read_at, created_at, push_done |
| `push_subscriptions` | подписки web push | id, user_id, endpoint, p256dh, auth, created_at |
| `reminders_sent` | защита от повторных напоминаний | key, sent_at |
| `reviews` | отзывы участников завершённых сделок | id, job_id, author_company_id, author_user, target_company_id, quality, timeliness, communication, payment_reliability, overall, text, photo_ids, status, reply_text, reply_at, created_at |
| `review_appeals` | обжалования отзывов | id, review_id, company_id, reason, status, decided_by, decision_note, created_at, decided_at |
| `abuse_reports` | жалобы (DSA) | id, reporter_user, target_type, target_id, reason, text, status, handled_by, handled_at, decision, created_at |
| `disputes` | споры и гарантийные претензии | id, job_id, kind, opened_by_company, opened_by_user, reason, status, assigned_to, resolution, created_at, updated_at |
| `dispute_entries` | сообщения и доказательства по спору | id, dispute_id, author_user, author_company, staff, kind, body, document_id, created_at |
| `dispute_proposals` | предложения решения (возврат только по согласию обеих сторон) | id, dispute_id, proposed_by_company, proposed_by_staff, refund_cents, remedy, client_agreed_at, contractor_agreed_at, status, created_at |

## Служебные

| Таблица | Поля |
|---|---|
| `schema_migrations` | name, applied_at |

## Основные статусы заказа

`draft → published → offers_received → contractor_selected → contract_confirmed → booked → started → in_progress → submitted ⇄ revision_requested → accepted → paid → warranty → closed`, а также `cancelled`. Спор ведётся в таблице `disputes`, статус заказа при этом не меняется.
