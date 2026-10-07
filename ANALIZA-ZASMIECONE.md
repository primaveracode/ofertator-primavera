# ANALIZA-ZASMIECONE.md

Audyt funkcji **„Analiza zaśmieconych ofert"** (zakładka 04) — zaostrzenie kryteriów
i optymalizacja kosztowa.

- **Data rozpoczęcia:** 2026-09-21
- **Stan dokumentu:** ETAP 0 — mapa i znaleziska. **Żaden kod nie został jeszcze zmieniony.**
- **Dokument nadrzędny:** `CLAUDE.md` (przyjęte jako `[ŚCIEŻKA_DO_PLIKU.md]` z zadania —
  ⚠️ do potwierdzenia przez użytkownika, patrz „Pytania otwarte" P-0).

---

## 0. Co narzuca CLAUDE.md (wytyczne nadrzędne) i gdzie implementacja od nich odbiega

### 0.1 Reguły domu wynikające z CLAUDE.md

| # | Reguła (źródło w CLAUDE.md) | Czy analiza zdjęć ją spełnia? |
|---|---|---|
| R1 | **Awaria NIGDY nie może udawać wyniku.** Po zapisie ODCZYTAJ i porównaj; brak potwierdzenia = „niepotwierdzone", nie „ok" (§„ZANIM DODASZ" p. 1, §6, §9, §11) | ⚠️ **CZĘŚCIOWO.** Werdykt `BLAD` istnieje i jest poprawnie wyłączony z liczników — to naprawa z §6. ALE `parseClassification` przy nierozpoznanej wartości pola `klasyfikacja` zwraca **`OK`** (`lib/image-analysis.ts:336`). Awaria semantyczna nadal udaje wynik „czyste". Patrz Z-01. |
| R2 | **`dryRun !== false` na KAŻDEJ trasie zapisującej** (p. 2) | ✅ `/api/cleanup/remove`, `/replace` — spełnione. `/analyze` nie zapisuje do Allegro, więc nie dotyczy. |
| R3 | **Allegro SERVER-ONLY**, korzystaj z istniejących eksportów `lib/allegro.ts`, nie twórz drugiego klienta (p. 3) | ✅ `analyze` używa `getOfferImages`. |
| R4 | **Każde wywołanie Anthropic to pieniądze.** Wymagane: bramka kosztu w UI, biała lista modeli walidowana NA SERWERZE, limit długości promptu (p. 4) | ⚠️ **CZĘŚCIOWO.** Bramka kosztu jest (`requestAnalysis`), biała lista jest (`isAllowedVisionModel`). Brak limitu długości promptu (prompt jest budowany na serwerze, więc mniejsze ryzyko) i **brak serwerowego limitu wydatków** — CLAUDE.md sam to przyznaje („świadomie poza zakresem"). Zadanie z tej sesji wymaga kill-switcha (sekcja 5 zlecenia). |
| R5 | **Operacje masowe: pułap + budżet czasu, nigdy ciche obcięcie.** Powyżej limitu odmawiaj CAŁEGO żądania (`too_many_offers`) (p. 5) | ❌ **NARUSZONE DWUKROTNIE.** `analyze/route.ts:44` robi `.slice(0, 5)` — **ciche obcięcie**, nie odmowa. `analyze/route.ts` ma `maxDuration = 300`, ale **nie ma żadnego budżetu czasu** (dla porównania `remove/route.ts:27` ma `TIME_BUDGET_MS = 250_000`). Patrz Z-02, Z-03. |
| R6 | **Nigdy nie kasuj danych użytkownika po cichu** (p. 6) | ✅ Naprawione w audycie 12.08 — dialog kosztu nie nadpisuje pola ID (`offer-cleanup.tsx`, komentarz przy `startConfirmedAnalysis`). |
| R7 | **Czysta logika → testy**, dopisz moduł do `tests/tsconfig.json` (jawna lista `files:`) (p. 7) | ❌ **Analiza zdjęć nie ma ANI JEDNEGO testu.** 487 testów w repo nie pokrywa `lib/image-analysis.ts` (moduł nie jest czysty — robi `fetch` do Anthropic). Patrz Z-16. |
| R8 | **Zasady kontrastu i rytmu UI**, zero emoji, ikony tylko `lucide-react` (p. 8, §10) | ✅ Zachowane; zmiany w tej sesji muszą to utrzymać. |
| R9 | **Sprawdzaj lokalnie w IZOLACJI** (puste Upstash + atrapa konta), posprzątaj pliki | ➡️ Obowiązuje w tej sesji. |
| R10 | **Wdrożenie tylko za wyraźną, każdorazową zgodą**, potwierdzane LOGAMI BUILDA | ➡️ Obowiązuje w tej sesji. |
| R11 | **Nie ruszaj tego, co działa** — bez refaktorów „przy okazji"; w `lib/allegro.ts` wolno głównie DODAWAĆ eksporty (§„Duplikaty — zasady stałe" p. 3) | ➡️ Obowiązuje. Ścieżki **usuwania / podmiany / przywracania zdjęć** są poza zakresem tego zadania i nie mogą być tknięte. |
| R12 | **Nowa zależność = ryzyko dla builda produkcyjnego** (§7, uzasadnienie rezygnacji z `@allegro/convert-description`) | 🔴 **KOLIZJA Z ZADANIEM.** Zlecenie wymaga pHash, OCR (Tesseract) i analizy pikseli. Patrz „Kolizje" K-1. |

### 0.2 Co CLAUDE.md narzuca w zakresie architektury tej konkretnej funkcji

- **Trzy niezależne źródła zdjęć w ofercie** (§5): `images` (edytowalne), `productSet[].product.images`
  (katalog, tylko podgląd), `description.sections[].items[].url` (opis). **Analiza dotyczy wyłącznie
  `images`.** CLAUDE.md nazywa mylenie ich „najczęstszym nieporozumieniem w tym projekcie".
- **Podział odpowiedzialności ustalony z użytkownikiem, „nie zmieniaj bez pytania"** (§5):
  podmiana = per zdjęcie (przycisk na kafelku), usuwanie = checkboxy + pasek akcji.
- **Cache**: klucz `PROMPT_VERSION + URL + czułość + kryteria + model`; zmiana któregokolwiek
  unieważnia i **kosztuje ponownie**.
- **`withLock` na zapisie cache** (audyt 12.08 p. 3) — read-modify-write bez blokady kasował
  wyniki równoległych paczek i wymuszał płatną powtórkę.
- **Czułość ≠ model** — czułość to fragment tekstu w prompcie, nie zmienia kosztu.
- **`BLAD` nie jest werdyktem** — nie liczy się do oznaczonych, checkbox zablokowany (§6).

### 0.3 Kolizje między zleceniem z tej sesji a CLAUDE.md — **wymagają decyzji użytkownika**

| # | Kolizja | Szczegóły |
|---|---|---|
| **K-1** | **Nowe zależności npm** vs. udokumentowana polityka ich unikania (§7) | Warstwa 1 zlecenia (OCR, pHash, sygnatura infografiki, próbkowanie tła) wymaga **dostępu do pikseli**. Dziś projekt nie ma ŻADNEJ biblioteki graficznej — zdjęcia nigdy nie są dekodowane, lecą do Anthropic jako URL. Opcje w P-3. |
| **K-2** | **`MAIN_NOT_WHITE_BG` = „tło inne niż białe"** vs. regulamin Allegro | Allegro dopuszcza **jednolite jasnoszare tło (HSV V ≥ 0,8)** w wybranych kategoriach (moda, obuwie, bagaż, Sport i turystyka, dzieci; okładki książek/gier/filmów także bez tła). Sklep to beauty/perfumeria — tych wyjątków nie obejmuje, więc „tylko białe" jest dla niego poprawne, ale reguła zapisana dosłownie stanie się źródłem fałszywych alarmów, jeśli asortyment się poszerzy. Propozycja w P-4. |
| **K-3** | **Usunięcie kryterium `phonePhoto`** | Nowa taksonomia ze zlecenia nie ma odpowiednika „amatorska fotka telefonem", a lista „co NIE jest naruszeniem" mówi wprost: „jakość zdjęcia, oświetlenie, cienie — **to nie jest przedmiot tej funkcji**". To świadome zawężenie zakresu i **utrata istniejącej funkcji**. Wymaga potwierdzenia — P-5. |
| **K-4** | **`PODEJRZANE`/`UNCERTAIN` nie może być liczone jako naruszenie** (sekcja 2 zlecenia) vs. obecne `flaggedCount = PODEJRZANE + ZASMIECONE` | Zmiana dotyka licznika, pieczątek, sortowania, filtrów i eksportu CSV. Patrz Z-05. |
| **K-5** | **Batch API (−50 %)** vs. „licznik na żywo" (sekcja 5 zlecenia) | Batch jest asynchroniczny (do 24 h), więc wyklucza pasek postępu w czasie rzeczywistym. Można je pogodzić tylko jako dwa tryby. P-7. |
| **K-6** | **`golden_set` 100–200 ręcznie oznaczonych zdjęć** vs. brak dostępu agenta do zdjęć użytkownika | Nie jestem w stanie sam oznaczyć zbioru złotego — to ocena merytoryczna właściciela sklepu i wymaga obejrzenia realnych zdjęć z konta. Propozycja przepływu w P-6. |

### 0.4 Decyzje użytkownika (2026-09-21)

| # | Pytanie | Rozstrzygnięcie |
|---|---|---|
| P-0 | Który plik to „nadrzędne wytyczne projektowe" | **`CLAUDE.md`** — potwierdzone |
| P-3 | Jak zmniejszać zdjęcia przed wysyłką | **`sharp`** — pełna przebudowa. Jedyna droga dająca cały zakres zlecenia: jedno pobranie bajtów daje SHA-256, pHash, heurystyki warstwy 1 **i** zmniejszenie. Świadome odstępstwo od ostrożności wobec nowych zależności (§7 CLAUDE.md) |
| P-6 | Jak zbudować zbiór złoty | **Ja pobieram i wstępnie etykietuję, użytkownik poprawia** w wygenerowanej stronie przeglądu |
| K-3 | Kryterium `phonePhoto` | **USUNĄĆ.** Amatorska fotka nie łamie żadnej reguły Allegro, więc nie jest tym, co Allegro mogłoby zdjąć. Świadoma utrata istniejącej funkcji |

Rozstrzygnięcia przyjęte jako domyślne (użytkownik nie zgłosił zastrzeżeń — do zmiany na żądanie):

| # | Kwestia | Przyjęto |
|---|---|---|
| P-1 | Regulamin niedostępny dla klienta automatycznego (403) | Ruleset dostaje adnotację **„źródło pośrednie, do potwierdzenia przez człowieka"** przy dacie weryfikacji |
| P-2 | `MAIN_NOT_WHITE_BG` a jasnoszare tło w części kategorii | Białe na sztywno (poprawne dla beauty); lista wyjątków zapisana w ruleście i przygotowana do włączenia |
| P-8 | Czułość i kryteria unieważniają cache | Model **zawsze** ocenia pełnym zestawem kategorii; czułość i odznaczone kryteria filtrują **wynik**. Przestawianie ustawień przestaje kosztować |
| P-9 | Kiedy wdrażać | **Nic nie jest wdrażane bez osobnej, wyraźnej zgody** (reguła R10) |

---

## 1. Mapa obecnej implementacji

### 1.1 Pliki

| Plik | Linie | Rola |
|---|---|---|
| `lib/image-analysis.ts` | 685 | **Rdzeń.** Prompt, wywołanie modelu, parsowanie, cache, telemetria tokenów. |
| `app/api/cleanup/analyze/route.ts` | 197 | Trasa płatnej analizy: oferta → zdjęcia → model → agregacja per oferta. |
| `app/api/cleanup/images/route.ts` | 96 | **Darmowe** wczytanie galerii (bez modelu). |
| `app/api/cleanup/remove/route.ts` | 219 | Usuwanie zdjęć (poza zakresem — R11). |
| `app/api/cleanup/replace/route.ts` | 204 | Podmiana zdjęcia plikiem (poza zakresem — R11). |
| `app/api/cleanup/backups/route.ts` | 113 | Kopie list URL-i (poza zakresem — R11). |
| `components/offer-cleanup.tsx` | 2353 | Całe UI zakładki: pole ID, bramka kosztu, pętla analizy, raport, siatka kafli, pasek usuwania. |
| `lib/export-cleanup.ts` | 122 | Eksport wyników do CSV/XLSX. |
| `config/models.ts` | 149 | `VISION_MODELS` + `costPer1k` + `isAllowedVisionModel`. |
| `types/index.ts` (318–435) | — | `ImageVerdict`, `DetectionCriteria`, `AnalysisSettings`, `RawImageClassification`, `AnalyzedImage`, `OfferAnalysisResult`. |

### 1.2 Przepływ — stan obecny

```
UI: pole ID ofert  /  plik  /  „Wybierz z listy"  /  „Wszystkie oferty z konta"
  │
  ├─ requestAnalysis(ids)                      offer-cleanup.tsx:262
  │    └─ ids.length > 5 ? dialog kosztu : start od razu
  │         koszt = ids × 6 zdjęć × costPer1k / 1000      (:241)
  │
  └─ runAnalysis(ids)                          offer-cleanup.tsx:~455
       └─ PĘTLA SEKWENCYJNA, JEDNA OFERTA = JEDNO ŻĄDANIE HTTP   (:471)
            POST /api/cleanup/analyze  { offerIds: [jedno ID], settings }
              │
              ├─ walidacja ID + .slice(0, 5)                  route:38–44  ← ciche obcięcie
              ├─ getOfferImages(accountId, offerId)           → lib/allegro.ts
              │    ├─ usesCatalogImages → pomiń ofertę (0 kosztu)
              │    └─ images: string[]  (adresy allegroimg.com)
              │
              └─ analyzeOfferImages(urls, settings)           image-analysis.ts:545
                   ├─ readCache()  — CAŁY cache z Upstash, do 5000 wpisów
                   ├─ runWithConcurrency(urls, 4, …)
                   │    ├─ pozycja 1 + skipFirstImage → skipped, bez kosztu
                   │    ├─ cacheKeyFor(url, settings)         :233
                   │    │    sha256(PROMPT_VERSION | URL | czułość | kryteria | model)
                   │    ├─ trafienie → zwróć, 0 kosztu
                   │    └─ pudło → classifyImage()            :370
                   │         POST https://api.anthropic.com/v1/messages
                   │           system: [ 1 blok, cache_control: ephemeral ]   ~6590 znaków
                   │           messages: [ image(source.type = "url"), text ]  ← PEŁNY ROZMIAR
                   │           max_tokens: 2048
                   │         → parseClassification()          :316
                   │              nierozpoznana klasyfikacja → "OK"   ← Z-01
                   │         → błąd/odmowa/obcięcie → AnthropicError → werdykt BLAD
                   ├─ mergeIntoCache(freshEntries) pod withLock          :279
                   └─ console.log("[image-analysis] zużycie tokenów")    :628
              │
              └─ agregacja per oferta                          route:127–159
                   flagged = ZASMIECONE + PODEJRZANE      ← Z-05
                   dirty   = ZASMIECONE
                   errored = BLAD
       │
       └─ setResults([...]) + domyślne zaznaczenie WSZYSTKICH ZASMIECONE   (:504)
```

### 1.3 Kto czyta wyniki analizy

| Miejsce | Co czyta | Wpływ planowanych zmian |
|---|---|---|
| `offer-cleanup.tsx:858–882` | `dirtyCount`, `flaggedCount` — podsumowanie, filtry („zaśmiecone" / „podejrzane"), sortowanie | **Zmienia się** (K-4) |
| `offer-cleanup.tsx:1506–1525` | pieczątki per oferta + `maxConfidence` | **Zmienia się** |
| `offer-cleanup.tsx:1564–1624` | obwódka kafla, checkbox, blokada dla `BLAD`/`catalogOnly` | **Zmienia się** (nowe werdykty) |
| `offer-cleanup.tsx:504` | domyślne zaznaczenie do usunięcia = wszystkie `ZASMIECONE` | **Zmienia się** (tylko `VIOLATION`) |
| `offer-cleanup.tsx:138–140` | `VerdictBadge` | **Zmienia się** |
| `lib/export-cleanup.ts:31,43,58` | kolumna `verdict` w CSV/XLSX | **Zmienia się** |
| `app/api/cleanup/images/route.ts` | tworzy `AnalyzedImage` z `notAnalyzed: true` (**bez** werdyktu) | Musi dalej działać — ścieżka darmowa |
| `app/api/cleanup/remove/route.ts` | **NIE czyta werdyktów** — dostaje gotową listę URL-i z UI | ✅ **Izolowane, nie ruszamy** |
| `app/api/cleanup/replace/route.ts` | j.w. | ✅ **Izolowane, nie ruszamy** |

> 🟢 **Dobra wiadomość dla bezpieczeństwa:** ścieżki, które faktycznie **zapisują** do Allegro
> (`remove`, `replace`, `backups`), nie zależą od werdyktów ani od struktury wyniku analizy —
> dostają z UI gotową listę adresów. Przebudowa klasyfikacji ich nie dotyka, więc bramki z §11
> (odczyt potwierdzający, `pending`, druga idempotentna próba) pozostają nienaruszone.

---

## 2. Znaleziska

Waga: 🔴 krytyczne · 🟠 istotne · 🟡 drobne · 💸 kosztowe

### 🔴 Krytyczne

#### Z-01 — Nierozpoznana klasyfikacja modelu cicho staje się „OK" (czyste)
- **Plik:** `lib/image-analysis.ts:331–336`
- **Kod:**
  ```ts
  const verdict: ImageVerdict =
    raw === "ZASMIECONE" || raw === "ZAŚMIECONE" ? "ZASMIECONE"
      : raw === "PODEJRZANE" ? "PODEJRZANE"
        : "OK";           // ← wszystko inne
  ```
- **Przyczyna:** `else` jest domyślnym „OK" zamiast odrzucenia odpowiedzi.
- **Skutek:** JSON składniowo poprawny, ale z pustym / literówkowym / anglojęzycznym
  (`"VIOLATION"`, `"CLEAN"`, `"DIRTY"`) polem `klasyfikacja` daje **„zdjęcie czyste"**.
  Brak pola `klasyfikacja` w ogóle → `String(undefined ?? "")` → `""` → **„OK"**.
  To ta sama klasa błędu, którą CLAUDE.md §6 nazywa naprawioną („awaria NIGDY nie może
  udawać wyniku") — naprawiono wtedy ścieżkę `catch`, ale **nie** ścieżkę „JSON się sparsował,
  tylko treść jest bez sensu".
- **Naprawa:** nierozpoznana wartość ⇒ odpowiedź odrzucona ⇒ ponowienie z korektą ⇒ po drugiej
  porażce `ANALYSIS_FAILED`. Zgodne z sekcją 4 zlecenia.

#### Z-02 — Ciche obcięcie listy ofert zamiast odmowy żądania
- **Plik:** `app/api/cleanup/analyze/route.ts:44` — `.slice(0, MAX_OFFERS_PER_REQUEST)`
- **Przyczyna:** limit egzekwowany przez przycięcie.
- **Skutek:** żądanie z 20 ofertami zwraca wynik dla 5 i **HTTP 200**. Klient (dzisiaj) wysyła
  po jednej ofercie, więc błąd jest utajony — ale każdy nowy kod wołający tę trasę hurtem
  dostanie „udaną" analizę 25 % listy. Wprost łamie regułę R5.
- **Naprawa:** `too_many_offers` (400) na całe żądanie, jak w `/api/allegro/publication`,
  `/api/allegro/copy`, `/api/blocks/apply`.

#### Z-03 — Brak budżetu czasu w trasie analizy
- **Plik:** `app/api/cleanup/analyze/route.ts:17` (`maxDuration = 300`), brak `TIME_BUDGET_MS`
- **Przyczyna:** przeoczenie; siostrzana trasa `remove/route.ts:27` budżet ma.
- **Skutek:** przy 5 ofertach × ~10 zdjęć i wolnym API funkcja zostaje ubita przez platformę.
  Klient dostaje błąd sieci, **a tokeny za już wykonane wywołania są zapłacone** i — jeśli
  `mergeIntoCache` nie zdążył — **bezpowrotnie stracone**. Płacimy dwa razy za to samo zdjęcie.
- **Naprawa:** `TIME_BUDGET_MS = 250_000`; oferty nietknięte wracają jako „nie podjęto próby";
  scalanie cache po **każdej ofercie**, nie na końcu żądania.

#### Z-04 — Klucz cache nie rozróżnia pozycji zdjęcia (miniatura vs. galeria)
- **Plik:** `lib/image-analysis.ts:233–242`
- **Przyczyna:** klucz to `PROMPT_VERSION | URL | czułość | kryteria | model` — bez pozycji.
- **Skutek:** **dzisiaj nieszkodliwe** (prompt nie zna pozycji, więc werdykt od niej nie zależy).
  **Po wdrożeniu reguł `MAIN_*` staje się krytyczne**: ten sam plik użyty jako miniaturka
  w ofercie A i jako czwarte zdjęcie w ofercie B dostałby werdykt z tej, która trafiła pierwsza.
  Zlecenie wskazuje to wprost (sekcja 8 i 10).
- **Naprawa:** do klucza wchodzi **klasa pozycji** (`main` | `gallery`), nie numer pozycji
  (inaczej ten sam obraz na pozycji 3 i 5 liczyłby się dwa razy bez powodu).

#### Z-05 — „PODEJRZANE" liczone jako naruszenie
- **Pliki:** `app/api/cleanup/analyze/route.ts:127–131`; `types/index.ts:405`;
  `components/offer-cleanup.tsx:876, 882, 1512, 1516, 1525`
- **Przyczyna:** `flaggedCount = ZASMIECONE + PODEJRZANE` z założenia.
- **Skutek:** licznik „oznaczonych" i pieczątka na ofercie mieszają pewność z niepewnością.
  Sekcja 2 zlecenia zakazuje tego wprost. Praktycznie: użytkownik widzi „8 oznaczonych",
  otwiera i znajduje 2 realne naruszenia — dokładnie ten „koszt czasu na weryfikację",
  który zlecenie nazywa drugą stratą po kredytach.
- **Naprawa:** trzy rozdzielne liczniki (`violations` / `uncertain` / `failed`), osobna lista
  do ręcznego przejrzenia, `UNCERTAIN` nigdy w liczniku naruszeń.

### 💸 Kosztowe

#### Z-06 — Zdjęcia idą do modelu w PEŁNEJ rozdzielczości (największy pojedynczy koszt)
- **Plik:** `lib/image-analysis.ts:407` — `{ type: "image", source: { type: "url", url } }`
- **Przyczyna:** obraz przekazywany przez URL; Anthropic pobiera **oryginał** z allegroimg.com.
  Kod nie ma żadnej kontroli nad rozdzielczością.
- **Fakty (zweryfikowane w dokumentacji Anthropic, 2026-09-21 — patrz §6 Źródła):**
  - koszt = `⌈szerokość / 28⌉ × ⌈wysokość / 28⌉` **tokenów wizyjnych**;
  - **`claude-sonnet-5` należy do warstwy wysokiej rozdzielczości** („Claude 4.7 and later"):
    dłuższy bok do 2576 px, **do 4784 tokenów wizyjnych** na zdjęcie;
  - `claude-haiku-4-5`, `claude-sonnet-4-6`, `claude-sonnet-4-5` → warstwa standardowa:
    dłuższy bok 1568 px, **maks. 1568 tokenów**;
  - Allegro dopuszcza zdjęcia do **2560 × 2560** (§5 CLAUDE.md).
- **Skutek:** typowe kwadratowe zdjęcie 2000 × 2000 kosztuje na Sonnet 5 **4761 tokenów
  wizyjnych** — **3,4× więcej** niż „~1400 tokenów obrazu" zapisane w `config/models.ts:50`
  i w CLAUDE.md. Domyślny model jest jednocześnie jedynym w liście, który wchodzi w warstwę
  wysokiej rozdzielczości, czyli **płacimy premię 3× za rozdzielczość, której do rozpoznania
  planszy reklamowej nie potrzebujemy**.
- **Naprawa:** zmniejszać obraz **przed** wysyłką (docelowo dłuższy bok 768 px → **784 tokeny**,
  czyli **6,1× taniej**). Trzy możliwe drogi — patrz P-3.

| Zdjęcie źródłowe | Sonnet 5 (wys. rozdz.) | Haiku 4.5 (standard) | po zmniejszeniu do 768 px |
|---|---|---|---|
| 800 × 800 | 841 tok. | 841 tok. | 784 tok. |
| 1200 × 1200 | 1849 tok. | 1521 tok. (przycięte) | 784 tok. |
| 2000 × 2000 | **4761 tok.** (przycięte) | 1521 tok. (przycięte) | **784 tok.** |
| 2560 × 2560 | **4761 tok.** (przycięte) | 1521 tok. (przycięte) | **784 tok.** |

#### Z-07 — `costPer1k` opiera się na nieprawdziwym modelu kosztu
- **Plik:** `config/models.ts:49–50, 63, 69, 75, 81`
- **Przyczyna:** stała „~1400 tokenów wizualnych + ~1800 tokenów promptu + ~200 odpowiedzi",
  niezależna od rozmiaru zdjęcia i od warstwy rozdzielczości modelu.
- **Skutek:** szacunek w dialogu kosztu (`offer-cleanup.tsx:241`) bywa **zaniżony 2×**.
  Przy 300 ofertach dialog obiecuje ~$16,20, a realny rachunek przy zdjęciach 2000 px
  to ~$21,7. Użytkownik akceptuje kwotę, której nie zobaczy na fakturze.
- **Naprawa:** koszt liczony z **rzeczywistych wymiarów** zdjęć (znanych po darmowym
  `/api/cleanup/images`) i z **faktycznych stawek** modelu, plus odjęcie trafień w cache.

#### Z-08 — Cache kluczowany po URL-u, nie po treści obrazu; brak deduplikacji i pHash
- **Plik:** `lib/image-analysis.ts:233–242`
- **Przyczyna:** projekt pierwotny — „te same zdjęcia powtarzają się w wielu ofertach"
  (komentarz w nagłówku pliku) zakłada **ten sam URL**.
- **Skutek:** ten sam plik wgrany dwa razy do Allegro (co przy kopiowaniu ofert i przy
  `ensureBlockImage` z §12 dzieje się **regularnie** — każdy upload daje NOWY adres)
  dostaje dwa różne adresy i jest **analizowany i opłacany dwa razy**. Wariant tego samego
  obrazu w innym rozmiarze — tak samo. Zlecenie wskazuje tę warstwę jako „największą
  oszczędność, wdrażaj pierwszą".
- **Naprawa:** klucz = `SHA-256 bajtów` + **pHash** z progiem podobieństwa; URL pozostaje
  jako szybka ścieżka pomocnicza.

#### Z-09 — Eksmisja z cache kasuje opłacone wyniki

> ✅ **NAPRAWIONE 2026-10-07** (po audycie zewnętrznym): cache ocen to jeden klucz na zdjęcie
> (`img-cls.{skrót}`, TTL 180 dni) bez limitu 5000; stary wspólny klucz jest jednorazowo przenoszony
> i usuwany (`lib/image-analysis.ts` → `migrateLegacyCache`). Klucz nadal po ADRESIE, nie po treści
> (klucz po treści — etap 3 planu, nie zrobione). Opis poniżej jest historyczny.
- **Plik:** `lib/image-analysis.ts:65` (`CACHE_MAX_ENTRIES = 5000`), `:247–262`
- **Przyczyna:** twardy limit, eksmisja najstarszych po znaczniku czasu.
- **Skutek:** konto z 2000 ofert × ~6 zdjęć = ~12 000 zdjęć **nie mieści się w cache**.
  Drugi pełny skan konta **opłaca ponownie co najmniej 7000 zdjęć**, mimo że nic się nie
  zmieniło. Przy dzisiejszych stawkach to ~$84 wyrzucone przy każdym powtórnym skanie.
  Dodatkowo cały cache jest **jednym kluczem Redis** — przy 12 000 wpisów to wielomegabajtowy
  JSON czytany i zapisywany przy **każdej ofercie**.
- **Naprawa:** wpisy pod osobnymi kluczami (`image-verdict:{hash}`), bez globalnego limitu
  (albo z limitem rzędu 10⁵), odczyt punktowy zamiast całościowego. Ten sam wzorzec, co
  `block-snapshot:{blockId}:{offerId}` w §12 („ciężkie dane pod osobnymi kluczami").

#### Z-10 — Jedna oferta = jedno żądanie HTTP; brak grupowania zdjęć w jedno wywołanie modelu
- **Pliki:** `components/offer-cleanup.tsx:471` (pętla sekwencyjna), `lib/image-analysis.ts:383`
- **Skutek:** przy ~6 zdjęciach na ofertę płacimy **6× prompt systemowy** (łagodzone przez
  prompt caching do 0,1× stawki) i **6× narzut odpowiedzi** (~200 tokenów wyjściowych każde,
  **nie** objętych cache i płatnych stawką wyjściową, 5× wyższą niż wejściowa).
  Dodatkowo pełny odczyt i zapis cache **na każdą ofertę**.
- **Naprawa:** jedno wywołanie na **grupę zdjęć, które nie trafiły w cache**, z odpowiedzią
  w postaci tablicy werdyktów. ⚠️ Indeksy muszą odnosić się do **listy wysłanej**, nie do
  galerii oferty — to dokładnie regresja, przed którą ostrzega sekcja 8 zlecenia.

#### Z-11 — Brak trybu Batch API (−50 %)
- **Przyczyna:** funkcja nie istnieje.
- **Skutek:** duże skany całego konta płacą pełną stawkę, choć nie są wrażliwe na czas.
- **Naprawa:** opcjonalny tryb wsadowy. ⚠️ Kolizja z „licznikiem na żywo" — K-5 / P-7.

#### Z-12 — Brak serwerowego limitu wydatków (kill-switch)
- **Przyczyna:** CLAUDE.md przyznaje to wprost („świadomie poza zakresem").
- **Skutek:** klient pętli po paczkach, więc limit 5 ofert na żądanie nie chroni budżetu.
  Kredyty Anthropic **już raz się skończyły** przez masową analizę.
- **Naprawa:** licznik wydatków w magazynie + twardy limit na przebieg i dzienny, egzekwowany
  **na serwerze**, z zatrzymaniem w spójnym stanie (sekcja 5 zlecenia).

### 🟠 Istotne

#### Z-13 — Brak obsługi zdjęcia niedostępnego / uszkodzonego jako osobnego stanu
- **Przyczyna:** obraz pobiera Anthropic, nie my. Błąd pobrania wraca jako zwykły błąd API
  → werdykt `BLAD`, wymieszany z odmowami i awariami sieci.
- **Skutek:** nie da się odróżnić „zdjęcia nie ma" (problem oferty, do naprawy przez człowieka)
  od „API padło" (do ponowienia). Zlecenie wymaga `IMAGE_UNAVAILABLE`.

#### Z-14 — Brak wznawiania przerwanego przebiegu
- **Plik:** `components/offer-cleanup.tsx:471–520`
- **Skutek:** „Przerwij" albo błąd sieci kończy przebieg; stan żyje wyłącznie w pamięci
  komponentu. Odświeżenie strony gubi wyniki. Chroni przed podwójnym kosztem tylko cache
  (a ten ma limit 5000 — Z-09).

#### Z-15 — Czułość i kryteria mnożą klucze cache
- **Plik:** `lib/image-analysis.ts:233–242`
- **Skutek:** zmiana czułości z „średniej" na „wysoką" **unieważnia cały cache** i każe
  zapłacić za cały skan od nowa. 3 czułości × 64 kombinacje kryteriów = do 192 kluczy
  na jedno zdjęcie i model. Użytkownik nie ma jak tego przewidzieć.
- **Naprawa:** jeden ustabilizowany `ruleset_version`; czułość i wybór kryteriów stosowane
  **po stronie odbioru werdyktu** (model zawsze ocenia pełnym zestawem kategorii, a filtr
  decyduje, co pokazać) — wtedy zmiana ustawień jest **darmowa**.

#### Z-16 — Zero testów
- **Skutek:** 487 testów w repo nie dotyka tej funkcji. Cała logika (parsowanie odpowiedzi,
  klucz cache, agregacja, progi) jest niepokryta. Reguła R7 wymaga wydzielenia czystej logiki
  do modułu bez sieci i dopisania go do `tests/tsconfig.json` (jawna lista `files:`).

### 🟡 Drobne

| # | Znalezisko | Plik:linia |
|---|---|---|
| Z-17 | Brak pewności ⇒ `pewnosc: 50` po cichu (nierozpoznana liczba staje się średnią pewnością) | `lib/image-analysis.ts:349–351` |
| Z-18 | `max_tokens: 2048` przy oczekiwanym JSON-ie ~200 tokenów — nie kosztuje wprost, ale pozwala modelowi pisać eseje w polu `powod` | `lib/image-analysis.ts:383` |
| Z-19 | `looksLikeRefusal` zawiera igłę `"polityk"` — trafi w polskie słowo „polityka" w uzasadnieniu modelu i zamieni poprawny werdykt w błąd odmowy | `lib/image-analysis.ts:305` |
| Z-20 | `VISION_CONCURRENCY = 4` bez związku z realnymi limitami dostawcy; brak globalnego licznika równoległości między ofertami | `lib/image-analysis.ts:53` |
| Z-21 | Szacunek „~6 zdjęć na ofertę" jest zaszyty w dwóch miejscach UI, mimo że po darmowym `/api/cleanup/images` znamy liczbę dokładnie | `components/offer-cleanup.tsx:241, 285` |

---

## 3. Koszt — stan obecny (WYLICZONY, nie zmierzony)

Założenia: prompt systemowy 6590 znaków ≈ **2400 tokenów** (CLAUDE.md podaje 2200–2600,
zmierzone), odpowiedź ≈ **200 tokenów**, prompt caching trafia (odczyt 0,1× stawki wejściowej).
Stawki z dokumentacji Anthropic na 2026-09-21.

| Pozycja | Sonnet 5 ($2 / $10 za MTok) | Haiku 4.5 ($1 / $5 za MTok) |
|---|---|---|
| Tokeny wizyjne (zdjęcie 2000 × 2000) | 4761 → **$0,00952** | 1521 → **$0,00152** |
| Prompt systemowy z cache (2400 tok.) | $0,00048 | $0,00024 |
| Odpowiedź (200 tok.) | $0,00200 | $0,00100 |
| **Razem / zdjęcie** | **≈ $0,0120** | **≈ $0,0028** |
| **Razem / 1000 zdjęć** | **≈ $12,0** | **≈ $2,8** |
| Deklarowane w `config/models.ts` | $9,0 | $4,0 |

> 🔴 Deklarowany koszt Sonnet 5 jest **zaniżony o ~25 %** dla zdjęć 2000 px i o ~33 % dla 2560 px,
> a dla Haiku **zawyżony** — bo model kosztu ignoruje zarówno wymiary zdjęcia, jak i to,
> że tylko Sonnet 5 wchodzi w warstwę wysokiej rozdzielczości. Nie chodzi o „poprawienie liczby":
> **model kosztu nie ma parametru, który o koszcie decyduje najmocniej** (rozdzielczość).

### 3.1 Prognoza po optymalizacji (WYLICZONA — do potwierdzenia pomiarem)

Zmniejszenie do 768 px + grupowanie 6 zdjęć w jedno wywołanie + cache/dedup:

| Wariant | Koszt / 1000 zdjęć | Względem dziś |
|---|---|---|
| Dziś: Sonnet 5, pełna rozdzielczość, 1 zdjęcie = 1 wywołanie | **~$12,0** | — |
| Sonnet 5, 768 px, grupowane | **~$2,6** | **4,7× taniej** |
| Haiku 4.5, 768 px, grupowane | **~$1,3** | **9× taniej** |
| Haiku 4.5, 768 px, grupowane, **Batch API** | **~$0,65** | **18× taniej** |
| + deduplikacja (zależna od danych, przy 30 % powtórzeń) | **~$0,45** | **27× taniej** |

⚠️ Każdy wiersz poniżej pierwszego jest **hipotezą kosztową**, dopóki nie przejdzie
`golden_set`. Zmniejszenie do 768 px i zejście na Haiku to dokładnie te dwie zmiany,
które mogą uszkodzić odczyt drobnego tekstu na planszach — czyli **główne kryterium**
tej funkcji. Kolejność wdrażania w planie jest tak dobrana, żeby dało się zatrzymać
na dowolnym wierszu.

---

## 4. Tabela wpływu zmian (zmiana → wpływ → zweryfikowane miejsca)

> Wypełniana w trakcie implementacji, jeden wiersz na commit (sekcja 8 zlecenia).

| # | Zmiana | Co jeszcze z tego korzysta | Założenia tych miejsc | Co się zmienia | Zweryfikowano |
|---|---|---|---|---|---|
| 1 | **ETAP 0** — nowe moduły `lib/image-cost.ts` i `lib/image-dimensions.ts` + `scripts/measure-vision-tokens.mjs` | **NIC.** Oba moduły są nowe i jeszcze nieużywane przez aplikację; skrypt jest uruchamiany ręcznie | — | Nic w działającej aplikacji. Dochodzi model kosztu świadomy rozdzielczości, gotowy do podpięcia w etapie 5 | `npx tsc --noEmit` ✅, `npx next lint` ✅, **91 nowych testów** ✅, pozostałe 454 testy bez zmian ✅ |
| 2 | **ETAP 1a** — nowy czysty moduł `lib/image-ruleset.ts` (ruleset v3, kontrakt odpowiedzi, filtr czułości) | **NIC** — moduł nowy, jeszcze niepodpięty | — | Nic w działającej aplikacji | `tsc` ✅, `lint` ✅, **112 nowych testów** ✅ |
| 3 | **ETAP 1b** — podpięcie rulesetu: `ImageVerdict` na 5 stanów, trzy rozdzielne liczniki, `too_many_offers`, budżet czasu | `lib/image-analysis.ts` (przepisany), `app/api/cleanup/analyze/route.ts`, `components/offer-cleanup.tsx`, `lib/export-cleanup.ts`, `types/index.ts` | Zakładały 4 werdykty (`OK/PODEJRZANE/ZASMIECONE/BLAD`), `flaggedCount` sumujący naruszenia z niepewnymi, `confidence` 0–100, 6 kryteriów wykrywania | 5 werdyktów; `violationCount` / `uncertainCount` / `failedCount` osobno; `confidence` 0–1 (formatowane przy wyświetlaniu); 9 kryteriów = filtr wyświetlania; nowa kolumna „Kategorie naruszenia" w eksporcie | `tsc` ✅, `lint` ✅, `npm run build` ✅, **665 testów** ✅, **weryfikacja w przeglądarce w izolacji od produkcji** (tabela niżej) |
| 4 | **ETAP 1b** — ścieżki ZAPISUJĄCE do Allegro | `app/api/cleanup/{remove,replace,backups}`, `patchOfferImages`, `removeOfferImages`, `replaceOfferImage`, `restoreOfferImages` | Dostają z UI gotową listę adresów; nie czytają werdyktów | **NIC — nietknięte.** Sprawdzone: `grep` po werdyktach nie znajduje ich w tych plikach; bramki z §11 CLAUDE.md (odczyt potwierdzający, `pending`, druga idempotentna próba) bez zmian | `npm run build` wypisuje wszystkie 5 tras `/api/cleanup/*` ✅ |

### 🔴 Znalezisko środowiskowe (2026-09-21) — CLAUDE.md jest w tym punkcie NIEAKTUALNY

CLAUDE.md twierdzi w dwóch miejscach, że „lokalny `.env.local` wskazuje na **produkcyjny
Redis**, więc `npm run dev` na tym komputerze pracuje na PRAWDZIWYCH kontach i ofertach".

**Na tym komputerze, na dzień 2026-09-21, jest odwrotnie.** Odczytane wprost z pliku:

| Zmienna | Stan |
|---|---|
| `UPSTASH_REDIS_REST_URL` | **PUSTE** |
| `UPSTASH_REDIS_REST_TOKEN` | **PUSTE** |
| `ALLEGRO_CLIENT_ID` | **PUSTE** |
| `ANTHROPIC_API_KEY` | **PUSTE** |
| `ALLEGRO_ENV` | `sandbox` |

Potwierdzone uruchomieniem `getConnectionStatus()` przez warstwę serwerową:
`{ env: "sandbox", connected: false, activeId: null, accounts: [] }`.

**Konsekwencje dla tego zadania:**
1. **Konta Allegro istnieją WYŁĄCZNIE w magazynie produkcyjnym.** Lokalnie nie da się odczytać
   ani ich listy, ani ID — nie ma czym się połączyć. Poświadczenia produkcyjne są w zmiennych
   środowiskowych Vercela i świadomie po nie nie sięgam.
2. Etap 2 (zbiór złoty) nie może pobrać zdjęć z konta. Ścieżką jest **eksport CSV z aplikacji**
   — `scripts/measure-vision-tokens.mjs --urls-file=` przyjmuje go od 2026-09-21 wprost,
   wyłuskując adresy z dowolnego miejsca w linii.
3. Rytuał izolacji (tymczasowy `.env.development.local` z pustym Upstash) okazał się
   zabezpieczeniem na wyrost — środowisko było już odcięte. Zostaje jako procedura, bo
   `.env.local` może zostać wypełniony w każdej chwili.

> ➡️ **Do poprawienia w CLAUDE.md.** Ostrzeżenie zostawiam nietknięte, bo myli się w stronę
> BEZPIECZNĄ (każe zakładać kontakt z produkcją, którego nie ma). Ale planowanie na jego
> podstawie prowadzi do wniosku, że lokalnie da się sięgnąć po realne oferty — a nie da się.
> Właściwe brzmienie: „sprawdź, czy `.env.local` ma wypełniony Upstash — bywa pusty".

### Etap 1b — jak to sprawdzono w przeglądarce

Dev server w pełnej izolacji: tymczasowy `.env.development.local` z **PUSTYM Upstash**,
sandbox, atrapa konta w `.data/` — zero kontaktu z produkcją. **Oba pliki tymczasowe usunięte
po testach.** Raport Z DANYMI obejrzany przez podstawienie odpowiedzi trasy (ta sama technika
co przy naprawie usuwania zdjęć, §11 CLAUDE.md) — pozwala zobaczyć wszystkie pięć stanów
naraz, bez konta i **bez ani jednego wywołania płatnego API**.

| Sprawdzenie | Wynik |
|---|---|
| 9 nowych kryteriów w panelu ustawień | ✅ wszystkie widoczne; słowo „telefonem" zniknęło z całej zakładki |
| Ciało żądania do `/api/cleanup/analyze` | ✅ nowe klucze kryteriów, `sensitivity`, `model` |
| Pieczątki kafli — 5 stanów | ✅ NARUSZENIE (czerwone) · ZGODNE (zielone) · NIEPEWNE (ostrzegawcze) · BEZ OCENY · BRAK ZDJĘCIA |
| Żetony kategorii na kaflu | ✅ „MINIATURKA: TŁO NIE JEST BIAŁE" + „MINIATURKA: NAPIS LUB GRAFIKA" |
| **Domyślne zaznaczenie do usunięcia** | ✅ **wyłącznie 2 naruszenia**; niepewne odznaczone, ale klikalne |
| **Checkbox przy zdjęciu bez oceny** | ✅ **zablokowany**, etykieta „brak oceny — sprawdź ręcznie" |
| Pewność na kaflu | ✅ `#1 · 96%` (model zwraca 0,96 — konwersja działa) |
| Podsumowanie — rozdzielone liczniki | ✅ „naruszenia w 1 ofercie (2 zdjęcia do usunięcia)", osobno „Niepewne … 1 zdjęcie. Nie są liczone jako naruszenia", osobno „Bez oceny: 2 zdjęcia" |
| Render 7 zakładek + konsola | ✅ bez błędów aplikacji |

> ⚠️ **Dwa błędy znalezione dopiero w przeglądarce i naprawione** — obu nie złapałby żaden test:
> 1. **Odmiana polska:** „naruszenia w 1 **oferta**" — `plOffers` daje mianownik, a po przyimku
>    „w" potrzeba miejscownika. Dodane lokalne `plOffersLoc`. Ta sama pułapka co w module
>    bloków (§12 CLAUDE.md).
> 2. **Nieaktualna treść:** opis sekcji nadal obiecywał wykrywanie „zdjęć zrobionych telefonem",
>    a ostrzeżenie zbiorcze mówiło o pieczątce „BŁĄD ANALIZY", której już nie ma. Oba teksty
>    przepisane — stara treść przestała być prawdziwa, więc musiała się zmienić razem z kodem.

### Etap 0 — co powstało i dlaczego tak

- **`lib/image-cost.ts`** — model kosztu liczony z RZECZYWISTYCH wymiarów.
  🔴 Poprawność nie opiera się na moim rozumieniu dokumentacji: **24 asercje odtwarzają
  opublikowaną przez Anthropic tabelę przykładów** (6 rozmiarów × 2 warstwy × tokeny i wymiary
  po przeskalowaniu). Dopóki te asercje przechodzą, liczymy tak samo jak Anthropic.
  > Odtworzenie reguły skalowania wymagało trzech podejść i warto to zapisać, żeby nikt tego
  > nie „uprościł": (1) samo maksymalizowanie skali daje poprawne TOKENY, ale wymiary
  > rozjeżdżają się o piksel; (2) Anthropic przycina wymiar **wiążący** do wielokrotności
  > 28 px, a drugi skaluje i obcina w dół — i wiążący bywa raz szerokością, raz wysokością,
  > więc kandydatów jest dwóch; (3) kandydatów trzeba liczyć w arytmetyce **całkowitej**,
  > bo `3840 * (2576/3840)` to w IEEE 754 `2575.9999999999995`, a po `floor` ginie cały kafelek.
- **`lib/image-dimensions.ts`** — wymiary z nagłówka pliku (JPEG/PNG/WebP/GIF), bez zależności
  i bez `node:*`. Pozwala oszacować koszt PRZED pobraniem pełnych zdjęć: wystarczy żądanie
  zakresowe na pierwsze 64 kB. `null` znaczy „nie wiem", nigdy „zero" — zerowe wymiary dałyby
  zerowy koszt, czyli szacunek obiecujący darmową analizę.
  > Najważniejszy test tego modułu: znaczniki **0xC4, 0xC8 i 0xCC** leżą w zakresie SOF
  > (0xC0–0xCF), ale ramkami obrazu nie są. Parser, który by ich nie pominął, odczytałby
  > wymiary z bajtów tablicy Huffmana i zwrócił liczby wyglądające sensownie — błąd nie
  > objawiłby się awarią, tylko zaniżonym rachunkiem.
- **`scripts/measure-vision-tokens.mjs`** — pomiar rozkładu wymiarów na koncie i przeliczenie
  go na koszt, **za 0 USD** (żadnego wywołania płatnego API; do Allegro wyłącznie odczyty).
  ⏳ **Jeszcze nieuruchomiony na realnym koncie** — czeka na wskazanie konta. Sprawdzony na
  publicznych obrazach.

---

## 5. Metryki `golden_set` — przed / po

> Wypełniana po każdym istotnym kroku (sekcja 7 zlecenia). Cele: `precision(INFOGRAPHIC) ≥ 0,95`,
> `recall(łączny) ≥ 0,90`, `UNCERTAIN ≤ 10 %`, **naruszenia utracone przez prefiltr ≈ 0**.

| Przebieg | Konfiguracja | precision INFOGRAPHIC | recall łączny | % UNCERTAIN | Utracone przez prefiltr | Koszt / 1000 |
|---|---|---|---|---|---|---|
| — | *(brak — zbiór złoty jeszcze nie istnieje)* | | | | | |

---

## 6. Źródła regulaminowe i techniczne (weryfikacja 2026-09-21)

| Co | Źródło | Ustalenie |
|---|---|---|
| Zasady zdjęć w ofercie | [Załącznik nr 2 do Regulaminu Allegro](https://allegro.pl/regulamin/zalacznik/2) | Zdjęcia muszą dotyczyć wyłącznie oferowanego towaru; dozwolony kontekst zastosowania i aranżacja; dozwolone certyfikaty, technologie, elementy graficzne (np. strzałki); **zabronione napisy** poza wyjątkami: logo marki/producenta, oznaczenia kolorów i wzorów, liczby i jednostki, oznaczenie użycia AI. ⚠️ Strona zwraca **403** dla klienta automatycznego — treść pozyskana z indeksu wyszukiwarki, **wymaga potwierdzenia przez człowieka** (P-1). |
| Miniaturka | [Allegro Pomoc — „Czym są miniaturki…"](https://help.allegro.com/sell/pl/a/czym-sa-miniaturki-i-jak-je-stosowac-zgodnie-z-naszymi-zasadami-D7aze0AkDh7) | „Pokazuj produkty tylko na białym tle (RGB 255.255.255)"; jasnoszare jednolite tło (HSV V ≥ 0,8) **tylko** w wybranych kategoriach (moda, biżuteria, bagaż, dzieci, Sport i turystyka); „nie dodawaj na niej żadnych dodatkowych informacji, tekstów czy piktogramów"; „Nie dodawaj żadnych ikon ani grafik (na przykład strzałek…)"; „Miniatury nie mogą mieć znaku wodnego"; „Zrezygnuj też z ramek i innych ozdobników". |
| Koszt tokenów wizyjnych | [Anthropic — Vision](https://platform.claude.com/docs/en/build-with-claude/vision) | `⌈w/28⌉ × ⌈h/28⌉` tokenów. Warstwa **wysokiej rozdzielczości** (Claude 4.7 i nowsze): dłuższy bok 2576 px, maks. **4784** tokeny. Warstwa **standardowa**: 1568 px, maks. **1568** tokenów. Obraz większy jest skalowany w dół. Maks. 100 zdjęć/żądanie dla modeli 200 k kontekstu, 600 dla pozostałych; > 20 zdjęć w żądaniu → ostrzejszy limit wymiarów (2000 px/bok). Formaty: JPEG, PNG, GIF, WebP. |
| Stawki modeli | j.w. + cennik Anthropic | Sonnet 5: **$2 / $10** za MTok. Haiku 4.5: **$1 / $5**. Sonnet 4.6: $3 / $15. Cache: zapis 1,25×, odczyt 0,1×. Batch API: **−50 %**. Minimalny prefiks do cache'owania: **512–4096 tokenów, zależnie od modelu**. |

> 🔴 **Do rozstrzygnięcia bezkosztowo:** czy `claude-sonnet-5` na pewno należy do warstwy
> wysokiej rozdzielczości, ustali **`POST /v1/messages/count_tokens`** z realnym zdjęciem —
> to wywołanie **nie zużywa tokenów i nie kosztuje nic**. Ten sam endpoint zmierzy dokładną
> długość promptu systemowego (dziś szacowaną na 2400 tokenów). Pierwszy krok pomiarowy planu.

---

## 7. Wynik powtórnego audytu

> Wypełniany po zakończeniu wszystkich zmian (sekcja 8 p. 4 zlecenia).

*(nie rozpoczęty)*

---

## 8. Czego świadomie nie zmieniam

> Wypełniana w trakcie implementacji (produkt pracy nr 6).

| Element | Dlaczego zostaje |
|---|---|
| `app/api/cleanup/{remove,replace,backups}` + `patchOfferImages`, `removeOfferImages`, `replaceOfferImage`, `restoreOfferImages` | Ścieżki **zapisujące** do Allegro, objęte naprawą z §11 CLAUDE.md (odczyt potwierdzający, status `pending`, druga idempotentna próba). Nie zależą od werdyktów — dostają z UI gotową listę adresów. Reguła R11: „nie ruszaj tego, co działa". |
| Podział „podmiana = per zdjęcie, usuwanie = checkboxy" | Ustalony z użytkownikiem, CLAUDE.md §5: „nie zmieniaj bez pytania". |
| `uploadImageByToken` → `api.allegro.pl/sale/images` (nie domena uploadu) | Znane, udokumentowane, poza zakresem tego zadania. |
