# PROGRESS.md — Duplikaty ofert

Checklista odporna na `/clear`. **Kontynuuj od pierwszego niezakończonego punktu.**
Statusy: `[x]` zrobione · `[~]` w toku · `[ ]` nietknięte · `[!]` zablokowane (czeka na decyzję)

Ostatnia aktualizacja: **2026-10-29**

---

## 🆕 2026-10-29 — inny tytuł = czysty duplikat, zamykanie bez paczek (D-29) — NA PRODUKCJI (`f15d272` = `dpl_6aDGv5HeLFbWHz6Jf75QjzPgKPnz`)

Prośba użytkownika 29.10; szczegóły i odpowiedzi: `DECISIONS.md` D-29.
- [x] logika: status tylko z zestawu / sprzecznego wariantu / kilku EAN-ów; sygnał „+ słowo” w tytule
      (testy `dedup-logic` 200, sekcja X; migawka `dedup-regression` odświeżona za decyzją)
- [x] serwer: 200 na żądanie, budżety czasu, odczyt kontrolny ~18 s, logi `[dedup] END` / `SPRAWDZENIE`
      (test `dedup-end` 39: 3C2 — 200 ofert = 1 polecenie, 3C3 — END widoczny przy 4. odczycie)
- [x] UI: jedno żądanie, „zostaw zaznaczone pierwsze 200”, dosprawdzanie ~2 min, „Zakończ ponownie”
- [x] przeglądarka w izolacji (Playwright, atrapy tras): 17/17 kontroli, 375 px bez poziomego przewijania
- [x] wdrożenie 29.10 (logi builda, alias, `/` 307, `/login` 200)
- [ ] **pierwszy realny przebieg**: skan → „Tryb próbny” → zamknięcie; od razu
      `vercel logs … --json` (`[dedup] END konto …`, `[dedup] ROZBIEŻNOŚĆ`, `[dedup] SPRAWDZENIE`)

## 🆕 2026-10-22 — podpowiedzi i zamykanie paczkami (D-28) — NA PRODUKCJI

`88082c2` + `1227d9b` = `dpl_AHV6dPs5Emg89MYeiT2s56zeJaRp` (22.10, Next 16.4.2). Prośba użytkownika
21.10: ofertator sam zaznacza słabsze oferty (sprzedane → wizyty → obserwujący), zamyka jednym
potwierdzeniem paczkami po 20. Szczegóły i zabezpieczenia: `DECISIONS.md` D-28; kod
`lib/dedup-suggest.ts` (test `dedup-suggest` 27), `components/offer-duplicates.tsx`
(`callEnd` paczkami, `runOfferCount` → próg udziału od całego przebiegu, test `dedup-end` 3F).
- [x] logika podpowiedzi + paczki (czysta, testy)
- [x] serwer: `runOfferCount`
- [x] UI: zaznaczanie po skanie, pieczątki, „Zaznacz podpowiedzi”, postęp, „Przerwij”, wpisanie liczby od 25
- [x] przeglądarka w izolacji (atrapy fetch): 61 ofert / 30 grup → 27 zaznaczonych, 4 grupy bez podpowiedzi
- [ ] **pierwszy realny przebieg na koncie** (użytkownik): skan → przejrzeć kilka grup → „Tryb próbny” → zamknięcie;
      od razu `vercel logs … --json` (`[dedup] ROZBIEŻNOŚĆ`, `completedAt bez rozpisanych zadań`)

---

## 🔜 NASTĘPNY KROK — po audycie z 2026-09-16

🔴 **Funkcja przeszła pełny audyt techniczny i naprawę.** Raport: `ANALIZA-DUPLIKATY.md`
w katalogu głównym (17 znalezisk, tabela wpływu, cztery przebiegi powtórnego audytu).
Skrót dla nowej sesji: `CLAUDE.md`, sekcja 13.

**Co zmieniło się wobec poprzedniej wersji tego pliku:**
- przyczyna źródłowa fałszywych raportów była we **współdzielonym silniku** `runOfferCommand`,
  nie w module duplikatów — naprawa z 02.09 łatała objaw;
- raport ma teraz **8 rozłącznych stanów**; „zamknięte" to wyłącznie `CLOSE_CONFIRMED`,
  potwierdzone ODCZYTEM oferty;
- doszły bramki, których nie było: stan publikacji przed operacją, format sprzedaży,
  przesłanka duplikatu (EAN zgodny z grupą z raportu), próg udziału w koncie;
- **warianty o wspólnym EAN-ie** (kolor/pojemność/odcień) już nie wychodzą jako czysty duplikat;
- powstała infrastruktura testowa ścieżki ZAPISU (atrapa API Allegro, 22 scenariusze) — wcześniej
  nie dało się jej przetestować w ogóle, bo adres API był zaszyty na stałe.

