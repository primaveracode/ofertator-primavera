# ANALIZA-DUPLIKATY.md — audyt techniczny funkcji „Duplikaty ofert"

Dokument roboczy audytu. Prowadzony na bieżąco.
Rozpoczęty: **2026-09-16** · Stan: **FAZY I–V ZAKOŃCZONE**
Naprawy w 8 commitach na `main`; powtórny audyt przeszedł 4 przebiegi (ostatni bez znalezisk).

Legenda pewności:
- ✅ **UDOWODNIONE W KODZIE** — cytat + plik:linia.
- ⚠️ **PRAWDOPODOBNE** — wynika z kodu, ale zależy od zachowania API Allegro, którego nie da się tu sprawdzić.
- ❓ **HIPOTEZA** — do rozstrzygnięcia testem albo logiem z produkcji.

---

## 0. Stan wyjściowy (fakty, nie założenia)

| Fakt | Źródło |
|---|---|
| Aplikacja **nie ma lokalnej bazy ofert**. Raport duplikatów żyje w stanie Reacta i ginie po odświeżeniu strony. | `docs/dedup/CONTEXT.md` 2.2 |
| Trwale zapisywane są **tylko**: lista wyjątków, dziennik audytu, zrzuty ofert. Nie ma tabeli „status zamknięcia oferty". | `lib/dedup-store.ts:21-23` |
| Jedyna operacja zapisująca w tej funkcji to **END** przez `changeOffersPublication`. | `lib/dedup-apply.ts:379` |
| `dryRun` jest domyślny i wymuszany na serwerze. | `app/api/dedup/end/route.ts:57` |
| Testy logiki: **165** (dedup) + 137 (opisy) + 131 (bloki) = 433, wszystkie zielone na starcie audytu. | uruchomione |
| Naprawa z 2026-09-02 (`verifyEnded`) **jest w kodzie i na produkcji**, ale **nigdy nie została wykonana na realnym koncie**. | `CLAUDE.md` sekcja 9 |

---

## 1. FAZA I — mapa przepływu

> ⚠️ **Ta sekcja opisuje stan PRZED naprawami** — jest zapisem inwentaryzacji i celowo nie
> była aktualizowana, żeby dało się porównać „jak było" z „jak jest". Stan po naprawach:
> sekcja 5 (tabela wpływu) i sekcja 6 (powtórny audyt).

### 1.1. Punkty wejścia

Funkcja ma **jeden** punkt wejścia: zakładka **„Duplikaty ofert"** w przeglądarce.
**Nie ma** CLI, zadań cyklicznych, webhooków ani żadnego automatu.
`grep` po całym repo potwierdza, że tras `/api/dedup/*` nie woła nic poza `components/offer-duplicates.tsx`.

```
                       PRZEGLĄDARKA (components/offer-duplicates.tsx)
                                        |
   +------------------------------------+-------------------------------------+
   |                                    |                                     |
[1] pole ID                     [2] „Wybierz z listy"              [3] „Skanuj całe konto”
  (plik / wklejka)              GET /api/allegro/offers            loadAllActiveIds()   :266
  text -> validIds   :174       (modal, PICKER_PAGE=100)           petla <=100 stron x 1000
   |                                    |                          status=ACTIVE
   +------------------------------------+-------------------------------------+
                                        |
                                        v
                             runScan(ids)                     :295
                             porcje po FETCH_BATCH=200
                                        |
                                        v   POST /api/dedup/offers  (maxDuration 300, limit 200 ID)
                             fetchDedupOffers()               lib/dedup-fetch.ts:263
                             runWithConcurrency(6)
                               \- GET /sale/product-offers/{id}     <-- 1 ZADANIE NA OFERTE
                                  offerToDedupInput()               lib/dedup-fetch.ts:185
                                  collectEanCandidates()            lib/dedup-fetch.ts:99
                                        |
                                        v   DedupOfferInput[] -> stan Reacta `offers`
                                        |
                                        v   LICZONE W PRZEGLADARCE (D-16 w DECISIONS.md)
                             buildDedupReport(offers, config)       lib/dedup-detect.ts:630
                               1. isLiveOffer()   odsiew nieaktywnych         :624
                               2. normalizeEan()  odsiew bez poprawnego GTIN  :82
                               3. bucket po kluczu GTIN-14, grupy >=2         :690
                               4. detectSetSignals() per oferta               :420
                               5. titleSimilarity() — najlepszy blizniak      :252
                               6. cena odstajaca -> sygnal pomocniczy         :736
                               7. status grupy DUPLIKAT / DO_WERYFIKACJI      :805
                             sortDuplicateGroups(..., sortOrder)              :560
                                        |
                                        v
                             GroupCard x N — checkboxy, NIC nie zaznaczone domyslnie (D-12)
                                        |
                          +-------------+--------------+
                          v                            v
                   „Tryb probny”                „Zakoncz zaznaczone”
                   callEnd(true)  :395          -> Dialog potwierdzenia  :1123
                          |                            | (+ checkbox allowSetRemoval)
                          +-------------+--------------+
                                        v   POST /api/dedup/end  (maxDuration 300)
                             walidacja trasy               app/api/dedup/end/route.ts
                               - uniqueIds > 20 -> 400 too_many_offers    :46
                               - dryRun = body.dryRun !== false           :57
                                        |
                                        v
                             endDuplicateOffers()          lib/dedup-apply.ts:251
                               A. dedup ID + limit 20                     :257
                               B. getDedupAllowlist()                     :274
                               C. reviewOffer() x N, wspolbieznosc 6      :278
                                  \- GET /sale/product-offers/{id}  (PONOWNIE, 2. raz)
                                     detectSetSignals -> kind
                                     allowlist / ZESTAW -> blockedReason
                               D. podzial na results(skipped/error) + approved
                               E. dryRun? -> raport + audyt -> KONIEC     :335
                               F. saveDedupSnapshot() per oferta          :366
                               G. changeOffersPublication(..., "END")     :379
                                  \- lib/allegro.ts:2505
                                     prepareOfferIds -> token             :2377
                                     runOfferCommand                      :2320
                                       paczki po 1000 (PUBLICATION_BATCH)
                                       PUT /sale/offer-publication-commands/{uuid}
                                       waitForCommand -> taskCount        :2228
                                       fetchCommandTaskErrors (TYLKO gdy failed>0)  :2262
                                     summarizeOutcome                     :2476
                               H. verifyEnded()                           :191
                                  \- GET /sale/product-offers/{id}  (3. raz), 2 proby co 2 s
                                     isStillPublished(status)             :178
                               I. mapowanie statusu per oferta            :409
                                  cmdError      -> "error"
                                  ended===true  -> "ok"
                                  ended===false -> "pending"
                                  ended===null  -> "pending"
                               J. appendDedupAudit()                      :463
                               K. summarize()                             :471
                                        |
                                        v
                             UI: panel „Wynik”  :1059  (5 ikon statusow)
                             usuwanie z listy TYLKO status==="ok"  :428
                             toast zalezny od ended/pending/failed :435
                                        |
                                        v
                             „Przywroc zakonczone”  restoreEnded()  :460
                               POST /api/allegro/publication {action:"ACTIVATE", dryRun:false}
                               -> changeOffersPublication   <-- BEZ ZADNEJ WERYFIKACJI
```

