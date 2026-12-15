# Raport z niezależnego audytu funkcji Ofertatora Primavera

Data: 10.12.2026. Commit: `7341adf` (gałąź `main`, kopia audytowa w osobnym worktree, bez `.env.local` i `.data/`).
Zero połączeń z prawdziwym Allegro, Anthropic, Upstash i Vercel: każde uruchomienie szło przez blokadę sieci
`audyt/testy/siec-blokada.cjs`, która wywala proces przy połączeniu poza localhost. Kod aplikacji i testy — bez zmian
(`git status` = tylko `audyt/`). Dowody: `audyt/logi/`, `audyt/testy/`, `audyt/zrzuty/`, mapa: `audyt/MAPA.md`.

## 1. Werdykt

| Pytanie | Odpowiedź |
|---|---|
| **Testy przechodzą?** | **TAK.** `npm test`: 59 z 59 plików zaliczonych, 0 niezaliczonych, 0 pominiętych (≈ 2160 przypadków; 8 plików nie podaje liczby). Trzy kolejne przebiegi identyczne. `tsc --noEmit` 0, lint 0, `npm run build` 0 — wszystkie bez ostrzeżeń. `npm ci` 0 (ostrzeżenia: przestarzały eslint 9.39.5, 2 niezatwierdzone skrypty instalacyjne). |
| **Zielony wynik jest prawdziwy?** | Tak: każdy plik z `tests/` jest uruchamiany, brak `.only/.skip`, celowo czerwony test (zwykły i asynchroniczny) daje kod 1, `dedup-regression` przechodzi bez `--update`. |
| **Testy łapią błędy?** | **4 z 8** celowych usterek (szczegóły §4): łapią 2 (brak potwierdzenia = sukces), 5 (limit 75→80), 7 (NIVEA), 8 (cron). Częściowo: 1 (dryRun — 8 z 14 tras; przeżywa w 02 kopiowanie, 03 wyłączanie, 06 zamykanie i przywracanie, 07 dodawanie i wycofywanie bloku) i 4 (pułap — łapany w 06, nie w 02 i 03). Wcale: 3 (5xx na PUT = sukces) i 6 (ochrona zestawów w 06). |
| **Funkcje (100)** | **15 dopiętych, 60 częściowo, 0 niedziałających, 25 niesprawdzonych** (lista: `MAPA.md`). |
| **Czy można dziś bezpiecznie używać?** | **Tak, z wyjątkiem 03 „Wyłączanie ofert”**: raport „Potwierdzone” nie jest potwierdzony odczytem oferty (K1), a „Przywróć stany magazynowe” może przywrócić nieaktualną ilość towaru, którego już nie ma (K2). Do czasu poprawki: po END/ACTIVATE w 03 sprawdzić kilka ofert w Allegro, a „Przywróć stany” używać tylko dla ofert, które od trwałego wyłączenia nie sprzedały się do zera. Ostrożnie też z „Przywróć poprzednie opisy” (05/04) na ofertach z blokiem z 07 (W1). |

## 2. Funkcje

Pełna tabela 100 funkcji (zakładka | funkcja | status | dowód | czego brakuje) jest w **`audyt/MAPA.md` → „Status każdej funkcji”** —
nie powielam jej tutaj, żeby była jedna wersja. Skrót per zakładka:

