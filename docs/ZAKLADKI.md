# Zakładki — pliki i zasady stałe

Przeniesione dosłownie z `CLAUDE.md` (sekcja 5) 29.10, żeby nie ładowały się w każdej sesji.
**Przed zmianą w zakładce przeczytaj jej punkt**, a przy 06–09 także jej dokument (`CLAUDE.md`, sekcja 12).
Zasady wspólne (zasady domu, Allegro, Anthropic) zostają w `CLAUDE.md`.

- **01 Tytuły** (`components/title-optimizer.tsx`, `lib/anthropic.ts`): strażnik 75 znaków (maks. 2 poprawki, dłuższa odrzucona); odmowa modelu = błąd oferty (`model_refusal`); tryb ręczny bez AI; import par tylko po nagłówku („Nr” przegrywa z „ID oferty”, nie SKU); `systemPrompt` ≤ 12 000 znaków; podbicie `DEFAULT_SYSTEM_PROMPT_VERSION` (`lib/prompt.ts`) kasuje własne prompty zespołu zapisane w przeglądarkach — tylko za zgodą; zapis ≤ 25 na żądanie.

- **02 Kopiowanie** (`components/offer-copy.tsx`, `copyOffers`): ustawienia konta docelowego: ID wskazane → nazwa → jedyna pozycja → odmowa, NIGDY „pierwsza z wielu”; ≤ 20 na żądanie, ≤ 30 na przebieg, nadwyżka zostaje w polu; brak `publication.status` = „nieznany”.

- **03 Wyłączanie** (`components/offer-disable.tsx`, `/api/allegro/publication` ≤ 2000): HARD_END = kopia stanów best-effort → `FIXED 0` → END (zero nie nadpisuje kopii); RESTORE_STOCK tylko z kopii, nigdy nie zgaduj ilości.

- **04 Analiza zaśmieconych ofert** (`components/offer-cleanup.tsx`, `lib/image-*.ts`, `/api/cleanup/*`): tryb „tylko infografiki” domyślny (wariant `/s512/`; napis NA opakowaniu to nie infografika); ≤ 5 ofert na żądanie, bramka kosztu od 5 ofert; awaria = „bez oceny”; automatycznie do usunięcia tylko `VIOLATION`; zostaje min. 1 zdjęcie, miniatura z osobną zgodą; podmiana per zdjęcie, usuwanie checkboxami; typ pliku z bajtów, kontrole przed wgraniem.

- **05 Opisy** (`components/offer-description-edit.tsx`, `lib/allegro-description-html.ts`, `lib/offer-description.ts`, `lib/description-*.ts`): HTML tylko `h1 h2 p ul ol li b br`; nieruszane elementy bajt w bajt; nieznany typ elementu = odmowa; obrazy bez zmian (wyjątek: `replaceDescriptionImage`, jedna wskazana pozycja); AI widzi tylko elementy TEXT; ochrona wariantów — miękka bramka z checkboxem per oferta, twarde nie do obejścia. Edytor `RichText` (`components/description-visual-editor.tsx`) jest jeden, wspólny z 07 — nie twórz kopii; jego pułapki: archiwum, sekcja 7.

- **06 Duplikaty** (`components/offer-duplicates.tsx`, `lib/dedup-*.ts`): zero AI; tylko ACTIVE/ACTIVATING (brak statusu nie wyklucza); `DO_WERYFIKACJI` tylko zestaw/gratis/„+ słowo”, sprzeczny wariant (oba tytuły, różne), kilka EAN-ów — inny tytuł i cena to informacja (D-29); tylko END; „zamknięte” wyłącznie `CLOSE_CONFIRMED`; D-28: sprzedane → wizyty → obserwujący, nic przy remisie / braku danych / zestawie, nigdy cała grupa; jedno żądanie ≤ 200, dosprawdzanie odczytem ~2 min, END ponownie tylko na klik; skan: porcje po kolei, 6 odczytów naraz, 429 → cała porcja `rate_limited` i ponowienie po 60 s (Allegro blokuje aplikację na minutę). Zmiana w `lib/dedup-*.ts` MUSI przejść `dedup-regression` bez `--update`.

- **07 Dodatkowe akapity** (`components/offer-blocks.tsx`, `lib/content-blocks*.ts`): projektowane POD WYCOFYWANIE; zapis przez `verifyOnlyChange`; rozpoznanie po treści (`sectionFingerprint`, własny SHA-256 — nie podmieniaj); przy niejednoznaczności opis NIETKNIĘTY (także gdy sekcja ze zdjęciem bloku ma > 2 elementy albo blok jest jedyną sekcją — `docs/blocks/DECISIONS.md` D-8, D-10); NIGDY przywracanie starej kopii jako wycofanie; najpierw opis, potem galeria (dokładny adres, nigdy miniatura, nigdy 0 zdjęć). Oryginał zdjęcia bloku w magazynie ≤ 700 kB (`MAX_BLOCK_SOURCE_BYTES`), bo Allegro kasuje nieużyty plik — `ensureBlockImage` wgrywa go ponownie.

- **08 Poprawa miniatur** (`components/thumbnail-fix.tsx`, `lib/thumbnail-*.ts`, `config/allegro-image-rules.json`): o bieli rozstrzygają piksele (RGB 255); płatna ocena za przełącznikiem „Włącz płatne funkcje”; ścieżki A kolejność / B białe tło w Workerze / C karta produktu; zakaz modeli generatywnych; publikacja trasami 09.

- **09 Zdjęcia po EAN** (`components/ean-photos.tsx`, `components/ean-photo-editor.tsx`, `lib/ean-*.ts`, `/api/ean-photos/*`): własny indeks EAN w Upstash (cron + przyrost); plik wgrywany osobno na każde konto tuż przed zapisem; ≤ 10 ofert i 1 plik ≤ 4 MB na żądanie; `apply` przyjmuje tylko `*.allegroimg.com`; „jedno zdjęcie główne = jeden EAN”; „Cofnij” odmawia po późniejszej zmianie galerii.