### 1.2. Pliki i role

| Plik | Linie | Rola | Warstwa |
|---|---|---|---|
| `components/offer-duplicates.tsx` | 1518 | całe UI, silnik wsadowy skanu, raport, eksport | klient |
| `lib/dedup-detect.ts` | 834 | **czysta logika** wykrywania — zero sieci, zero AI (pilnowane testem) | czysta |
| `lib/dedup-fetch.ts` | 307 | ID → `DedupOfferInput[]`, 4 źródła EAN-u | serwer |
| `lib/dedup-apply.ts` | 503 | END + wszystkie bramki bezpieczeństwa | serwer |
| `lib/dedup-store.ts` | 130 | allowlist, dziennik, zrzuty | serwer |
| `lib/export-duplicates.ts` | 123 | CSV/XLSX | klient |
| `app/api/dedup/offers/route.ts` | 88 | odczyt danych, limit 200 ID | trasa |
| `app/api/dedup/end/route.ts` | 92 | wygaszanie, limit 20, dryRun domyślny | trasa |
| `app/api/dedup/allowlist/route.ts` | 56 | GET/POST listy wyjątków | trasa |
| `app/api/dedup/audit/route.ts` | 25 | GET dziennika | trasa |
| `lib/allegro.ts` (fragment) | 2124–2632 | **współdzielony silnik poleceń grupowych** | serwer |
| `tests/dedup-logic.test.js` | 796 | 165 testów logiki | test |

### 1.3. Kto czyta dane wytworzone przez tę funkcję

| Konsument | Co czyta | Ryzyko przy zmianie modelu statusów |
|---|---|---|
| Panel „Wynik" `offer-duplicates.tsx:1059` | `DedupEndItemResult.status` (5 wartości) | **wysokie** — twarde porównania `r.status === "ok"` itd. |
| Usuwanie z listy `:428` | `status === "ok"` | **wysokie** |
| „Przywróć zakończone" `:461` | `status === "ok"` | **wysokie** |
| Toasty `:435-449` | `ended` / `pending` / `failed` | średnie |
| Dziennik audytu (dialog) `:534` | `DedupAuditEntry.result` (4 wartości) | średnie |
| Eksport CSV/XLSX | **tylko raport wykrywania**, NIE wynik zamykania | brak |
| `offer-disable.tsx:253` | ta sama trasa `/api/allegro/publication`, typ `PublicationResult` | **wysokie, poza zakresem dedupu** |

### 1.4. Martwy kod, duplikaty implementacji, `TODO`

- `grep TODO|FIXME|XXX|HACK` po wszystkich plikach funkcji → **0 trafień**.
- Martwego kodu w plikach dedupu **nie znaleziono**.
- ⚠️ **Dwie równoległe ścieżki oceny tej samej oferty**: `fetchDedupOffers` (skan) i `reviewOffer` (przed END) robią ten sam `GET /sale/product-offers/{id}` i tę samą klasyfikację, ale **niezależnie**. To jest celowe (serwer nie ufa przeglądarce) — nie defekt, ale oznacza **3 odczyty tej samej oferty** na jeden cykl (skan → review → verify).
- ⚠️ Pusty `catch {}` — 15 wystąpień; wszystkie kończą się komunikatem dla użytkownika albo jawnym `return false`. Jedyny, który połyka informację bez śladu: `fetchCommandTaskErrors` `lib/allegro.ts:2275` (`if (!res.ok) break;`) — patrz D-06.
- ⚠️ `components/offer-duplicates.tsx` ma **własny, lokalny komponent `Stat`** (`:1385`) kolidujący nazwą z `ui/section` — udokumentowane w `CLAUDE.md` sekcja 10, nie ruszam.

---

## 2. WSTĘPNA LISTA PODEJRZEŃ — weryfikacja hipotez H1–H10

