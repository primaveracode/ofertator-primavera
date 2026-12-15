# Mapa funkcji Ofertatora — audyt 10.12.2026 (commit `7341adf`)

Szczegóły (UI → trasa → `lib/` → Allegro/Anthropic → potwierdzenie → komunikat, z plik:linia) są w czterech częściach:
[A — 01, 02, konta i logowanie](mapa/A-01-02-wspolne.md) · [B — 03, 06, 10](mapa/B-03-06-10.md) ·
[C — 04, 05, 07](mapa/C-04-05-07.md) · [D — 08, 09, cron](mapa/D-08-09-cron.md).
Części A–D powstały z czytania kodu (podejrzenia); statusy niżej opierają się na dowodach uruchomionych w audycie.

## Liczby
- Zakładki: **10** (`components/main-tabs.tsx`: 01 Tytuły, 05 Opisy, 07 Akapity, 04 Analiza, 08 Miniatury, 09 Zdjęcia po EAN,
  02 Kopiowanie, 03 Wyłączanie, 06 Duplikaty, 10 Wznawianie) + elementy wspólne (konta, logowanie, ustawienia) + cron.
- Trasy API: **57** (`app/api/**/route.ts`), w tym 1 cron (`/api/cron/ean-index`, `vercel.json` `15 2 * * *`).
- Funkcje w mapie: **100** (A 26, B 25, C 29, D 20).
- Funkcje zapisujące do Allegro: **25** (01 zapis tytułów; 02 kopiowanie; 03 ×4; 04 usuwanie, podmiana, podmiana w opisie,
  przywracanie zdjęć i opisów; 05 zapis i przywracanie; 06 zamykanie, ponowne zamykanie, przywracanie; 07 dodanie,
  aktualizacja, wycofanie; 08/09 publikacja i „Cofnij”) + 7 tras płatnego AI (optimize, cleanup/analyze, descriptions/preview AI,
  dedup/ai, dedup/ai-verify, thumbnails/classify ×3 źródła).
- Pliki testów: **59** (`tests/*.test.js`) — wszystkie na liście `scripts/run-tests.mjs`; 31 „czystych”, 28 serwerowych.

## Trasy bez UI, trasy bez testu, nieużywane funkcje
- Trasy bez przycisku w UI: brak martwych tras zapisu; 4 GET bez bezpośredniego przycisku (montowanie komponentów) — mapa C §4.
- **Trasy, których żaden test nie wywołuje (19):** `allegro/{publication, accounts, auth, copy-settings, status}`, `auth/status`,
  `blocks/{apply, remove, applications, image, library}`, `dedup/{end, verify, restore, offers, promo, audit, candidates}`, `models`
  (grep `tests/*.test.js`; `dedup/end` nie jest nawet w `tests/tsconfig.server.json`).
- Moduły `lib/` nigdy nie ładowane przez testy: `export-blocks`, `session-state`, `thumbnail-fix-worker`, `thumbnail-worker`,
  `upload-blob`, `utils`.
- Eksporty żyjące tylko w testach: `readCopyJournalIds` (dziennik kopii 02 — nikt go nie czyta), `readIndexRecords`,
  `sieveThumbnail`, `ANALYSIS_VARIANT`, `clearProductMemo` (mapy A §4, D §4).
- Funkcja „Nowe duble” (06) i strażnik blokady — usunięte 23.11 / 03.12 (`main-tabs.tsx:89-90`); trop z 19.11 nie do sprawdzenia.

## Status każdej funkcji
Legenda: **DOPIĘTA** — działa, reguły spełnione, test celowany istnieje i przechodzi (punkt 8 dowiedziony mutacją tylko tam,
gdzie podano); **CZĘŚCIOWO** — działa, ale ma potwierdzone znalezisko albo lukę; **NIE DZIAŁA**; **NIESPRAWDZONA** — nie
uruchomiona w audycie (powód w kolumnie). ID znalezisk — `RAPORT.md` §3.