| Zakładka | Dopięte | Częściowo | Niesprawdzone | Najważniejsze |
|---|---|---|---|---|
| 01 Tytuły | 0 | 3 | 4 | limit 75 działa na serwerze; NFD odrzucane (D3); zapis na wspólne aktywne konto (D2) |
| 02 Kopiowanie | 0 | 4 | 3 | `publish:"false"` aktywuje (W7); brak odczytu nowej oferty (W8); dryRun trasy bez testu (T1) |
| 03 Wyłączanie | 0 | 6 | 1 | **K1, K2**; brak trybu próbnego (W2) i historii (W3) |
| 04 Analiza (+ wybór białego tła) | 3 | 7 | 2 | warianty NIVEA do modelu (W4) |
| 05 Opisy | 1 | 3 | 1 | przywrócenie kasuje blok z 07 (W1) |
| 06 Duplikaty | 1 | 12 | 2 | zestaw zamykany przy zgodzie na „niepewne” (W6); ochrona zestawów bez testu (T1) |
| 07 Akapity | 1 | 4 | 7 | niejednoznaczność → zgadywanie (W9); po zapisie sprawdzana tylko obecność bloku (W10) |
| 08 Miniatury | 0 | 8 | 1 | NIVEA przy publikacji tylko w przeglądarce (W5) |
| 09 Zdjęcia po EAN (+ wspólne 08/09) | 3 | 7 | 0 | duplikat w „Cofnij” psuje historię (D9) |
| 10 Wznawianie | 1 | 1 | 1 | działa, tylko odczyt (sprawdzone w przeglądarce i teście) |
| Wspólne + cron | 5 | 5 | 3 | logowanie, sesje, odświeżanie tokenu, cron — dopięte |

## 3. Znaleziska (od najpoważniejszych)

Oznaczenia: **nowe** / **znane otwarte** / **oznaczone jako naprawione (lub opisane jako działające), a nadal występuje** —
wg `docs/DZIENNIK.md`, `docs/AUDYT_2026-11-10.md`, `docs/archiwum/PLAN_NAPRAW_2026-10.md`, `Stan.md` (czytane dopiero w Fazie 5).
Każde znalezisko krytyczne i ważne odtworzono dwa razy (testy z `audyt/testy/` uruchomione ponownie o 14:45 — wynik identyczny).
Niezależny subagent weryfikujący przerwał pracę na limicie użycia; zamiast niego krytycznie przeczytałem kod testów 1–3
(ocena realności scenariusza w opisie każdego znaleziska).

### KRYTYCZNE

**K1 — 03: „Zakończono / Przywrócono — Potwierdzone” bez odczytu oferty (fałszywy sukces).** · nowe
- Co widzi użytkownik: po „Zakończ oferty” / „Przywróć oferty” / „Ponów” kafelek „Potwierdzone: N”, choć nikt nie sprawdził,
  czy oferta naprawdę zmieniła status. Gdy Allegro zgłosi zadanie jako udane, a oferta zostanie aktywna, raport i tak mówi „ok”.
- Gdzie: `lib/publication-outcome.ts:427-454` (`offerResultsFromTasks`: „ok” wyłącznie z zadania), `lib/allegro.ts:3569-3595`
  (`changeOffersPublication` — brak odczytu). Komunikat przy 5xx obiecuje „rozstrzygnie odczyt oferty” (`lib/allegro.ts:3327`),
  ale w 03 takiego odczytu nie ma. Dla porównania 06 robi odczyt (`verifyEnded`) i ma stan „ROZBIEŻNOŚĆ”.
- Odtworzenie: atrapa — oferta z zadaniem `SUCCESS`, ale bez zmiany statusu (`applyEnd:false`); POST `/api/allegro/publication`
  `{action:"END", dryRun:false}`.
- Dowód: `audyt/testy/audyt-trasy.test.js` „03 [REGUŁA: odczyt kontrolny]” → odpowiedź `success:1, status:"ok"`, oferta w atrapie
  `ACTIVE`, **0 × GET oferty** po poleceniu. W przeglądarce („Przywróć oferty”, zrzut `zrzuty/03-przywroc-oferty-wynik.jpg`):
  dziennik atrapy = 1 PUT + 1 GET statusu + 1 GET `/tasks`, zero odczytów ofert, a UI „Potwierdzone: 2”.
- Poprawka: po poleceniu odczyt `publication.status` każdej oferty (jak `verifyEnded` w 06, z budżetem czasu); „ok” tylko przy
  zgodnym statusie, inaczej „niepotwierdzone” / „rozbieżność”. Dotyczy END, ACTIVATE i etapu END w HARD_END.