| # | Hipoteza | Werdykt | Dowód |
|---|---|---|---|
| **H1** | Optymistyczny zapis statusu (UI/baza przed API) | ❌ **ODRZUCONA** | Nie ma bazy statusów. UI usuwa ofertę z listy dopiero przy `status === "ok"` (`:428`), a `ok` wymaga odczytu kontrolnego (`dedup-apply.ts:422`). |
| **H2** | Odpowiedź API nie jest sprawdzana | ⚠️ **CZĘŚCIOWO POTWIERDZONA** | `changeOffersPublication` sprawdza tylko `putRes.ok` i agregaty `taskCount`. **Per oferta nie sprawdza nic.** Patrz D-01, D-02. |
| **H3** | Operacja asynchroniczna traktowana jak synchroniczna | ✅ **POTWIERDZONA — przyczyna źródłowa** | `runOfferCommand` woła `/tasks` **wyłącznie gdy `counts.failed > 0`** (`allegro.ts:2365`). Statusy per oferta z zadania polecenia **nigdy nie są czytane przy sukcesie**. Patrz D-01. |
| **H4** | Połknięty wyjątek | ⚠️ **JEDNO WYSTĄPIENIE** | `fetchCommandTaskErrors`: `if (!res.ok) break;` (`allegro.ts:2275`) — błędy per oferta giną bez śladu. Patrz D-06. |
| **H5** | Błąd częściowy w partii raportowany jako sukces całości | ✅ **POTWIERDZONA w silniku** | `runOfferCommand` zwraca wyłącznie sumy; `summarizeOutcome` daje `ok = failed===0 && pending===0` (`allegro.ts:2488`). W dedupie łagodzone przez `verifyEnded`, **w „Przywróć zakończone" i w `offer-disable.tsx` — nie**. Patrz D-02, D-05. |
| **H6** | Rate limiting | ⚠️ **CZĘŚCIOWO** | 429 obsłużone (`allegro.ts:627`), ale **bez wykładniczego backoffu** i tylko 2 ponowienia. 5xx **nie są ponawiane wcale**. Patrz D-08. |
| **H7** | Niewłaściwa operacja API (kasowanie szkiców zamiast END) | ❌ **ODRZUCONA** | Używane jest `PUT /sale/offer-publication-commands/{uuid}` z `publication.action: "END"` (`allegro.ts:2511-2519`) — poprawna operacja. `hardEndOffers` świadomie nieużywane. |
| **H8** | Stan oferty blokujący zamknięcie | ⚠️ **NIEROZRÓŻNIANY** | `reviewOffer` **w ogóle nie czyta `publication.status`** (`dedup-apply.ts:68-161`). Oferta już zakończona, szkic albo oferta z trwającą transakcją przechodzą tak samo. Patrz D-03, D-04. |
| **H9** | Rozjazd identyfikatorów | ❌ **ODRZUCONA** | Wszędzie ten sam `offerId` Allegro; `prepareOfferIds` i `endDuplicateOffers` filtrują tym samym `/^\d+$/`. |
| **H10** | Uprawnienia / token | ❌ **ODRZUCONA jako przyczyna fałszywego sukcesu** | Brak uprawnień daje `!putRes.ok` → `failed += batch.length` z komunikatem per oferta (`allegro.ts:2348-2352`). |

---

## 2b. FAZA II — audyt logiki wykrywania duplikatów

### Pytanie 1: jaka jest definicja duplikatu w kodzie?

**Duplikat = ≥ 2 oferty AKTYWNE o tym samym kanonicznym kluczu GTIN-14.** I nic więcej.

- Grupowanie jest **wyłącznie po EAN-ie** i jest **dokładne** (exact match po normalizacji),
  nie rozmyte — `buildDedupReport` `lib/dedup-detect.ts:690`.
- EAN przechodzi walidację **długości (8/12/13/14) i cyfry kontrolnej mod 10**
  (`normalizeEan:82`, `gtinChecksumValid:49`). Oferta bez poprawnego kodu jest **pomijana**
  z uzasadnieniem — nigdy nie grupujemy po pustej ani błędnej wartości.
- Klucz kanoniczny to kod **dopełniony zerami do 14 znaków**, więc UPC-12 i jego
  13-cyfrowy odpowiednik trafiają do jednej grupy (zgodnie ze standardem GTIN).
- **Tytuł, cena, zdjęcia, kategoria i parametry NIE biorą udziału w grupowaniu.**
  Służą wyłącznie do **podniesienia statusu grupy** z `DUPLIKAT` na `DO_WERYFIKACJI`.

Porównanie rozmyte (tytuł) ma próg **0,90** — `DEFAULT_DEDUP_CONFIG:367`.
❓ **Próg jest arbitralny.** Decyzja D-11 w `docs/dedup/DECISIONS.md` mówi wprost:
„kalibracja na realnych danych po pierwszym dry-runie". Faza 6 **nie została wykonana**,
więc próg 0,90 nie ma żadnego oparcia w danych tego sklepu.

### Pytanie 2: czy porównanie jest normalizowane?