| ID | Zak. | Funkcja | Status | Dowód | Czego brakuje |
|---|---|---|---|---|---|
| A:F1 | 01 | Optymalizuj tytuły (AI) | CZĘŚCIOWO | `optimize-route` ✓; przeglądarka bez klucza: czytelny błąd, 0 połączeń na zewnątrz | bramka kosztu dopiero > 25 tytułów (celowe, D7); bez klucza HTTP 500 (D6); realny model niesprawdzony |
| A:F2 | 01 | Ponów wiersz (AI) | NIESPRAWDZONA | — | podejrzenie: omija bramkę kosztu (mapa A) |
| A:F3 | 01 | Przerwij | NIESPRAWDZONA | — | — |
| A:F4 | 01 | Edytuj ręcznie | CZĘŚCIOWO | przeglądarka: 93/75 zablokowane, „Do zapisu 0” (zrzut `01-tytul-93-znaki.jpg`) | wiersz bez tytułu znika bez komunikatu (D5); brak testu komponentu |
| A:F5 | 01 | Importuj z pliku | NIESPRAWDZONA | — | — |
| A:F6 | 01 | Kopiuj / Eksport CSV | NIESPRAWDZONA | — | — |
| A:F7 | 01 | Zapisz na Allegro | CZĘŚCIOWO | dryRun ×6 wariantów = 0 zapisów, 75 zn. zapis / 76 odmowa (`audyt-trasy`); `title-save` ✓; mutacje M1-save i M5 — RAPORT §1 | tytuł NFD odrzucany (D3); zapis na wspólne aktywne konto (D2) |
| A:F8 | wsp. | Lista modeli | CZĘŚCIOWO | przeglądarka 200 | brak testu trasy |
| A:F9 | wsp. | Klucz Anthropic (zapis/usuń) | CZĘŚCIOWO | GET 200; testy odwołują się do trasy | zapis klucza niesprawdzony (nie wpisuję kluczy) |
| A:F10 | wsp. | Sprawdź klucz | CZĘŚCIOWO | `anthropic-key-check` ✓ | realne Anthropic — NIESPRAWDZONE |
| A:F11 | 02 | Wybierz z listy | CZĘŚCIOWO | trasa `allegro/offers` działa w przeglądarce (06, 10) | brak testu trasy dla 02 |
| A:F12 | 02 | Ustawienia konta docelowego | NIESPRAWDZONA | 1 konto w atrapie | trasa bez testu; reguła „nie pierwsze z wielu” — tylko czytanie kodu (mapa A §3) |
| A:F13 | 02 | Sprawdź bez kopiowania | CZĘŚCIOWO | dryRun ×6 = 0 zapisów (`audyt-trasy`) | **mutacja M1-copy przeżyła** — żaden test pakietu nie pilnuje domyślnego dryRun trasy (T1) |
| A:F14 | 02 | Kopiuj oferty | CZĘŚCIOWO | pułap 31 → 400 `too_many_offers`, 0 żądań; `copy-offers` ✓ | `publish:"false"` aktywuje (W7); status „aktywna” z odpowiedzi POST, bez odczytu nowej oferty (W8) |
| A:F15 | 02 | Ponów nieudane | CZĘŚCIOWO | jak A:F14 | jak A:F14 |
| A:F16 | 02 | Przerwij | NIESPRAWDZONA | — | — |
| A:F17 | 02 | Import/eksport | NIESPRAWDZONA | — | — |
| A:F18 | wsp. | Logowanie do Allegro (OAuth) | NIESPRAWDZONA | wymaga prawdziwego Allegro | ręcznie: zaloguj konto sandbox |
| A:F19 | wsp. | Przełącz konto | CZĘŚCIOWO | przeglądarka: konto atrapy aktywne | trasa `accounts` bez testu |
| A:F20 | wsp. | Zmień nazwę konta | NIESPRAWDZONA | — | — |
| A:F21 | wsp. | Usuń konto | NIESPRAWDZONA | — | — |
| A:F22 | wsp. | Status połączenia | CZĘŚCIOWO | 200 w przeglądarce | brak testu trasy |
| A:F23 | wsp. | Odświeżanie tokenu | DOPIĘTA | `token-refresh-lock` ✓ (withLock + getAccountByIdFresh) | mutacja nie robiona |
| A:F24 | wsp. | Logowanie do aplikacji | DOPIĘTA | `auth-login` 23 ✓ (limit, CSRF, sesje) | — |
| A:F25 | wsp. | Wylogowanie / wszystkie urządzenia | DOPIĘTA | `auth-login` ✓ | — |
| A:F26 | wsp. | Bramka `proxy.ts` | DOPIĘTA | `auth-login` ✓; wyjątek tylko dokładnie `/api/cron/ean-index` (kod) | — |
| B:F1 | 03 | Zakończ oferty | CZĘŚCIOWO | dryRun ×6 = 0 zapisów; pułap 2001 → 400; PUT 503 = „nieznany” ✓ | **fałszywy sukces bez odczytu kontrolnego (K1)**; mutacja M1-publication przeżyła (T1) |
| B:F2 | 03 | Przywróć oferty | CZĘŚCIOWO | przeglądarka: dialog, dwuklik = 1 żądanie; atrapa: PUT + status + tasks, 0 GET oferty | brak trybu próbnego (W2), brak historii (W3), brak odczytu (K1) |
| B:F3 | 03 | Trwałe wyłączenie | CZĘŚCIOWO | `stock-restore` ✓ (kopia przed zerowaniem) | END bez odczytu (K1) |
| B:F4 | 03 | Przywróć stany | CZĘŚCIOWO | brak kopii → nie zgaduje ✓ | **wraca stara ilość po wyprzedaniu (K2)** |
| B:F5 | 03 | Ponów nieudane | CZĘŚCIOWO | jak B:F1 | jak B:F1 |
| B:F6 | 03 | Wybierz z listy | CZĘŚCIOWO | trasa działa (przeglądarka) | brak testu w 03 |
| B:F7 | 03 | Import/eksport | NIESPRAWDZONA | — | — |
| B:D1 | 06 | Szukaj duplikatów w ID | CZĘŚCIOWO | `dedup-fetch`, `dedup-regression` ✓ | trasa `dedup/offers` bez testu |
| B:D2 | 06 | Kandydaci z indeksu | CZĘŚCIOWO | `dedup-candidates` ✓ (logika) | trasa bez testu wywołania |
| B:D3 | 06 | Skanuj całe konto | CZĘŚCIOWO | przeglądarka: 6 ofert, 0 zapisów, błędne EAN-y poprawnie odrzucone | trasa bez testu |
| B:D4 | 06 | Pobierz ponownie nieudane | NIESPRAWDZONA | — | — |
| B:D5 | 06 | Oceń niepewne (AI) | CZĘŚCIOWO | `dedup-ai-routes` 18 ✓ (bramka, koszt) | realny model niesprawdzony |
| B:D6 | 06 | Zweryfikuj duble (AI) | CZĘŚCIOWO | jw. | jw. |
| B:D7 | 06 | Tryb próbny zamykania | CZĘŚCIOWO | `/api/dedup/end` dryRun ×6 = 0 zapisów (`audyt-trasy`); `dedup-end` ✓ | **mutacja M1-dedup-end przeżyła** — domyślny dryRun trasy bez testu (T1) |
| B:D8 | 06 | Zakończ zaznaczone | CZĘŚCIOWO | CLOSE_CONFIRMED tylko po odczycie (`dedup-end`; mutacja M2); pułap 201 → 400 | zestaw zamykany przy zgodzie na niepewne (W6); trasa bez testu w pakiecie |
| B:D9 | 06 | Kończ mimo progu | CZĘŚCIOWO | `dedup-end` ✓ | trasa bez testu |
| B:D10 | 06 | Sprawdź stan | CZĘŚCIOWO | logika w `dedup-end` | trasa `dedup/verify` bez testu |
| B:D11 | 06 | Zakończ ponownie | CZĘŚCIOWO | jak B:D8 | jak B:D8 |
| B:D12 | 06 | Przywróć zakończone | CZĘŚCIOWO | dryRun ×6 = 0 zapisów (`audyt-trasy`) | **mutacja M1-dedup-restore przeżyła** (T1) |
| B:D13 | 06 | Lista wyjątków | DOPIĘTA | test trasy ✓; GET 200 w przeglądarce | — |
| B:D14 | 06 | Dziennik decyzji | CZĘŚCIOWO | — | trasa `dedup/audit` bez testu |
| B:D15 | 06 | Eksporty | NIESPRAWDZONA | — | — |
| B:R1 | 10 | Szukaj (wznawianie) | DOPIĘTA | `republish-search` ✓ (0 zapisów); przeglądarka: 2 z 6, poprawnie (zrzut `10-wznawianie-wynik.jpg`) | — |
| B:R2 | 10 | Dosprawdzanie w tle | CZĘŚCIOWO | `ean-index-sync` ✓; sync 200 w przeglądarce | — (bez testu UI) |
| B:R3 | 10 | Przerwij / filtr | NIESPRAWDZONA | filtr kont widoczny | — |
| C:F1 | 04 | Analizuj oferty | CZĘŚCIOWO | `analyze-exclusion`, `infographic-analysis` ✓; UI domyślnie infografiki (przeglądarka) | warianty NIVEA idą do modelu (W4); serwer bez `mode` = pełny ruleset (D4) |
| C:F2 | 04 | Ponów niesprawdzone | CZĘŚCIOWO | jak C:F1 | jak C:F1 |
| C:F3 | 04 | Wczytaj zdjęcia | CZĘŚCIOWO | test trasy ✓ | — |
| C:F4 | 04 | Usuń zaznaczone zdjęcia | DOPIĘTA | `cleanup-remove` 61 ✓; mutacja M1-cleanup-remove złapana | — |
| C:F5 | 04 | Ponów nieudane | CZĘŚCIOWO | jak C:F4 | brak testu UI |
| C:F6 | 04 | Podmień zdjęcie | CZĘŚCIOWO | test trasy `cleanup/replace` ✓ | podejrzenie P16 (mapa C) niesprawdzone |
| C:F7 | 04 | Podmień w opisie | CZĘŚCIOWO | test trasy ✓ | podejrzenie P24 (brak sprawdzenia wymiarów) niesprawdzone |
| C:F8 | 04 | Przywróć poprzednie zdjęcia | DOPIĘTA | `image-restore-plan` 42 ✓; mutacja M1-cleanup-backups złapana | — |
| C:F9 | 04 | Przywróć poprzednie opisy | CZĘŚCIOWO | test trasy ✓ | ten sam mechanizm co W1 (może zdjąć blok 07) |
| C:F10 | 04 | Eksport | DOPIĘTA | `export-cleanup` 9 ✓ | — |
| C:F11 | 04 | Przywracanie multipaku | NIESPRAWDZONA | — | — |
| C:F12 | 04/07 | Wybór wersji na białym tle | NIESPRAWDZONA | — (Worker w przeglądarce) | — |
| C:F13 | 05 | Podgląd (ręczny) | CZĘŚCIOWO | `description-logic` ✓ | brak testu UI |
| C:F14 | 05 | Podgląd AI | CZĘŚCIOWO | — | model spoza listy po cichu zamieniany (D8); realny model niesprawdzony |
| C:F15 | 05 | Zapisz w Allegro | DOPIĘTA | `descriptions-write` 20 ✓; mutacja M1-desc-apply złapana | — |
| C:F16 | 05 | Przywróć poprzednie opisy | CZĘŚCIOWO | `descriptions-write` ✓; mutacja M1-desc-restore złapana | **kasuje blok z 07 bez ostrzeżenia, ewidencja kłamie (W1)** |
| C:F17 | 05 | Eksport | NIESPRAWDZONA | — | — |
| C:F18 | 07 | Biblioteka bloków | CZĘŚCIOWO | przeglądarka: pusty stan z instrukcją | trasa bez testu |
| C:F19 | 07 | Zapisz blok | NIESPRAWDZONA | — | — |
| C:F20 | 07 | Zdjęcie bloku | NIESPRAWDZONA | — | podejrzenie P19 (typ z przeglądarki) |
| C:F21 | 07 | Archiwizuj | NIESPRAWDZONA | — | podejrzenie P8 (nieodwracalne) |
| C:F22 | 07 | Dodaj blok | CZĘŚCIOWO | `blocks-apply` 20 ✓ | po zapisie sprawdzana tylko obecność bloku (W10); trasa bez testu, **mutacja M1-blocks-apply przeżyła** (T1) |
| C:F23 | 07 | Zastosowania | NIESPRAWDZONA | — | trasa bez testu |
| C:F24 | 07 | Wycofaj blok | CZĘŚCIOWO | `blocks-apply` ✓ | przy niejednoznaczności wycina zgadniętą sekcję (W9); trasa bez testu, **mutacja M1-blocks-remove przeżyła** (T1) |
| C:F25 | 07 | Zaktualizuj blok | DOPIĘTA | test trasy `blocks/update` ✓; mutacja M1-blocks-update złapana | — |
| C:F26 | 07 | Sprawdź niepotwierdzone | CZĘŚCIOWO | test trasy `blocks/verify` ✓ | — |
| C:F27 | 07 | Usuń wpis z ewidencji | NIESPRAWDZONA | — | — |
| C:F28 | 07 | Wczytaj wszystkie oferty | NIESPRAWDZONA | — | podejrzenie P22 (obcięcie 4000) |
| C:F29 | 07 | Eksport | NIESPRAWDZONA | — | — |
| D:F1 | 08 | Skan (lista) | CZĘŚCIOWO | `thumbnail-routes` 49 ✓ | skan w przeglądarce nieklikany |
| D:F2 | 08 | Galerie | CZĘŚCIOWO | jw. | — |
| D:F3 | 08 | Sprawdź treść miniatur (AI) | CZĘŚCIOWO | przełącznik płatnych funkcji domyślnie wyłączony (przeglądarka) | realny model niesprawdzony |
| D:F4 | 08 | Oceń modelem (AI) | CZĘŚCIOWO | jw. | jw. |
| D:F5 | 08 | Przygotuj poprawki (karta) | CZĘŚCIOWO | test trasy `thumbnails/catalog` ✓ | — |
| D:F6 | 08 | Oceń zdjęcia kart (AI) | CZĘŚCIOWO | jw. | — |
| D:F7 | 08 | Poprawka w przeglądarce (ORT) | NIESPRAWDZONA | ORT 1.30.0 i 26 781 914 B zgodne wszędzie (sprawdzone) | samo przetwarzanie nieuruchomione |
| D:F8 | 08 | Publikuj — próba | CZĘŚCIOWO | `ean-photo-apply`, `thumbnail-publish` ✓ | NIVEA nie sprawdzana na serwerze (W5) |
| D:F9 | 08 | Publikuj | CZĘŚCIOWO | jw.; 08 idzie trasami 09 (kod) | W5 |
| D:F10 | 08/09 | Cofnij — próba | CZĘŚCIOWO | test trasy ✓ | — |
| D:F11 | 08/09 | Cofnij | CZĘŚCIOWO | test trasy ✓; mutacja M1-ean-undo złapana | duplikat w żądaniu → historia „pominięto” (D9) |
| D:F12 | 08/09 | Historia | CZĘŚCIOWO | 200 w przeglądarce | — |
| D:F13 | 09 | Indeks — synchronizacja | DOPIĘTA | `ean-index-sync` 20 ✓; przeglądarka: indeks 6/6 z atrapy | — |
| D:F14 | 09 | Stan indeksu | DOPIĘTA | test ✓; przeglądarka | — |
| D:F15 | 09 | Szukaj po ofercie | CZĘŚCIOWO | test trasy ✓ | nieklikane |
| D:F16 | 09 | Szukaj po linii | CZĘŚCIOWO | `ean-index-search` 14 ✓ | nieklikane |
| D:F17 | 09 | Odśwież z Allegro | CZĘŚCIOWO | test trasy ✓ | — |
| D:F18 | 09 | Zmień zdjęcia (prepare) | CZĘŚCIOWO | `ean-photo-prepare` 10 ✓ | — |
| D:F19 | 09 | Opublikuj | DOPIĘTA | `ean-photo-apply` 34 ✓; mutacja M1-ean-apply złapana | — |
| D:F20 | cron | Nocna synchronizacja | DOPIĘTA | test ✓ (bez sekretu 503, zły nagłówek 401); mutacja M8 — RAPORT §1 | — |
