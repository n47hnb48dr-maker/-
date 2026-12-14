-- Reference data. Everything here is editable by an administrator afterwards;
-- tax rules MUST be reviewed by a Dutch accountant before commercial use.

INSERT INTO platform_settings(key, value) VALUES
  ('default_fee_pct', '10'),
  ('platform_fee_tax_code', '"NL21"'),
  ('chat_retention_days', '2555'),          -- 7 years (fiscal retention); confirm with lawyer
  ('document_retention_days', '2555'),
  ('verification_doc_retention_days', '1095'),
  ('warranty_months_default', '12'),
  ('offer_min_valid_days', '3'),
  ('legal_entity', '{"name":"[Davylen B.V. — in te vullen]","kvk":"[KVK-nummer]","btw":"[BTW-id]","address":"[Adres]","email":"[contact e-mail]","phone":"[telefoon]","dsa_contact":"[DSA-contactpunt e-mail]"}');

INSERT INTO plans(code, name, price_month_cents, fee_pct, max_crews, max_members, features, sort) VALUES
  ('free', 'Free', 0, NULL, 1, 2, '{"invites_per_job":3,"priority_listing":false}', 1),
  ('pro', 'Pro', 2900, 9.00, 5, 10, '{"invites_per_job":15,"priority_listing":true}', 2),
  ('business', 'Business', 7900, 8.00, NULL, NULL, '{"invites_per_job":50,"priority_listing":true,"exports":true}', 3);

INSERT INTO tax_rules(code, rate_pct, reverse_charge, description, invoice_note, needs_confirmation) VALUES
  ('NL21', 21, false, '{"nl":"Btw 21% (algemeen tarief)","en":"VAT 21% (standard rate)"}', NULL, NULL),
  ('NL9', 9, false, '{"nl":"Btw 9% — alleen arbeidskosten voor schilderen/stukadoren van woningen ouder dan 2 jaar","en":"VAT 9% — labour only, painting/plastering of dwellings older than 2 years"}', NULL,
     'nine_pct_conditions'),
  ('VERLEGD', 0, true, '{"nl":"Btw verlegd (verleggingsregeling onderaanneming)","en":"VAT reverse-charged (Dutch subcontracting scheme)"}', 'Btw verlegd', 'reverse_charge_conditions');

INSERT INTO categories(code, names, sort) VALUES
  ('interior', '{"nl":"Binnenschilderwerk","en":"Interior painting","es":"Pintura interior","de":"Innenanstrich","fr":"Peinture intérieure","ro":"Vopsitorie interioară","ru":"Интерьеры","uk":"Інтер''єри","pl":"Wnętrza"}', 1),
  ('facade', '{"nl":"Gevels","en":"Facades","es":"Fachadas","de":"Fassaden","fr":"Façades","ro":"Fațade","ru":"Фасады","uk":"Фасади","pl":"Elewacje"}', 2),
  ('decorative', '{"nl":"Decoratieve afwerking","en":"Decorative finishes","es":"Acabados decorativos","de":"Dekorative Oberflächen","fr":"Finitions décoratives","ro":"Finisaje decorative","ru":"Декоративная отделка","uk":"Декоративне оздоблення","pl":"Wykończenia dekoracyjne"}', 3),
  ('restoration', '{"nl":"Restauratie","en":"Restoration","es":"Restauración","de":"Restaurierung","fr":"Restauration","ro":"Restaurare","ru":"Реставрация","uk":"Реставрація","pl":"Renowacja"}', 4),
  ('wood', '{"nl":"Houtwerk en kozijnen","en":"Woodwork and frames","es":"Carpintería y marcos","de":"Holzarbeiten und Rahmen","fr":"Boiseries et châssis","ro":"Tâmplărie și rame","ru":"Деревянные элементы и рамы","uk":"Дерев''яні елементи та рами","pl":"Stolarka i ramy"}', 5);