**K2 — 03: „Przywróć stany magazynowe” przywraca nieaktualną ilość.** · znane otwarte (AUDYT_2026-11-10 M3, pakiet G — niezrobiony)
- Co widzi użytkownik: oferta, która po trwałym wyłączeniu i przywróceniu sprzedała się do 0, po kolejnym trwałym wyłączeniu
  i „Przywróć stany” dostaje z powrotem starą ilość (np. 5) — Allegro może sprzedać towar, którego nie ma.
- Gdzie: `lib/stock-backup-store.ts:96` (zero nie nadpisuje kopii), `:128-131` (przywracanie bierze najnowszą dodatnią).
- Odtworzenie: stan 5 → HARD_END → RESTORE_STOCK → sprzedaż do 0 → HARD_END → RESTORE_STOCK.
- Dowód: `audyt-trasy` „03 [REGUŁA RESTORE_STOCK nie zgaduje]” → stan w atrapie 5, raport „ok”.
- Zachowanie częściowo celowe: „zero nie nadpisuje kopii” chroni przed podwójnym HARD_END (test `stock-restore`), ale nie odróżnia
  „wyprzedane” od „wyzerowane przez nas”.
- Poprawka (jak w M3 z 10.11): znacznik „przywrócono” po RESTORE_STOCK; zero zapisane po takim znaczniku traktować jako realne;
  w dialogu pokazać ilość i datę kopii.

### WAŻNE

**W1 — 05 (i 04) „Przywróć poprzednie opisy” po cichu usuwa blok z 07, a ewidencja 07 dalej mówi „dodany”.** · nowe
- Użytkownik: przywraca opis sprzed swojej edycji w 05 — blok dodany później w 07 znika bez ostrzeżenia; 07 pokazuje APPLIED,
  a „Wycofaj” trafi w pustkę.
- Gdzie: `lib/offer-description.ts:633-713` (kopia sprzed bloku), 07 nie zapisuje kopii do magazynu opisów.
- Dowód: `audyt-zakladki` przypadek 1 → przywrócenie „ok”, 1 PATCH, blok zniknął, ewidencja APPLIED, komunikat bez słowa o bloku.
- Ocena: scenariusz realny (edycja → blok → przywrócenie); blok da się dodać ponownie z biblioteki, więc nie krytyczne.
- Poprawka: przed przywróceniem sprawdzić ewidencję 07 dla oferty; jeśli blok jest w opisie — ostrzeżenie w podglądzie i wybór
  „przywróć z zachowaniem bloku” (doklejenie bloku) albo aktualizacja ewidencji.

**W2 — 03 „Przywróć oferty” bez trybu próbnego i podglądu.** · opisane jako działające, a nie występuje (DZIENNIK 19.11:
„03 Przywróć oferty … ręcznie, z trybem próbnym i dialogiem”)
- Użytkownik: dialog „Przywrócić oferty? — Anuluj / Przywróć” i od razu zapis; dla ACTIVATE nie ma też wpisania liczby przy ≥ 25
  (celowo: „ACTIVATE to naprawa”, `components/offer-disable.tsx:438-443`).
- Dowód: `offer-disable.tsx:350-368` (zawsze `dryRun:false`); przeglądarka — zrzut `zrzuty/03-przywroc-oferty-dialog-bez-trybu-probnego.jpg`.
  Dobre: podwójne kliknięcie „Przywróć” = 1 żądanie.
- Poprawka: dialog z podglądem (dryRun) jak w 06 „Przywróć zakończone”.

**W3 — 03 nie zapisuje historii (kto, kiedy, co zakończył / przywrócił).** · znane otwarte (DZIENNIK 19.11 „Luka: 03 ACTIVATE nie
zostawia trwałego śladu”) — trop z przeglądu 19.11 potwierdzony.
- Dowód: `audyt-trasy` „03 [trop 19.11]” → po END i ACTIVATE magazyn pusty.
- Poprawka: wpis dziennika per operacja (best-effort, jak dziennik 06).