✅ Tak, `foldText` (`:193`) robi: małe litery → rozkład NFD → **zdjęcie znaków łączących**
(polskie ogonki: „ż"→„z", „ł" osobno) → usunięcie znaków spoza `[a-z0-9 ]` → zwinięcie
białych znaków. `tokenize` (`:207`) dodatkowo **odduplikowuje tokeny**.
Kategoria oferty **nie jest sprawdzana w ogóle** — dwie oferty z tym samym EAN-em w różnych
kategoriach są zwykłym duplikatem (i słusznie: to ten sam produkt).

### Pytanie 3: czy warianty nie są brane za duplikaty? 🔴 **NAJWAŻNIEJSZE ZNALEZISKO FAZY II**

**Ochrona strukturalna jest mocna:** warianty (rozmiar, kolor, pojemność) mają z definicji
**różne EAN-y**, więc nie trafiają do jednej grupy. Dopóki sprzedawca wpisuje kody poprawnie,
fałszywe trafienie jest niemożliwe.

**Ochrona rezerwowa jest DZIURAWA.** Gdy sprzedawca wpisze wariantom **ten sam EAN**
(pomyłka albo świadome użycie kodu bazowego dla całej rodziny odcieni — w perfumerii to
występuje), jedyną barierą zostaje próg podobieństwa tytułów. Zmierzone na uruchomionym
module (`tests/out/lib/dedup-detect.js`):

| Para tytułów (realistyczna) | Podobieństwo | Werdykt |
|---|---|---|
| `…OPI Infinite Shine BIG APPLE **RED** 15 ml` vs `…BIG APPLE **PINK** 15 ml` | **0,9310** | 🔴 `DUPLIKAT` — czysty |
| `…Lancome La Vie Est Belle …**50 ml** oryginal` vs `…**100 ml** oryginal` | **0,9726** | 🔴 `DUPLIKAT` — czysty |
| `…Maybelline Color Sensational odcien **132**…` vs `…odcien **148**…` | **0,9655** | 🔴 `DUPLIKAT` — czysty |
| `DORCEL …Mini Magic Stick czarny` vs `…bialy` | 0,8974 | ✅ `DO_WERYFIKACJI` |
| `…MYLOVE …Banana 100ml` vs `…Truskawka 100ml` | 0,8000 | ✅ `DO_WERYFIKACJI` |

**Mechanizm:** `titleSimilarity` (`:252`) zwraca `Math.max(jaccard, levenshtein)`.
`max` z dwóch miar **może wynik tylko podnieść, nigdy obniżyć** — dla bramki bezpieczeństwa
to zły kierunek. Do tego Levenshtein liczy się na **sklejonych, posortowanych tokenach**,
więc jest **zależny od długości tytułu**: ta sama, jednosłowna różnica daje

```
4 tokeny  -> 0,6000      10 tokenow -> 0,8182
7 tokenow -> 0,7500      13 tokenow -> 0,8333
```

Im dłuższy tytuł (a tytuły Allegro mają 75 znaków i są wypchane słowami kluczowymi),
**tym trudniej zauważyć różnicę wariantu**. Grupa dostaje wtedy status `DUPLIKAT` i
uzasadnienie „zgodne tytuły, brak sygnałów zestawu — wygląda na duplikat tego samego
produktu", czyli dokładnie zachętę do zaznaczenia i zamknięcia.

→ Znalezisko **D-16**. Jedyne, co dziś stoi między tym a zamknięciem sprzedającej się
oferty, to ręczna decyzja człowieka (D-7/D-12) — czyli zabezpieczenie proceduralne,
nie techniczne.

### Pytanie 4: jak wybierana jest oferta pozostawiana?

**Nie jest wybierana wcale — świadomie.** Decyzja D-7 (`docs/dedup/DECISIONS.md`), cytat
z użytkownika: „żeby można było to sprawdzić i ewentualnie usunąć poszczególne oferty
ręcznie". Nie ma reguły keepera, nie ma kolumny „rekomendacja" per oferta, **żaden checkbox
nie jest wstępnie zaznaczony** (D-12). Niedeterminizmu nie ma, bo nie ma automatu.
✅ To nie jest defekt — to spełniony wymóg.

### Pytanie 5: czy pomijane są oferty, których nie wolno ruszać?

| Rodzaj ochrony | Wykrywanie (raport) | Zamykanie (serwer) |
|---|---|---|
| Lista wyjątków (ID + EAN) | ❌ nie dotyczy | ✅ `reviewOffer:77, 126` |
| ZESTAW / komplet | ✅ status grupy + badge | ✅ blokada bez `allowSetRemoval` `:138` |
| Oferta nieaktywna / zakończona | ✅ `isLiveOffer:624` | 🔴 **NIE SPRAWDZANE** |
| Oferta z trwającą licytacją | ❌ **nie sprawdzane** | 🔴 **NIE SPRAWDZANE** |
| Oferta z trwającą transakcją / zamówieniem | ❌ **nie sprawdzane** | 🔴 **NIE SPRAWDZANE** |
| Oferta w promocji / kampanii | ❌ **nie sprawdzane** | 🔴 **NIE SPRAWDZANE** |
| Oferta z innego konta | ✅ z definicji (skan per konto) | ✅ pośrednio — Allegro zwróci 404 dla cudzej oferty |

`reviewOffer` (`lib/dedup-apply.ts:68-161`) pobiera pełną ofertę, ale z odpowiedzi czyta
**wyłącznie** EAN, nazwę i sygnały zestawu. Pola `publication.status`, `saleInfo.biddersCount`,
`stock.sold` i `promotion` **nie są nawet odczytywane**. → D-03.

### Pytanie 6: czy paginacja pobierania jest kompletna?

⚠️ **Zasadniczo tak, z trzema zastrzeżeniami** (`loadAllActiveIds:266`):

1. pętla `page < 100` × `limit = 1000` → sufit **100 000 ofert**, po cichu (D-10);
2. warunek stopu `off >= r.totalCount` opiera się na `totalCount` z **pierwszej** strony —
   przy ofertach zmieniających się w trakcie skanu (`offset` przesuwa się pod spodem)
   część ofert może zostać pominięta albo policzona dwa razy. Duplikat ID nie szkodzi
   (`fetchDedupOffers` odduplikowuje `:269`), **pominięcie daje fałszywie ujemny wynik**;
3. 🔴 błąd HTTP na którejkolwiek stronie **wyrzuca wyjątek i kasuje całą zebraną listę** —
   użytkownik dostaje toast i **zero** wyników, mimo że 9 z 10 stron pobrało się poprawnie (D-10).

Ścieżka „lista ID z pliku / Excela" paginacji nie wymaga, ale pobiera oferty
**w dowolnym statusie** — i to właśnie odsiewa `isLiveOffer` (naprawa z 2026-09-02).

---

## 3. ZNALEZISKA — lista robocza

Waga: 🔴 krytyczny · 🟠 wysoki · 🟡 średni · ⚪ niski.

| ID | Waga | Plik:linia | Nazwa | Status |
|---|---|---|---|---|
| **D-01** | 🔴 | `lib/allegro.ts:2360-2370` | Wynik polecenia **per oferta nigdy nie jest czytany przy sukcesie** — `/tasks` wołane tylko gdy `failed>0` | ✅ NAPRAWIONE |
| **D-02** | 🔴 | `lib/allegro.ts:2251-2258, 2368-2370` | `waitForCommand` może zwrócić `done=true, total=0` → **cała paczka znika**: 0 sukcesów, 0 błędów, 0 „w toku", a `summarizeOutcome` melduje `ok: true` | ✅ NAPRAWIONE |
| **D-03** | 🔴 | `lib/dedup-apply.ts:68-161` | `reviewOffer` **nie czyta stanu oferty przed zmianą** — brak punktu odniesienia, więc „potwierdzone zakończenie" nie odróżnia oferty zakończonej TERAZ od zakończonej wcześniej | ✅ NAPRAWIONE |
| **D-04** | 🟠 | `lib/dedup-apply.ts:409-438` | Brak stanu **`INCONSISTENT`**: „Allegro zgłosiło sukces, a oferta jest aktywna" zlewa się z „polecenie jeszcze się przetwarza" w jedno `pending` | ✅ NAPRAWIONE |
| **D-05** | 🟠 | `components/offer-duplicates.tsx:460-491` | **„Przywróć zakończone" nie weryfikuje niczego** — `toast.success("Przywrócono N")` na podstawie samego `r.ok` z agregatów | ✅ NAPRAWIONE |
| **D-06** | 🟠 | `lib/allegro.ts:2275` | `fetchCommandTaskErrors`: `if (!res.ok) break;` — przy nieudanym odczycie `/tasks` raport mówi „błędy N" **bez ani jednego powodu** | ✅ NAPRAWIONE |
| **D-07** | 🟠 | brak | **Brak ponownej weryfikacji** ofert `pending`. Jedyna droga to ponowne wysłanie END (kolejny zapis), a nie sam odczyt | ✅ NAPRAWIONE |
| **D-08** | 🟡 | `lib/allegro.ts:609-635` | 429 bez wykładniczego backoffu (stałe `Retry-After`/2 s, 2 próby); **5xx nie ponawiane wcale** | ✅ NAPRAWIONE |
| **D-09** | 🟡 | `lib/dedup-apply.ts:197-219`, `lib/dedup-fetch.ts:280` | Odczyty kontrolne **nie mają jawnego `cache: "no-store"`** — poprawność zależy od `dynamic = "force-dynamic"` w segmencie trasy. Weryfikacja nie może zależeć od konfiguracji sąsiedniego pliku | ✅ NAPRAWIONE |
| **D-10** | 🟡 | `components/offer-duplicates.tsx:266-286` | `loadAllActiveIds`: błąd w połowie paginacji **wyrzuca całą listę** (zebrane ID przepadają), a limit 100 stron obcina po cichu przy >100 000 ofert | ✅ NAPRAWIONE |
| **D-11** | 🟡 | `lib/dedup-apply.ts:51`, `app/api/dedup/end/route.ts:46` | Limit bezpieczeństwa jest **stały (20)** i nie zna wielkości konta. Zadanie wymaga progu względnego („>20 % konta → wstrzymaj") | ✅ NAPRAWIONE |
| **D-12** | 🟡 | `lib/dedup-fetch.ts:61-71` | `firstParameterValue` bierze **pierwszą** wartość parametru wielowartościowego — oferta-zestaw z kilkoma EAN-ami może zostać zgrupowana po EAN-ie pierwszego składnika | ✅ NAPRAWIONE |
| **D-13** | ⚪ | `lib/dedup-detect.ts:624-628` | `isLiveOffer` przepuszcza ofertę **bez statusu** (świadoma decyzja, `CLAUDE.md` sekcja 9). Bezpieczne dla wykrywania; w ścieżce zamykania brak statusu nie powinien jednak być traktowany jak „aktywna" bez adnotacji | ✅ ROZSTRZYGNIĘTE |
| **D-14** | ⚪ | `types/index.ts:850-874` | Model statusów ma 5 wartości; zadanie wymaga 8 rozłącznych stanów | ✅ NAPRAWIONE |
| **D-15** | ⚪ | brak | **Brak skryptu korekty danych historycznych** — dziennik `dedup-audit` zawiera wpisy `result: "ok"` sprzed naprawy z 2026-09-02, których nikt nie zweryfikował | ✅ SKRYPT GOTOWY (nieuruchomiony) |
| **D-16** | 🔴 | `lib/dedup-detect.ts:252-262` | **Warianty (kolor / pojemność / odcień) o wspólnym EAN-ie wychodzą jako CZYSTY duplikat.** `Math.max(jaccard, levenshtein)` może wynik tylko podnieść, a Levenshtein na sklejonych tokenach jest zależny od długości tytułu: zmierzone 0,9310 / 0,9726 / 0,9655 przy progu 0,90 | ✅ NAPRAWIONE |
| **D-17** | 🟡 | `lib/dedup-detect.ts:367` | Próg 0,90 **nigdy nie skalibrowany na danych tego sklepu** (Faza 6 niewykonana) — a przy `max` z dwóch miar jego podniesienie samo w sobie problemu z D-16 nie rozwiązuje | ✅ ROZSTRZYGNIĘTE (patrz D-16) |

---

## 4. PRZYCZYNA ŹRÓDŁOWA FAŁSZYWYCH RAPORTÓW (wniosek Fazy I)

Mechanizm ma **dwa piętra**, oba we współdzielonym silniku `lib/allegro.ts`.

### Piętro 1 — polecenie jest asynchroniczne, a wynik per oferta nie jest czytany (D-01)

```ts
// lib/allegro.ts:2360
const counts = await waitForCommand(token, resource, commandId, {...});
success += counts.success;
failed  += counts.failed;
if (counts.failed > 0) {                                    // <- JEDYNY warunek
  errors.push(...(await fetchCommandTaskErrors(...)));      //    czytania /tasks
}
```

Allegro zwraca wynik **per oferta** dopiero w `GET /sale/offer-publication-commands/{id}/tasks`.
Kod czyta stamtąd **wyłącznie błędy i wyłącznie wtedy, gdy zbiorczy licznik `failed` jest
niezerowy**. Nie istnieje więc żadna informacja „ta konkretna oferta została zakończona" —
jest tylko liczba. Wszystko, co dalej mówi „zakończono ofertę X", jest wnioskowaniem z sumy,
nie odczytem faktu.

### Piętro 2 — paczka może zniknąć bez śladu (D-02)

```ts
// lib/allegro.ts:2251
const done = Boolean(data?.completedAt) || (total > 0 && success + failed >= total);
...
// lib/allegro.ts:2368
if (!counts.done) { pending += batch.length - counts.success - counts.failed; }
```

Gdy Allegro odpowie z `completedAt`, ale bez rozpisanego `taskCount` (albo z zerami),
`done === true`, `success === 0`, `failed === 0` → gałąź `pending` **nie wykonuje się**.
Dla całej paczki nie powstaje ani sukces, ani błąd, ani „w toku".
`summarizeOutcome` (`:2488`) wylicza wtedy `ok = (failed===0 && pending===0)` = **`true`**
i zwraca `message: undefined`. To jest dokładnie „2xx = sukces", tylko o jedno piętro wyżej.

### Dlaczego dedup mimo to nie kłamie dziś tak jak w sierpniu

Naprawa z 2026-09-02 dokłada `verifyEnded` (`dedup-apply.ts:191`), który czyta prawdziwy
`publication.status` i wymaga go do statusu `ok`. To **łata objaw w jednym miejscu**, a nie
przyczynę:

1. ścieżka **„Przywróć zakończone"** (`offer-duplicates.tsx:460`) nadal ufa `r.ok` (D-05);
2. zakładka **„Wyłączanie ofert"** korzysta z tego samego silnika bez żadnej weryfikacji;
3. `verifyEnded` nie odróżnia „polecenie w toku" od „Allegro zgłosiło sukces, a oferta żyje" (D-04);
4. brak stanu **przed** operacją (D-03) sprawia, że `ok` znaczy „oferta jest teraz zakończona",
   a nie „ta operacja ją zakończyła" — przy ponownym uruchomieniu daje to sukces bez pracy.

❓ **Czego Faza I NIE rozstrzyga:** czy objaw zgłoszony przez użytkownika („raportuje zamknięcie,
oferta zostaje aktywna") pochodzi z wersji sprzed 2026-09-02, czy występuje nadal. Rozstrzygnie
to wyłącznie przebieg na koncie albo wpis w dzienniku audytu. Naprawa i tak jest potrzebna
w obu przypadkach, bo D-01 i D-02 są udowodnione w kodzie niezależnie od objawu.

---

## 5. Tabela wpływu zmian

Dla każdej zmiany: **co jeszcze z tego korzysta → jakie miało założenia → co się stało po zmianie → jak to zweryfikowano**.

| Zmiana | Co jeszcze z tego korzysta | Założenie tych miejsc | Efekt po zmianie | Zweryfikowane |
|---|---|---|---|---|
| `runOfferCommand` liczy wynik z zadań per oferta | `changeOffersPublication` (Duplikaty, „Wyłączanie ofert", „Przywróć zakończone"), `hardEndOffers`, `restoreOfferQuantities` | „`success` = licznik `taskCount.success` z Allegro" | `success` = liczba ofert z zadaniem `SUCCESS`; brak zadania → `pending` | 22 testy ścieżki zamykania + sonda na atrapie dla `/api/allegro/publication` |
| `waitForCommand` wymaga rozpisanych zadań | jw. | „`completedAt` = koniec pracy" | polecenie bez zadań nie jest rozliczone; log `completedAt bez rozpisanych zadań` | test 1C; sonda: `ok:true→ok:false`, `pending:2` |
| `summarizeOutcome`: `ok` wymaga `success === requested`, nowe pole `pending` | `PublicationResult` — `offer-disable.tsx`, `offer-duplicates.tsx` (restore), trasa `/api/allegro/publication` | „`ok` = brak błędów" | `ok` tylko przy komplecie potwierdzeń; `offer-disable` dostał pieczątkę „Bez potwierdzenia" | `tsc` wskazał wszystkie odczyty; poprawka w Fazie V |
| `DedupEndItemResult.status` → 8 stanów | panel wyniku, usuwanie z listy, „Przywróć zakończone", toasty, dziennik | porównania do `"ok"`/`"pending"`/`"skipped"`/`"error"`/`"dry-run"` | wszystkie odczyty przepisane; `tsc` wyłapał 20 miejsc | przegląd w przeglądarce: wszystkie 8 stanów renderuje się z własną etykietą |
| `reviewOffer` czyta stan PRZED operacją | tylko moduł duplikatów | brak — bramki nie było | oferta nieaktywna / aukcja / bez EAN-u → pominięta; idempotencja przebiegu | testy 2A, 2B, 2C, 2D, 2E, 3B |
| `expectedEans` w żądaniu | `components/offer-duplicates.tsx` (jedyny klient trasy) | brak — pola nie było | raport nieaktualny = oferta pominięta, nie zamknięta | test 2D + podgląd ciała żądania w przeglądarce |
| Próg udziału w koncie | jw. | brak | wstrzymanie + osobne potwierdzenie; próg od 50 ofert, żeby nie zapalał się zawsze | testy 3D i 3E |
| `findVariantDifferences` | `buildDedupReport` → raport, eksport CSV/XLSX, liczniki „Czyste duplikaty" | „status grupy zależy od zestawu, tytułów i ceny" | doszedł czwarty powód; eksport ma osobną kolumnę | 17 testów logiki + podgląd: grupa z podobieństwem 91 % idzie do weryfikacji |
| `eanValueCount` (wiele kodów EAN) | jw. | „parametr GTIN ma jedną wartość" | grupa z ofertą wielokodową → DO_WERYFIKACJI | 4 testy logiki |
| 429 z backoffem + 5xx na GET | **cały** `lib/allegro.ts` — wszystkie zakładki | „429 → stałe 2 s; 5xx → poddaj się" | odczyty są odporniejsze; zapisy NIE są ponawiane | testy 4A, 4B, 4C |
| `cache: "no-store"` na odczytach oferty | moduł duplikatów | „`force-dynamic` w trasie wystarczy" | poprawność nie zależy od konfiguracji sąsiedniego pliku | przegląd kodu |
| `loadAllActiveIds` zwraca wynik częściowy | zakładka Duplikaty | „błąd = brak wyników" | częściowy skan + jawne ostrzeżenie | przegląd kodu |
| Migracja dziennika (`legacy`) | dialog „Dziennik decyzji" | „`result` ma 4 wartości" | stare `"ok"` → `CLOSE_REQUESTED` + pieczątka „sprzed weryfikacji" | `tsc`; wynik wpisu jest teraz w ogóle pokazywany |
| `auditDecision(state)` | dziennik audytu | „decyzja wynika z trybu uruchomienia" | oferta zablokowana ma `SKIPPED`, nie `END` | test 2F |
| Wyjątek polecenia nie wywraca żądania | zakładka Duplikaty | „błąd = 500 bez raportu" | pełny raport per oferta mimo awarii polecenia | test 1F |
| Budżet czasu weryfikacji (90 s) | jw. | brak budżetu | po wyczerpaniu → `VERIFICATION_PENDING`, nigdy „gotowe" | przegląd kodu; `maxDuration = 300` |

---

## 6. FAZA V — powtórny audyt całościowy

Przejście całej ścieżki z sekcji 2 od nowa, **cztery razy**, do przebiegu bez znalezisk.

### Przebieg 1 — 3 znaleziska

| # | Znalezisko | Naprawa |
|---|---|---|
| V-1 | `offer-disable.tsx` pokazywał „Sukces / Błędy / Wysłano", ale nie nową kategorię `pending`. Po zaostrzeniu warunku sukcesu podsumowanie mówiłoby „Potwierdzone: 0, Wysłano: 5" i nie tłumaczyło, gdzie podziało się pięć ofert. | pieczątka „Bez potwierdzenia: N" (ton ostrzegawczy, nie błąd) + „Sukces" → „Potwierdzone" |
| V-2 | Próg udziału w koncie odpalał się przy **każdym** normalnym przebiegu (skan kilkunastu ID → zamknięcie kilku zawsze przekracza 20 %). Ostrzeżenie, które zapala się zawsze, przestaje być ostrzeżeniem. | próg działa od 50 przeskanowanych ofert; test 3E pilnuje, że mały skan przechodzi bez tarcia |
| V-3 | Klient rozstrzygał „czy coś poleciało" po własnym parametrze żądania, a nagłówek panelu po odpowiedzi serwera — dwa źródła prawdy. | oba czytają odpowiedź serwera |

### Przebieg 2 — 4 znaleziska

| # | Znalezisko | Naprawa |
|---|---|---|
| V-4 | Tablica szerokości kolumn XLSX miała 17 pozycji przy 18 nagłówkach (po dołożeniu „Różnice wariantu"). W Excelu wygląda jak zła kolumna danych, nie jak zła szerokość. | brakująca pozycja + ostrzeżenie w konsoli przy przyszłym rozjeździe |
| V-5 | `recheckUnresolved` przeliczał liczniki, ale zostawiał **zdanie podsumowania z poprzedniego przebiegu** — raport mógłby mówić „ROZBIEŻNOŚCI 1" nad odświeżoną listą, w której rozbieżności już nie ma. | `message` przeliczany razem z licznikami, z przedrostkiem „Po ponownym sprawdzeniu:" |
| V-6 | Wyjątek z polecenia END wywracał całe żądanie. Polecenie mogło już polecieć, więc odpowiedź 500 zostawiała użytkownika **bez żadnej informacji** o ofertach, które właśnie tknięto. | błąd łapany, stan ustala odczyt kontrolny; test 1F |
| V-7 | `verifyEnded` bez budżetu czasu — seria 429 (`Retry-After` do 30 s) mogła przekroczyć `maxDuration`. | budżet 90 s; po wyczerpaniu „nie wiadomo", nigdy „gotowe" |

### Przebieg 3 — 1 znalezisko

| # | Znalezisko | Naprawa |
|---|---|---|
| V-8 | `decision` w dzienniku wyprowadzana z trybu uruchomienia, nie ze stanu. Oferta **zablokowana przed wysłaniem czegokolwiek** trafiała do dziennika jako `decision: "END"` — dziennik twierdziłby, że próbowaliśmy ją zakończyć. | `auditDecision(state)`; test 2F |

### Przebieg 4 — BEZ ZNALEZISK ✅

Sprawdzone w tym przebiegu:
- odczyt `lib/dedup-apply.ts`, `lib/publication-outcome.ts` i zmienionego fragmentu `lib/allegro.ts` linia po linii;
- `@typescript-eslint/no-unused-vars` na wszystkich zmienionych plikach → **czysto**
  (3 nieużywane importy w `offer-disable.tsx` **są starsze niż ten audyt** — potwierdzone `git stash`);
- `tsc --noEmit`, `next lint`, `npm run build` — zielone, `/api/dedup/verify` w wypisie `Route (app)`;
- 137 + 186 + 131 + 22 = **476 testów** przechodzi.

### Odpowiedzi na pytania kontrolne z sekcji 7 zadania

| Pytanie | Odpowiedź |
|---|---|
| Czy zmiana modelu statusów rozjechała odczyty w innych modułach? | Nie. `tsc` wskazał wszystkie 20 miejsc, wszystkie przepisane. Jedyny moduł spoza dedupu (`offer-disable.tsx`) dostał brakującą kategorię (V-1). Eksport CSV/XLSX czyta **raport wykrywania**, nie wynik zamykania — nietknięty poza dodaną kolumną. |
| Czy migracja statusów historycznych zachowuje sens danych? | Tak — i celowo **nie awansuje** starych wpisów. `"ok"` znaczyło „polecenie wysłane, stanu nie sprawdzano", więc mapuje się na `CLOSE_REQUESTED`, nie `CLOSE_CONFIRMED`. Przepisanie na „potwierdzone" utrwaliłoby to samo kłamstwo pod nową nazwą. |
| Czy dodane odczyty kontrolne nie podwoiły liczby zapytań i nie wpadają w limit? | Podwoiły — z ~2N+3 do ~4N+3 na przebieg, przy twardym pułapie N = 20, czyli maks. ~83 żądania. Limit Allegro liczy się w tysiącach na minutę. Doszło **jedno** żądanie `/tasks` na paczkę (paczka to do 1000 ofert). |
| Czy zaostrzenie reguł nie wyłączyło funkcji w praktyce? | Nie. Detektor wariantu patrzy wyłącznie na tokeny różnicujące — różnica w słowie opisowym i liczba obecna po obu stronach nie zapalają sygnału (4 testy). Bramki serwerowe `SKIPPED_UNCERTAIN` odpalają się tylko przy braku/niezgodności EAN-u. Próg udziału naprawiony w V-2. Sprawdzone w przeglądarce: 3 grupy → 1 czysty duplikat, 2 do weryfikacji (obie faktycznie różne warianty). |
| Czy nowe ścieżki błędów nie blokują przetwarzania pozostałych ofert? | Nie. `reviewOffer` łapie własne błędy (wymóg `runWithConcurrency`), `fetchCommandTasks` zwraca `readFailed` zamiast rzucać, a wyjątek samego polecenia jest łapany (V-6). Test 1F: odrzucone polecenie daje pełny raport per oferta. |
| Czy nie powstały wyścigi między weryfikacją a zamykaniem? | Nie. `/api/dedup/verify` jest **wyłącznie czytająca** — nie ma czym ścigać się o zapis, a jej odpowiedź zawsze dotyczy stanu faktycznego w chwili odczytu. |
| Czy wszystkie testy — również spoza tej funkcji — przechodzą? | Tak: 137 opisów, 186 dedupu, 131 bloków, 22 ścieżki zamykania. |

---

## 7. Czego NIE naprawiono — z uzasadnieniem

| Rzecz | Dlaczego zostawiona | Rekomendacja |
|---|---|---|
| **Brak odczytu kontrolnego w zakładce „Wyłączanie ofert"** | Ta zakładka dopuszcza 2000 ofert na żądanie. Odczyt kontrolny każdej z nich nie zmieściłby się w `maxDuration = 300`, a obcięcie weryfikacji „do pierwszych N" byłoby gorsze niż jej brak — sugerowałoby, że resztę sprawdzono. Dostała za to **uczciwe liczniki**: `ok` wymaga kompletu potwierdzeń, a `pending` jest pokazywany osobno. | Jeśli ma mieć pełną weryfikację, potrzebny osobny przycisk „sprawdź stan" działający porcjami (jak `/api/dedup/verify`), a nie weryfikacja wpięta w zapis. |
| **`titleSimilarity` nadal bierze `Math.max` z dwóch miar** | Decyzja użytkownika (wybrany wariant „detektor tokenów różnicujących"). Zmiana miary przesunęłaby do weryfikacji także realne duplikaty, a próg problemu nie rozwiązuje — zmierzone przypadki dają 0,9655 i 0,9726. | Po pierwszym realnym skanie sprawdzić rozkład podobieństw i dopiero wtedy kalibrować (to jest Faza 6 w `docs/dedup/PROGRESS.md`). |
| **Próg 0,90 nadal nieskalibrowany** | Kalibracja wymaga realnych nazw z tego sklepu. Detektor wariantu zdejmuje najgroźniejszą konsekwencję złego progu. | Faza 6. |
| **`hardEndOffers` / `restoreOfferQuantities` bez odczytu kontrolnego** | Poza zakresem tego audytu (zakładka „Wyłączanie ofert"). Korzystają z naprawionego silnika, więc ich liczniki są już uczciwe. | Jeśli „Trwałe wyłączenie" ma być potwierdzane, wzorzec jest gotowy w `verifyEnded`. |
| **Nie znamy słownictwa statusów zadań dla poleceń ILOŚCIOWYCH** | `normalizeTaskStatus` rozpoznaje `SUCCESS/SUCCEEDED/DONE/OK`. Gdyby Allegro używało w `offer-quantity-change-commands` innego słowa, HARD_END raportowałby „bez potwierdzenia". **Myli się w stronę bezpieczną** (zaniża). | Przy pierwszym realnym HARD_END sprawdzić, czy licznik „Potwierdzone" się zgadza; jeśli nie — dopisać słowo do `normalizeTaskStatus`. |
| **3 nieużywane importy w `offer-disable.tsx`** | Starsze niż ten audyt (potwierdzone `git stash`), poza zakresem. | Sprzątnąć przy najbliższej pracy nad tą zakładką. |
| **Skrypt korekty danych historycznych NIE URUCHOMIONY** | Wymaga zgody właściciela konta; `--apply` zapisuje do produkcyjnego dziennika. | Uruchomić najpierw w trybie podglądu: `node scripts/dedup-audit-recheck.mjs --account=<ID>`. |
| **Pozostałe punkty audytu 2026-08-12** (brak limitu prób logowania, ciasteczko = SHA-256 hasła bez soli, nagłówki bezpieczeństwa, ReDoS, martwa trasa `/api/allegro/disconnect`) | Nie dotyczą funkcji „Duplikaty oferty". | Osobne zadanie — lista w `CLAUDE.md`, sekcja „Audyt 2026-08-12". |

---

## 8. Czego NADAL nie wiadomo bez realnego konta

🔴 Cała ścieżka jest teraz sprawdzona **przeciwko atrapie API Allegro**, a nie przeciwko Allegro.
Atrapa odtwarza zachowania opisane w dokumentacji (polecenie asynchroniczne, zadania per oferta,
statusy publikacji), ale nie może potwierdzić, że prawdziwe Allegro zachowuje się tak samo.

Co rozstrzygnie dopiero pierwszy realny przebieg:
1. **Czy w raporcie pojawi się `ROZBIEŻNOŚĆ`.** Jeśli tak — to jest właśnie ten objaw, który
   zgłosiłaś, i mamy teraz numer oferty oraz log `[dedup] ROZBIEŻNOŚĆ dla oferty …` z wynikiem
   zadania Allegro i statusem po zapisie.
2. **Czy `waitForCommand` loguje `completedAt bez rozpisanych zadań`.** To by znaczyło, że
   Allegro faktycznie odpowiada „zrobione" nic nie robiąc.
3. **Czy statusy zadań w `offer-quantity-change-commands` używają słowa `SUCCESS`** (patrz sekcja 7).

**Pierwszy przebieg rób w trybie próbnym, na JEDNEJ ofercie**, i przeczytaj sekcję „Wynik"
w całości — każdy z ośmiu stanów mówi dokładnie, co się stało.