✅ **NA PRODUKCJI** — wdrożenie `dpl_95oMVpSZUbhm7bzzV6oGPXvcYv7M` (16.09.2026, commit `676e616`),
za wyraźną zgodą użytkownika. Weryfikacja logami builda z chmury: `✓ Compiled successfully`,
w wypisie `Route (app)` wszystkie pięć tras `/api/dedup/*` (w tym nowa `/api/dedup/verify`),
`Build Completed in /vercel/output [44s]`, `Deployment completed`. `vercel inspect` na aliasie
produkcyjnym zwraca to samo `dpl_`. `GET /` → 307, `GET /login` → 200.

---

## 🔜 KROK PO WDROŻENIU
**Faza 6 — pierwszy skan na realnych danych.** Funkcja jest JUŻ NA PRODUKCJI
(wdrożone 2026-08-12 na wyraźne polecenie użytkownika: „wolę testować na żywym organizmie").
Kolejność pracy w zakładce **„Duplikaty ofert"** na `ofertator-primavera.vercel.app`:
1. wybrać konto (⚠️ NIE 28945267 / TagoMago — martwy token),
2. zacząć od **małej próby** (kilkanaście ID albo filtr frazą w „Wybierz z listy"), nie od całego konta,
3. sprawdzić w podsumowaniu **rozkład „Źródło EAN-u"** — to rozstrzyga pytania ❓ z `CONTEXT.md` 2.2
   (w tym pytanie 4: czy `product-offers` zwraca `stats` i `stock.sold`),
4. przejrzeć grupy i skalibrować próg tytułów oraz słownik zestawów na realnych nazwach,
5. **„Tryb próbny"** wygaszania → przejrzeć wynik, dopiero potem realne zakończenie.

⛔ Samo skanowanie i „Tryb próbny" **nic nie zmieniają** w Allegro. Realne wygaszenie wymaga
przejścia przez dialog potwierdzenia; zestawy dodatkowo przez osobny checkbox.

---

## Faza 1 — Rekonesans ✅ ZAKOŃCZONA
- [x] `CONTEXT.md`, `DECISIONS.md`, `PROGRESS.md` + sekcja „Duplikaty ofert — zasady stałe" w `CLAUDE.md`
- [x] 2.1 struktura · 2.2 warstwa danych · 2.3 integracja Allegro · 2.4 UI · 2.5 „nie dotykać"
- [x] Podsumowanie przekazane użytkownikowi, odpowiedzi na Q1–Q4 zapisane w `DECISIONS.md`

### Trzy odkrycia, które ukształtowały rozwiązanie
1. **EAN nie istnieje w kodzie ani w liście ofert Allegro** → jedno żądanie
   `GET /sale/product-offers/{id}` na ofertę; EAN w parametrze **225693** (stare pole `ean`
   tylko do odczytu). Zbiorczego endpointu nie ma, `/parts` obsługuje tylko `stock` i `price`.
2. **`stock.sold` to sprzedaż z 30 dni**, nie całkowita → i tak nieistotne, bo użytkownik
   wybrał brak automatycznego keepera (D-7).
3. **Lokalny `.env.local` wskazuje na produkcyjny Redis** → lokalnie tylko odczyt i dry-run.

## Faza 2 — Logika wykrywania ✅ ZAKOŃCZONA
- [x] `lib/dedup-detect.ts` — czysty moduł: **zero importów z `lib/allegro.ts`, zero LLM, zero `fetch`**
      (pilnowane testem na SKOMPILOWANYM pliku, nie tylko obietnicą w komentarzu)
  - [x] `normalizeEan` — długości 8/12/13/14, **cyfra kontrolna mod 10**, kanoniczny klucz GTIN-14 (D-18)
  - [x] grupowanie po kluczu GTIN, grupy ≥ 2; brak poprawnego EAN → **pominięcie z uzasadnieniem**
  - [x] `detectSetSignals` — słowa (rdzenie z gwiazdką, D-19), wielopaki, gratis, „produkt + produkt",
        wiele EAN-ów w opisie, cena odstająca (sygnał pomocniczy, D-15); każdy sygnał z ŹRÓDŁEM (D-14)
  - [x] `titleSimilarity` — Jaccard na tokenach ∪ Levenshtein na tokenach posortowanych
  - [x] `findEansInText` — bez przesuwania okna (świadomie, żeby nie produkować fałszywych EAN-ów)
  - [x] `buildDedupReport` — statusy grup + `reasons` po polsku + rozkład `eanSources`
  - [x] ~~keeper~~ — **świadomie nie istnieje** (D-7)
- [x] `types/index.ts` — nowe typy + opcjonalne pola w `OfferListItem`
- [x] `lib/dedup-fetch.ts` — EAN z **4 źródeł** + `eanSource` (D-2), opis → sygnały, `runWithConcurrency`
- [x] `lib/allegro.ts` — mapowanie listy ofert rozszerzone **addytywnie** (`sold30d`, `startedAt`,
      `watchersCount`, `visitsCount`, `externalId`, `thumbnail`); żadna istniejąca funkcja nie zmieniona

## Faza 3 — Tryby działania i zabezpieczenia ✅ ZAKOŃCZONA
- [x] `app/api/dedup/offers` — pobranie danych, **tylko odczyt**, porcje po 200 (limit trasy)
- [x] `app/api/dedup/end` — wygaszanie; `dryRun !== false` (D-6), limit 20/przebieg
- [x] `lib/dedup-apply.ts` — END przez istniejące `changeOffersPublication`; **żadnej nowej ścieżki
      usuwania**, `hardEndOffers` nieużywane (D-5)
  - [x] **ponowna klasyfikacja na serwerze** — zestaw pomijany bez jawnego `allowSetRemoval` (D-13)
  - [x] lista wyjątków (oferty + EAN-y) sprawdzana na serwerze
  - [x] kopia oferty przed zmianą + dziennik audytu (D-20)
  - [x] najpierw ocena WSZYSTKICH ofert, potem JEDNO zbiorcze polecenie END
- [x] `lib/dedup-store.ts` — allowlist, dziennik, zrzuty
- [x] `app/api/dedup/allowlist` (GET/POST), `app/api/dedup/audit` (GET)

## Faza 4 — UI ✅ ZAKOŃCZONA
- [x] `components/offer-duplicates.tsx` — pole ID (plik + wklejanie z Excela), „Wybierz z listy",
      skan całego konta z paskiem postępu i `AbortController`, grupy z pełnym kontekstem
- [x] Zakładka w `components/main-tabs.tsx` (szósta, ikona `CopyCheck`)
- [x] **Nic nie jest zaznaczone domyślnie** (D-12); brak pomocników „zaznacz wszystkie poza jedną",
      bo to byłaby ukryta reguła keepera
- [x] Dialog potwierdzenia + osobny checkbox dla zestawów; „Tryb próbny" jako osobny przycisk
- [x] „Przywróć zakończone" — przez istniejącą trasę `/api/allegro/publication` (ACTIVATE)
- [x] Ustawienia przeliczające raport **bez ponownego pobierania** (D-16)
- [x] Lista wyjątków i dziennik decyzji w dialogach
- [x] Eksport CSV/XLSX (`lib/export-duplicates.ts`)
- [x] **Czyste duplikaty na górze** + selektor sortowania (6 porządków) — D-21;
      liczniki „Czyste duplikaty" / „Do weryfikacji" w podsumowaniu

## Faza 5 — Testy i walidacja ✅ ZAKOŃCZONA
- [x] `tests/dedup-logic.test.js` — **149 testów, wszystkie przechodzą**; `lib/dedup-detect.ts`
      dopisany do `tests/tsconfig.json`
- [x] Kolejność grup: czysty duplikat wyprzedza liczniejszą grupę „do weryfikacji"; wszystkie
      6 porządków sortowania; nieznana wartość → domyślny; sortowanie nie mutuje wejścia
- [x] Fixtures wymagane w zadaniu: proste duplikaty · grupa z zestawem (ochroniona) · ten sam EAN
      i różne tytuły · pusty/niepoprawny EAN (pomijany) · wielopaki · „+ gratis"
- [x] Fałszywe alarmy z perfumerii: „Setting spray", „Vitamin C + E", „Anti-Age+", „Sunset",
      „setka", „seter" — żadne NIE jest zestawem
- [x] Polska odmiana: „w komplecie", „z zestawem", „dwa pakiety", „gratisy"
- [x] Regresja: istniejące **111 testów** opisów bez zmian
- [x] `npx tsc --noEmit` ✅ · `npx next lint` ✅ · `npm run build` ✅
- [x] Weryfikacja w przeglądarce (izolowana: sandbox + magazyn plikowy, ZERO kontaktu z produkcją):
      zakładka i panele renderują się, czysty moduł działa w bundlu klienta, trasy allowlist/audit
      odpowiadają, **limit 20 ofert odrzuca 21 i przepuszcza 20**, porcja 201 ID odrzucona.
      Po weryfikacji usunięto `.env.development.local` i plik testowy `.data/dedup-allowlist.json`.

## Faza 7 — Wdrożenie ✅ ZAKOŃCZONA (2026-08-12)
- [x] `npx tsc --noEmit`, `npx next lint`, `npm run build` — zielone
- [x] Zgoda użytkownika: „Wdrażaj do produkcji, wolę testować na żywym organizmie"
- [x] `vercel deploy --prod --yes` → `readyState: READY`, `target: production`,
      `Aliased https://ofertator-primavera.vercel.app`
      (wdrożenie `dpl_48hZeZwZxwinM2EvK6vUq8Zofb4f`, build 37 s)
- [x] Weryfikacja **logami builda z chmury** (`vercel inspect <url> --logs`): w wypisie `Route (app)`
      są wszystkie cztery trasy `/api/dedup/{allowlist,audit,end,offers}` + `Build Completed`.
      `GET /login` → 200.
      > 🔴 Odkryte przy tej okazji: dotychczasowa metoda „401 = trasa istnieje" jest **BŁĘDNA** —
      > middleware odpowiada przed routingiem, więc nieistniejąca ścieżka też zwraca 401.
      > Poprawka wpisana do `CLAUDE.md`, sekcja „Weryfikacja i pułapki środowiska".
- [x] Commit na `main` — zrobiony (`500dd1a`, 2026-08-12); lista plików niżej

## Faza 6 — Pierwszy skan na realnych danych — `[!]` DO ZROBIENIA (funkcja jest już na produkcji)
- [ ] Skan próbny (kilkanaście ofert) — **tylko odczyt, nic nie zmienia**
- [ ] Sprawdzić rozkład `eanSources` → rozstrzyga ❓ z `CONTEXT.md` 2.2 (w tym pytanie 4: czy
      `product-offers` zwraca `stats` i `stock.sold`)
- [ ] Kalibracja progu tytułów i słownika zestawów na realnych nazwach
- [ ] „Tryb próbny" wygaszania → przegląd wyniku
- [ ] Realne wygaszenie — przez dialog potwierdzenia (zestawy: osobny checkbox)

---

## Pliki funkcji — ✅ ZACOMMITOWANE (`500dd1a` na `main`, 2026-08-12)
**Nowe:** `docs/dedup/{CONTEXT,PROGRESS,DECISIONS}.md`, `lib/dedup-detect.ts`,
`lib/dedup-fetch.ts`, `lib/dedup-apply.ts`, `lib/dedup-store.ts`, `lib/export-duplicates.ts`,
`components/offer-duplicates.tsx`, `app/api/dedup/{offers,end,allowlist,audit}/route.ts`,
`tests/dedup-logic.test.js`
**Zmodyfikowane (wyłącznie dopiski):** `types/index.ts`, `lib/allegro.ts` (mapowanie listy ofert),
`components/main-tabs.tsx` (zakładka), `tests/tsconfig.json`, `CLAUDE.md`

> Repozytorium **nie ma zdalnego remote'u** — commit jest lokalny, a wdrożenia idą z katalogu
> przez Vercel CLI. Git ≠ produkcja: sprawdź tabelę „CO JEST GDZIE" w `CLAUDE.md`.

---

## Dziennik sesji
### 2026-09-16 (sesja 3 — pełny audyt techniczny i naprawa)
**Zlecenie:** audyt całości + naprawa; wymóg nadrzędny „status »zamknięta« tylko po ponownym
odczycie z API", drugi wymóg „fałszywie dodatnie groźniejsze niż fałszywie ujemne".
**Wynik:** 17 znalezisk (4 krytyczne), 8 commitów, 4 przebiegi powtórnego audytu (ostatni bez
znalezisk). Testy 433 → **476**. Pełny opis: `ANALIZA-DUPLIKATY.md` i `CLAUDE.md` sekcja 13.
**Dwa znaleziska krytyczne, których poprzednie sesje nie widziały:**
1. przyczyna źródłowa siedziała w `lib/allegro.ts` (`runOfferCommand` czytał `/tasks` tylko przy
   błędach; `waitForCommand` ufał `completedAt`), więc dotyczyła też zakładki „Wyłączanie ofert";
2. warianty o wspólnym EAN-ie wychodziły jako CZYSTY duplikat — zmierzone 0,9310 / 0,9726 / 0,9655
   przy progu 0,90.
**Nie wykonano:** żadnego wywołania na realnym koncie. Fazę 6 to nadal czeka.

### 2026-09-02 (sesja 2 — naprawa po zgłoszeniu użytkownika)
**Zgłoszenie:** „te duplikaty się nie usuwają — za każdym razem te same są do usunięcia".
**Znalezione DWIE przyczyny** (pełny opis: `CLAUDE.md`, sekcja 9):
1. `lib/dedup-apply.ts` meldował „Oferta zakończona (END)" na podstawie braku błędu
   przypisanego do TEJ oferty. Ostrzeżenie o ofertach „w toku" przychodzi z PUSTYM
   `offerId`, więc trafiało do błędów zbiorczych i każda oferta wychodziła jako sukces —
   a klient usuwał ją z raportu. Naprawa: `verifyEnded` czyta prawdziwy
   `publication.status` (z jednym ponowieniem po 2 s) i wprowadza status `pending`,
   który NIE liczy się do zakończonych i nie znika z listy.
2. `lib/dedup-detect.ts` grupował po EAN-ie bez patrzenia na status publikacji — para
   ACTIVE+ENDED (a nawet ENDED+ENDED) dawała grupę DUPLIKAT. Skan całego konta to
   maskował (filtr ACTIVE), ale skan z listy ID pobiera ofertę w dowolnym statusie.
   Naprawa na decyzję użytkownika: nieaktywne oferty są WYKLUCZANE (`isLiveOffer`),
   liczone w `notActive` i pokazywane w podsumowaniu — nigdy po cichu.
**Testy:** 149 → **165** (16 nowych). `tsc`, `lint`, `build` zielone.
**Nadal do zrobienia:** Faza 6 poniżej — pierwszy skan na żywym koncie. Naprawa nie została
sprawdzona na realnym wygaszeniu (atrapa zwraca `invalid_token` już na GET oferty).

### 2026-08-12 (sesja 1)
**Zrobione:** Fazy 1–5 w całości. Rekonesans + weryfikacja lokalizacji EAN-u w dokumentacji
Allegro; czysta logika wykrywania (137 testów); warstwa pobierania z 4 źródłami EAN-u; ścieżka
wygaszania z dry-runem, ponowną klasyfikacją na serwerze, listą wyjątków, kopiami i dziennikiem;
cztery trasy API; zakładka UI; eksport CSV/XLSX. Typy, lint, build i oba zestawy testów przechodzą.
Render i zabezpieczenia sprawdzone w przeglądarce w pełnej izolacji od produkcji.
**Czego NIE zrobiono:** ani jednego wywołania Allegro na realnym koncie, ani jednego wywołania AI,
żadnego wygaszenia.
**Wdrożenie:** na wyraźne polecenie użytkownika („wolę testować na żywym organizmie") wdrożono
na produkcję — `dpl_48hZeZwZxwinM2EvK6vUq8Zofb4f`.

### 2026-08-12 (sesja 1, cd. — sortowanie)
**Prośba użytkownika:** czyste duplikaty na samej górze + możliwość sortowania.
**Zrobione:** `sortDuplicateGroups` (6 porządków) jako osobna czysta funkcja, domyślny porządek
`cleanFirst` w `buildDedupReport`, selektor w UI, liczniki czystych i do weryfikacji (D-21).
Testów: 137 → **149**. `tsc`, `lint`, `build` zielone, 111 testów opisów bez regresji, render
zakładki sprawdzony w izolacji (brak błędów w konsoli).
**Wdrożenie:** `dpl_D8SixbgPSjJcdhEfutQXN8scLURT` — `readyState: READY`, alias
`ofertator-primavera.vercel.app` potwierdzony przez `vercel inspect`, wszystkie 4 trasy
`/api/dedup/*` w logach builda z chmury. Zakładka Duplikaty od tego wdrożenia się nie zmieniła, ale **produkcja stoi dziś na `dpl_CP8wXMau6rMKcoEx1FghM1f2MP9q` (24.08)** — patrz tabela „CO JEST GDZIE" w `CLAUDE.md`.

### 2026-08-12 (sesja 1, cd. — audyt całej aplikacji)
Po zakończeniu dedupu użytkownik zlecił audyt całego Ofertatora (tylko czytanie).
Wynik i lista otwartych ustaleń: **`CLAUDE.md`, sekcja „Audyt 2026-08-12"** — nie powielam
jej tutaj, bo dotyczy całej aplikacji, nie tylko duplikatów.
Naprawione wtedy poprawki (bramka kosztu analizy, biała lista modeli tytułów, `withLock`
na cache analizy, kopia stanów przed HARD_END + `RESTORE_STOCK`) są **w gicie, ale NIE na
produkcji** — dedup ich nie dotyczy, więc zakładka Duplikaty działa na produkcji tak samo.
**Następne:** Faza 6 — pierwszy skan na żywym koncie (kilkanaście ofert, potem kalibracja).