**W4 — 04: zakaz NIVEA omijany przez warianty zapisu tytułu.** · nowe
- „NIVÉA Creme”, „NI​VEA krem” (znak zerowej szerokości), „ＮＩＶＥＡ krem” (pełna szerokość), „N I V E A krem” → po 1 wywołaniu
  modelu; „Nivea Men krem” poprawnie pominięta.
- Gdzie: `lib/analysis-exclusions.ts:31` (`/nivea(?!u)/i` bez normalizacji).
- Dowód: `audyt-zakladki` przypadek 5. Realność: niska–średnia (znak zerowej szerokości trafia się przy kopiowaniu tytułów).
- Poprawka: przed dopasowaniem NFKD, usunięcie znaków diakrytycznych, znaków zerowej szerokości i odstępów między literami.

**W5 — 08: zakaz NIVEA przy publikacji pilnuje tylko przeglądarka.** · nowe (ZAKLADKI.md sugeruje, że serwer pomija NIVEA)
- POST `/api/ean-photos/apply` z trybem 08 dla „Nivea Creme 150 ml”, `dryRun:false` → 1 PATCH galerii (`audyt-zakladki` przypadek 8).
- Wymaga spreparowanego żądania (UI 08 pomija NIVEA). Gdzie: `lib/ean-photo-apply.ts:~301` (serwer sprawdza zestawy, nie NIVEA).
- Poprawka: `analysisExclusionFor` w `validateApplyItem` dla trybu 08.

**W6 — 06: zgoda na „niepewne” zamyka też ZESTAW z innej grupy.** · nowe (zachowanie celowe w kodzie, sprzeczne z regułą)
- Dowód: `audyt-zakladki` przypadek 7 → bez zgody `set_needs_consent`; z `allowUnsure:true` + zgodą na całą grupę → CLOSE_CONFIRMED,
  oferta ENDED. Kod: `lib/dedup-apply.ts:898`, `:974` („Zestaw — tylko ze zgodą na niepewne”); checkbox w UI mówi tylko o ofertach
  niepewnych. Decyzja: §6, pytanie 3.

**W7 — 02: `publish:"false"` (napis) publikuje i aktywuje kopię.** · nowe
- `copy/route.ts:117` `Boolean(body.publish)`. Dowód: `audyt-trasy` → oferta utworzona jako ACTIVE + polecenie aktywacji.
- Przeglądarka wysyła wartość logiczną, więc dotyczy tylko spreparowanych żądań. Poprawka: `publish === true`.

**W8 — 02: status „aktywna” nowej kopii bez odczytu oferty.** · znane otwarte (pokrewne H1 z 10.11, inne miejsce)
- Dowód: `audyt-trasy` „02 odczyt nowej oferty” → wynik `status:"ACTIVE"`, **0 × GET** nowej oferty. Fałszywego statusu nie odtworzyłem.
- Poprawka: odczyt `publication.status` nowej oferty po aktywacji (jak K1).

**W9 — 07: wycofanie bloku przy niejednoznaczności wycina zgadniętą sekcję.** · nowe
- Opis [blok, tekst, blok], ewidencja wskazuje środek → wynik „ok”, wycięta pierwsza kopia bloku (`fingerprint-multi`), 1 PATCH.
- Gdzie: `lib/content-blocks-locate.ts:168-190`. Dowód: `audyt-zakladki` przypadek 2.
- Ocena: reguła „przy niejednoznaczności opis nietknięty” złamana; treść sprzedawcy nie ginie (obie kopie bloku identyczne).
- Poprawka: przy remisie odległości — status `manual`, zero PATCH.

**W10 — 07: po dodaniu bloku sprawdzana jest tylko obecność bloku.** · nowe
- Gdy zapisany opis różni się czymś więcej (np. zniknęła sekcja „Skład”), wynik i tak „ok”, ewidencja APPLIED.
- Gdzie: `lib/content-blocks-apply.ts:~365` (`verifyOnlyChange` przed zapisem, nie po). Dowód: `audyt-zakladki` przypadek 3
  (zmiana symulowana po PATCH-u — po stronie aplikacji ładunek jest sprawdzany przed wysłaniem, więc ryzyko ogranicza się
  do zmian po stronie Allegro lub równoległej edycji).
- Poprawka: po zapisie porównać odczytany opis z oczekiwanym (cały, nie tylko odcisk bloku).

### DROBNE
- **D1** `tests/dedup-regression.test.js:96-104` — gdy brak pliku wzorca, test sam go tworzy i przechodzi. Lepiej: błąd bez `--update`.
- **D2** 01 zapis tytułów idzie na wspólne „aktywne konto” serwera, żądanie nie niesie konta (`app/api/allegro/save/route.ts:111-113`);
  zmiana konta przez inną osobę w trakcie przekierowuje zapis (Allegro raczej odrzuci cudze ID).
- **D3** 01 tytuł 75 liter w NFD (litera + znak łączący, np. z macOS) odrzucany jako za długi (`lib/title.ts`, brak `normalize("NFC")`).
- **D4** 04 serwer bez `settings.mode` używa pełnego, droższego rulesetu (`app/api/cleanup/analyze/route.ts:107-110`; UI wysyła infografiki).
- **D5** 01 „Edytuj ręcznie”: wiersz bez tytułu znika z tabeli bez komunikatu (pole wklejania nietknięte).
- **D6** 01 bez klucza Anthropic `/api/optimize` zwraca 500 (komunikat czytelny, kod powinien być 4xx).
- **D7** 01 bramka kosztu AI dopiero powyżej 25 tytułów (`lib/title-cost.ts:17`) — celowe; reguła mówi o bramce przed każdym startem.
- **D8** 05 model spoza białej listy jest po cichu zamieniany na Haiku zamiast odmowy `model_not_allowed` (`lib/description-ai.ts:49-52`);
  koszt nie rośnie.
- **D9** 09 „Cofnij” z powtórzoną ofertą: 1 PATCH, ale historia zapisuje „pominięto” i nadal proponuje „Cofnij” (`audyt-zakladki` przypadek 9).
- **D10** 06 obalone: po odrzuconym END ofercie zostaje wyłączone wznawianie, ale raport mówi to wprost (przypadek 6 zielony).
- Trop z 19.11 „Nowe duble pokazuje stare pary” — nie do sprawdzenia: panel usunięty 23.11 (`components/main-tabs.tsx:89-90`, WDROZENIA 23.11).

## 4. Dziury w testach

Celowe usterki (Faza 4) — każda na osobnej kopii plików (`git archive` w scratchpadzie), cały `npm test` (dla dryRun grupa serwerowa),
plik przywracany od razu; repo nietknięte. Wyniki: `audyt/logi/mutacje-*.json`.

| # | Usterka (z promptu) | Gdzie | `npm test` | Wynik |
|---|---|---|---|---|
| 1 | `dryRun !== false` → `dryRun === true` | 14 tras zapisu, każda osobno | 8 czerwonych / 6 zielonych | **NIE w pełni**: złapane `allegro/save`, `cleanup/backups`, `cleanup/remove`, `descriptions/apply`, `descriptions/restore`, `blocks/update`, `ean-photos/apply`, `ean-photos/undo`; **przeżyły** `allegro/copy`, `allegro/publication`, `dedup/end`, `dedup/restore`, `blocks/apply`, `blocks/remove` |
| 2 | brak potwierdzenia = sukces (`VERIFICATION_PENDING` → `CLOSE_CONFIRMED`) | `lib/publication-outcome.ts` | czerwony (`publication-outcome`, `dedup-end`) | **TAK** |
| 3 | 5xx na PUT polecenia = sukces | `lib/allegro.ts` runOfferCommand | M3 (5xx traktowane jak przyjęte) zielony — w atrapie nierozróżnialne; **M3b (5xx liczone wprost jako sukces) zielony** | **NIE** |
| 4 | usunięty pułap | trasy 03, 02, 06 | 03 zielony, 02 zielony; 06 (trasa + `lib`) czerwony; 06 tylko trasa zielony (równoważne: `lib` pilnuje drugi raz) | **NIE w pełni** (03 i 02 bez testu pułapu) |
| 5 | limit tytułu 75 → 80 | `lib/title.ts` | czerwony (`optimize-route`) | **TAK** |
| 6 | wyłączona ochrona zestawów w 06 | `lib/dedup-apply.ts:898, 974` | zielony | **NIE** |
| 7 | usunięty zakaz NIVEA w `analyze` | `app/api/cleanup/analyze/route.ts:190` | czerwony (`analyze-exclusion`) | **TAK** |
| 8 | cron bez `CRON_SECRET` | `app/api/cron/ean-index/route.ts` | czerwony (`ean-index-sync`) | **TAK** |

Wynik: **4 z 8** w pełni złapane (2, 5, 7, 8); 1 i 4 — częściowo; 3 i 6 — wcale.
Te same ocalałe usterki puszczone na moje `audyt/testy/audyt-trasy.test.js` (`audyt/logi/mutacje-moje.json`): łapie **5 z 7**
(M1-copy, M1-publication, M3b, M4-publication, M4-copy); nie łapie M1-dedup-end i M1-dedup-restore — moje dane wejściowe
do tych tras odpadają na walidacji przed ścieżką zapisu (do poprawy przy przenoszeniu testu).
Przebieg usterek był raz przerwany (procesy zabite podczas przerwy w sesji); kopie przywrócono z HEAD i sprawdzono bajt po bajcie
przed powtórzeniem — repo nie było dotknięte.

Najważniejsze luki:
- **T1** Trasy zapisujące bez testu wywołania: `/api/allegro/publication`, `/api/dedup/{end,verify,restore}`, `/api/blocks/{apply,remove}`
  i 13 innych (`MAPA.md`). Skutek: domyślny `dryRun` i pułapy tych tras można zepsuć bez czerwonego testu (mutacje M1, M4).
- **T2** Ochrona zestawów w 06 (`lib/dedup-apply.ts:898/974`) — żaden test nie czerwienieje po jej wyłączeniu (M6).
- **T3** 5xx na PUT polecenia publikacji liczone jako sukces — zob. M3/M3b.
- **T4** Brak testów UI zakładek 08/09 i 03 (stany, podwójne kliknięcie) — sprawdzone tylko ręcznie w przeglądarce.

Testy z `audyt/testy/` warte przeniesienia na stałe (do `tests/` + `scripts/run-tests.mjs`):
- `audyt-trasy.test.js` — dryRun ×6 wariantów dla 7 tras, pułapy 03/02/06, 03: odczyt kontrolny, 5xx = stan nieznany, historia,
  RESTORE_STOCK po wyprzedaniu, 01: 75/76 znaków i NFD, 02: `publish:"false"`. (Wymaga dopisania `app/api/dedup/end/route.ts`
  do `tests/tsconfig.server.json` — w audycie przez `audyt/testy/tsconfig.audyt.json`.)
- `audyt-zakladki.test.js` — przypadki 1–10 (05↔07, 07 niejednoznaczność i odczyt po zapisie, 04 tryb domyślny i NIVEA, 06 zestawy
  i wznawianie, 08 NIVEA przy publikacji, 09 Cofnij z duplikatem, 05 biała lista).
Po poprawkach K1–W10 te testy powinny być zielone; dziś są czerwone tam, gdzie wskazują znaleziska.

## 5. Niesprawdzone (i jak sprawdzić ręcznie)
- **Prawdziwe Allegro** (wymaga konta): logowanie OAuth i odświeżanie tokenu na żywo, kopiowanie i aktywacja, zapis opisu, blok 07,
  publikacja 08/09 i „Cofnij”, ustawienia konta docelowego przy kilku pozycjach o tej samej nazwie. Ręcznie: konto sandbox, jedna
  oferta, po każdym zapisie otwórz `allegro.pl/oferta/{id}` (nie z listingu) i porównaj z raportem.
- **Prawdziwe Anthropic** (wymaga klucza): optymalizacja tytułów, analiza 04, AI w 05/06/08, limity czasu i 429. Ręcznie: 1–2 oferty,
  porównać koszt w dialogu z rozliczeniem w konsoli Anthropic.
- 25 funkcji UI oznaczonych NIESPRAWDZONA w `MAPA.md` (import/eksport plików, „Przerwij”, zarządzanie kontami i blokami, ORT w
  przeglądarce). Odświeżenie strony w trakcie operacji i widok 375 px — nie przeklikane.
- 06 na prawdziwych dublach w przeglądarce: atrapa miała EAN-y z błędną cyfrą kontrolną (mój błąd danych), więc skan pokazał 0 grup
  — logikę par pokrywają testy `dedup-*`.
- Podejrzenia z czytania kodu, nieodtworzone testem (np. budżety czasu w 08/09, `Przerwij` gubi koszt, brak limitu czasu PUT) —
  `audyt/mapa/*.md` §6.

## 6. Plan napraw partiami i decyzje

1. **Partia 1 — 03 prawda w raporcie (K1, W2, W3):** odczyt kontrolny po END/ACTIVATE/HARD_END, podgląd w „Przywróć oferty”,
   dziennik operacji. Testy: `audyt-trasy` (sekcja 03) do `tests/`.
2. **Partia 2 — stany magazynowe (K2):** znacznik po RESTORE_STOCK, ilość i data kopii w dialogu.
3. **Partia 3 — 05↔07 i 07 (W1, W9, W10):** ostrzeżenie o bloku przy przywracaniu, `manual` przy remisie, porównanie całego opisu po zapisie.
4. **Partia 4 — NIVEA i twarde wejście (W4, W5, W7, D4, D8):** normalizacja tytułu, NIVEA na serwerze 08, `publish === true`,
   domyślny `mode` = infografiki, `model_not_allowed` w 05.
5. **Partia 5 — testy (T1–T3, D1):** testy wywołania tras zapisu (dryRun, pułap), ochrona zestawów, 5xx na PUT; wzorzec regresji bez auto-tworzenia.
6. **Partia 6 — drobne (D2, D3, D5, D6, D9).**

Decyzje:
1. **K2 — co robić z kopią stanów po wyprzedaniu?** A) znacznik „przywrócono” i zero po nim jako realne (rekomendacja: zgodne z
   propozycją z 10.11, nie psuje ochrony przed podwójnym HARD_END) / B) zawsze przywracać ilość tylko z najnowszej kopii, także zero.
2. **W2 — „Przywróć oferty” w 03:** A) podgląd w trybie próbnym + dialog, bez wpisywania liczby (rekomendacja: jak 06) / B) dodatkowo
   wpisanie liczby od 25 ofert.
3. **W6 — zestawy w 06:** A) zestaw zamykany tylko z osobną, wyraźną zgodą „zamknij też zestawy” (rekomendacja) / B) zostawić obecne
   zachowanie i zmienić regułę na „zestaw tylko ze zgodą na niepewne”.
4. **W4 — zakres zakazu NIVEA:** A) normalizacja tytułu w jednym miejscu (`analysisExclusionFor`) dla 04 i 08 (rekomendacja) / B) bez zmian.
5. **D7 — bramka kosztu w 01:** A) zostawić próg 25 (rekomendacja: koszt < 1 grosza na tytuł) i dopisać wyjątek do reguły / B) dialog zawsze.
