# PODSUMOWANIE SESJI — 16–17.09.2026

Dokument przekazania dla NOWEJ sesji (po `/clear`). Zawiera to, czego **nie ma**
w `CLAUDE.md` ani w `ANALIZA-DUPLIKATY.md`: przebieg prac, odkrycia, pułapki
i — najważniejsze — **co jest udowodnione, a co tylko napisane**.

> 📎 Dokumenty, które ładują się automatycznie i **nie są tu powielane**:
> `CLAUDE.md` (sekcje 13 i 14 opisują efekt tej sesji), `ANALIZA-DUPLIKATY.md`
> (pełny raport audytu — 17 znalezisk, mapa przepływu, tabela wpływu zmian),
> `docs/dedup/{CONTEXT,DECISIONS,PROGRESS}.md`, `docs/blocks/*`.

---

## 1. TL;DR

Trzy zadania, **wszystkie na produkcji**, 14 commitów, 29 plików,
+5146 / −477 linii. Drzewo czyste, git zrównany z produkcją.

| # | Zadanie | Commit z kodem | Wdrożenie |
|---|---|---|---|
| 1 | **Pełny audyt techniczny i naprawa „Duplikatów ofert"** | `37a6f0c` | `dpl_95oMVpSZUbhm7bzzV6oGPXvcYv7M` (16.09) |
| 2 | **Dane handlowe w raporcie duplikatów** (sprzedane / wizyty / obserwujący) | `183a5f8` | `dpl_wqbrGDVQdSRkGbv44s173WYZ9J44` (16.09) |
| 3 | **Wycofanie bloku sprząta też GALERIĘ oferty** | `5caa474` | `dpl_BQmwq2RXSpCW2zkPLkvubuYvUzo9` (17.09) |

Każde wdrożenie potwierdzone **logami builda z chmury** (`✓ Compiled successfully`,
trasy w wypisie `Route (app)`, `Build Completed`, `Deployment completed`) oraz
`vercel inspect` na aliasie produkcyjnym. `GET /` → 307, `GET /login` → 200.

**Testy: 487** (było 433). Podział: 137 opisów + 186 dedupu + 131 bloków
+ **24 ścieżki zamykania (NOWE)** + **9 sprzątania galerii (NOWE)**.

---

## 2. Zadanie 1 — audyt „Duplikatów ofert"

### Zlecenie
> „System raportuje zamknięcie ofert, które w rzeczywistości pozostają aktywne."
> Wymóg nadrzędny: status „zamknięta" wolno zapisać **wyłącznie** po ponownym
> odczytaniu stanu oferty z API. Drugi wymóg: **fałszywie dodatnie wykrycie
> duplikatu jest groźniejsze niż fałszywie ujemne.**

Metodyka narzucona przez użytkownika: faza analizy → test odtwarzający błąd →
poprawka przyczyny (nie objawu) → **powtórny audyt całości od zera, aż do
przebiegu bez znalezisk**.

### 🔴 Przyczyna źródłowa — była we WSPÓŁDZIELONYM silniku, nie w dedupie

To jest najważniejsze ustalenie całej sesji. Naprawa z 02.09 (`verifyEnded`)
łatała objaw w jednym miejscu. Prawdziwa przyczyna siedziała w `lib/allegro.ts`
i dotyczyła **także zakładki „Wyłączanie ofert"**.

Udowodnione na atrapie API — dosłowny wynik sprzed naprawy:

```
changeOffersPublication(konto, [2 oferty], "END")
→ {"ok":true,"requested":2,"success":0,"failed":0,"errors":[]}
→ a obie oferty pozostały ACTIVE
```

Dwa piętra:

1. **`runOfferCommand` czytał `/tasks` TYLKO gdy `failed > 0`.** Allegro oddaje
   wynik per oferta dopiero w `GET /sale/…-commands/{id}/tasks`. Informacja
   „ta konkretna oferta została zakończona" **nie istniała nigdzie w aplikacji** —
   był wyłącznie licznik zbiorczy. Wszystko dalej było wnioskowaniem z sumy.
2. **`waitForCommand` ufał samemu `completedAt`.** Odpowiedź ze znacznikiem
   zakończenia, ale bez rozpisanych zadań, kończyła oczekiwanie z
   `success=0, failed=0, done=true` → gałąź `pending` się nie wykonywała →
   cała paczka znikała z rozliczenia → `summarizeOutcome` liczył
   `ok = failed===0 && pending===0` = **`true`**.

**Drugi dowód z atrapy:** oferta **już zakończona** szła przez pełną ścieżkę
i wychodziła jako „Zakończono 1" z wysłanym PUT-em — mimo że przebieg jej nie tknął.

### 🔴 Drugie znalezisko krytyczne — fałszywie dodatnie

Warianty tego samego produktu o **wspólnym EAN-ie** wychodziły jako **czysty
DUPLIKAT**. Zmierzone na uruchomionym module przy progu 0,90:

| Para tytułów | Podobieństwo | Werdykt PRZED |
|---|---|---|
| OPI …BIG APPLE **RED** / **PINK** 15 ml | **0,9310** | `DUPLIKAT` |
| Lancôme …**50 ml** / **100 ml** | **0,9726** | `DUPLIKAT` |
| Maybelline …odcień **132** / **148** | **0,9655** | `DUPLIKAT` |

Mechanizm: `titleSimilarity` bierze `Math.max` z dwóch miar (**może wynik tylko
PODNIEŚĆ**), a Levenshtein na sklejonych, posortowanych tokenach jest **zależny
od długości tytułu** — ta sama jednosłowna różnica daje 0,60 przy 4 tokenach
i 0,83 przy 13. Tytuły Allegro mają 75 znaków, więc różnica wariantu w nich ginie.

### Co powstało

- **`lib/publication-outcome.ts`** — NOWY czysty moduł (bez sieci, bez AI,
  dopisany do `tests/tsconfig.json`): odczyt statusu polecenia i zadań,
  **jawny model 8 stanów**, tablica decyzyjna „zadanie Allegro × odczyt
  kontrolny → jeden stan".
- **Model 8 stanów** zamiast „ok / pending / skipped / error / dry-run":
  `DETECTED`, `SKIPPED_UNCERTAIN`, `SKIPPED_BLOCKED`, `CLOSE_REQUESTED`,
  **`CLOSE_CONFIRMED`**, `CLOSE_FAILED`, `VERIFICATION_PENDING`, **`INCONSISTENT`**.
  `CLOSE_CONFIRMED` jest **jedynym**, który wolno pokazać jako zamknięcie.
- **`POST /api/dedup/verify`** — ponowne sprawdzenie stanu, **wyłącznie odczyt**.
- **`findVariantDifferences`** — token obecny w jednym tytule i nieobecny
  w drugim, wyglądający na znacznik wariantu → cała grupa do `DO_WERYFIKACJI`,
  **niezależnie od podobieństwa**.
- **`scripts/dedup-audit-recheck.mjs`** — skrypt korekty danych historycznych.
  🔴 **NIEURUCHOMIONY.** Domyślnie podgląd; zapis dopiero z `--apply`.

### Powtórny audyt — 4 przebiegi

Wymagany przez zlecenie. Znalazł **8 regresji wprowadzonych przeze mnie**:

| Przebieg | Znaleziska |
|---|---|
| 1 | brak licznika `pending` w „Wyłączaniu ofert" · próg udziału zapalał się przy KAŻDYM normalnym przebiegu · klient rozstrzygał dry-run po własnym parametrze zamiast po odpowiedzi serwera |
| 2 | szerokości kolumn XLSX rozjechane po dołożeniu kolumny · nieaktualne podsumowanie po ponownym sprawdzeniu · wyjątek polecenia wywracał cały raport · brak budżetu czasu na weryfikację |
| 3 | dziennik zapisywał `decision: "END"` dla ofert **zablokowanych przed wysłaniem czegokolwiek** |
| 4 | **bez znalezisk** ✅ |

---

## 3. Zadanie 2 — dane handlowe w raporcie duplikatów

### Zlecenie
> „Ta sekcja ze sprzedażą nie jest zaimplementowana… żeby każdy mógł wiedzieć,
> żeby usuwać jako duplikat ofertę, która jest czystym duplikatem, a nie
> rozkręconą ofertę, która ma dużo sprzedaży."

### 🔴 Rozstrzygnięte otwarte pytanie ❓ 4 z `docs/dedup/CONTEXT.md` 2.2

**`GET /sale/product-offers/{id}` NIE ZWRACA danych handlowych.** Oddaje
`stock.available`, `publication.status` i `external.id`, ale **nie** `stock.sold`,
**nie** `stats.*` i **nie** `publication.startedAt`.

Dowód ze zrzutu z realnego konta: „stan: 71" i „sygn.: 1005974" miały wartości,
a „sprzedaż 30 dni" i „od" pokazywały „—". Kod czytał te pola defensywnie,
więc nic się nie psuło — **kolumny były puste od pierwszego dnia istnienia zakładki**.

### Naprawa
`fetchOfferCommerceStats` (nowy eksport w `lib/allegro.ts`) dociąga je z **listy
ofert** `GET /sale/offers?offer.id=…`, paczkami po 50. `fetchDedupOffers` scala
je z ofertą — uzupełnia **wyłącznie brakujące pola**, więc gdyby Allegro kiedyś
zaczęło je zwracać bezpośrednio, nie nadpisujemy.

⚠️ Krok jest **best-effort** — nieudane pobranie daje `statsWarning` i toast,
a raport powstaje normalnie. 🔴 To ostrzeżenie jest konieczne: puste „—" przy
sprzedaży wygląda identycznie jak „ta oferta nic nie sprzedała", a to **odwrotna
informacja** niż „nie wiem, ile sprzedała".

### UI
Forma skopiowana z panelu Allegro, na wyraźne życzenie użytkownika:

```
wizyty: 44 234   sprzedane: 259   obserwujący: 67   [NAJWIĘCEJ SPRZEDANYCH W GRUPIE]
27.70 PLN   stan: 71   od: 14.03.2025   sygn.: 1005974
```

Pieczątka „najwięcej sprzedanych w grupie" to **informacja, nie rekomendacja** —
D-7 (brak automatycznego keepera) i D-12 (nic nie zaznaczone z góry) zostają
w mocy. Pokazuje się **tylko gdy WSZYSTKIE oferty w grupie mają tę daną**:
„najwięcej" z niepełnych danych wskazałoby złą ofertę.

### ⚠️ OTWARTE — do sprawdzenia przez użytkownika
Etykieta „sprzedane" jest taka jak w Allegro, ale dokumentacja („Jak zarządzać
ofertami") opisuje `stock.sold` jako sprzedaż z **ostatnich 30 dni**. Nie
zgadywałem, które źródło ma rację — zastrzeżenie siedzi w podpowiedzi pod
kursorem. **Użytkownik ma porównać raz jedną ofertę z panelem Allegro.**
Jeśli liczby się zgadzają → to sprzedaż całkowita → poprawić opis
w `CLAUDE.md` i `docs/dedup/CONTEXT.md`.

---

## 4. Zadanie 3 — galeria przy wycofywaniu bloku

### Zlecenie
> „Wycofuję zmianę graficzną, a ona zostaje w galerii na Allegro."

### 🔴 Przyczyna — i NIE jest nią błąd w module bloków

Galeria (`images`) i opis (`description.sections[].url`) to **dwa niezależne pola**
oferty. `grep` po całym module bloków **nie znajduje ani jednego zapisu do
`images`** — `applyBlockToOffer` i `removeBlockFromOffer` wysyłają wyłącznie
`{ description }`.

Wniosek: zdjęcie bloku, które znalazło się w galerii, **nie trafiło tam przez
ten moduł** — ale też nic go stamtąd nie zdejmowało.

### Naprawa
Checkbox w dialogu wycofywania (**domyślnie włączony**) + `removeBlockImageFromGallery`
w `lib/content-blocks-apply.ts`, korzystająca z istniejących `getOfferImages`
i `removeOfferImages` (czyli z bramką „odczyt potwierdzający po PATCH-u" z sekcji 11).

Bramki — **każda ma test**:

| Sytuacja | Zachowanie |
|---|---|
| Zdjęcie bloku w galerii | usuwane, potwierdzone odczytem |
| Zdjęcie **podobne** (`eko-karton-2.jpg`) | **nietknięte** — tylko dokładne dopasowanie po `canonicalImageUrl` |
| Zdjęcie bloku na **pozycji 1** | pomijane — miniatury nie ruszamy automatycznie |
| **Jedyne** zdjęcie oferty | pomijane — Allegro nie przyjmie oferty bez zdjęć |
| Adres z `?v=2#a` | rozpoznany (kanonizacja) |
| Wycofanie z opisu **niepotwierdzone** | galerii nie ruszamy w ogóle |

🔴 **Kolejność jest wiążąca: NAJPIERW opis, POTEM galeria.** Gdyby opis się nie
zmienił, a zdjęcie zniknęło, oferta zostałaby z sekcją wskazującą na nieistniejący
plik — w stanie **gorszym** niż przed operacją. I odwrotnie: nieudane sprzątnięcie
galerii **nigdy** nie przerywa wycofania z opisu.

### ⚠️ Pierwsze uruchomienie jest testem diagnostycznym
Wiersz „galeria" w raporcie rozstrzygnie to, czego nie dało się ustalić z kodu:
- **„Z galerii ubyłoby 1 zdjęcie"** → kartonik siedzi w `images` pod adresem bloku;
- **„Zdjęcia bloku nie było w galerii"** → trafiło tam pod **innym adresem**;
  trzeba raz zdjąć ręcznie w zakładce 04, kolejne bloki będą już sprzątane.

---

## 5. 🔴 NOWA INFRASTRUKTURA TESTOWA — przeczytaj, zanim cokolwiek zmienisz

To najtrwalszy efekt tej sesji. **Przed nią ścieżki ZAPISUJĄCE nie dały się
przetestować w ogóle** — `apiBase` był zaszyty na stałe w `getAllegroConfig`,
więc jedynym sposobem sprawdzenia, czy raport mówi prawdę, był przebieg na żywym
koncie. **To ta luka pozwoliła fałszywemu sukcesowi dojechać na produkcję.**

### Cztery elementy

| Plik | Rola |
|---|---|
| `ALLEGRO_API_BASE_OVERRIDE` (w `lib/allegro.ts`) | podmiana adresu API — **TYLKO sandbox, TYLKO adres lokalny**. Produkcja nie wchodzi w tę gałąź, więc nie ma jak zostać przekierowana |
| `tests/helpers/allegro-mock.js` | atrapa API Allegro. **Trzyma prawdziwy stan oferty** (status publikacji, galeria, opis) — każdy test porównuje RAPORT z RZECZYWISTOŚCIĄ |
| `tests/helpers/server-env.js` | uruchamianie warstwy serwerowej w izolacji: puste Upstash, katalog tymczasowy, sandbox, alias `@/…` przez patch `Module._resolveFilename` |
| `tests/tsconfig.server.json` | osobna kompilacja warstwy serwerowej do `tests/out-server/` (w `.gitignore`) |

### Co atrapa odwzorowuje — i dlaczego to ważne

- **Polecenie publikacji jest ASYNCHRONICZNE**, tak jak w Allegro. Oferta zmienia
  `publication.status` dopiero gdy scenariusz na to pozwoli → da się odtworzyć
  „2xx, a oferta nadal aktywna".
- **Pełna oferta CELOWO nie zwraca `stock.sold`, `stats` ani `publication.startedAt`.**
  Gdyby atrapa je podawała, test dociągania statystyk przechodziłby z fałszywych
  powodów.
- **Galeria i opis to osobne pola**, obsługiwane przez `PATCH /sale/product-offers/{id}`.
- Sterowanie scenariuszem: `command.omitTaskCount`, `command.putStatus`,
  `command.tasksUnavailable`, `rateLimitFirstN`, `serverErrorFirstN`,
  `listUnavailable`, a per oferta `taskStatus`, `applyEnd`, `httpStatus`.

### Uruchomienie

```bash
npx tsc -p tests/tsconfig.server.json && node tests/dedup-end.test.js
```

```bash
npx tsc -p tests/tsconfig.server.json && node tests/blocks-gallery.test.js
```

🔴 **Uruchamiaj po KAŻDEJ zmianie** w `lib/allegro.ts` (silnik poleceń),
`lib/dedup-apply.ts`, `lib/publication-outcome.ts` lub `lib/content-blocks-apply.ts`.

⚠️ `tests/tsconfig.server.json` ma **jawną listę `files:`** — nowy moduł serwerowy
trzeba tam dopisać, a jego eksport dołożyć do `loadServerModules` w `server-env.js`.

---

## 6. Co jest UDOWODNIONE, a co tylko napisane

🔴 **Najważniejsza tabela w tym dokumencie.** Cała ta sesja jest sprawdzona
**przeciwko ATRAPIE**, nie przeciwko Allegro.

| Rzecz | Dowód |
|---|---|
| Fałszywy sukces w silniku poleceń | ✅ **odtworzony na atrapie** (`ok:true, success:0` przy ofertach ACTIVE) |
| Oferta już zakończona meldowana jako „Zakończono 1" | ✅ **odtworzone na atrapie** |
| Model 8 stanów, bramki, `/api/dedup/verify` | ✅ 24 testy przeciwko atrapie |
| Warianty o wspólnym EAN-ie (0,9310 / 0,9726 / 0,9655) | ✅ **zmierzone na uruchomionym module**, potem 17 testów |
| Pełna oferta nie zwraca danych handlowych | ✅ **zrzut z realnego konta** + test na atrapie |
| Sprzątanie galerii | ✅ 9 testów przeciwko atrapie |
| UI: 8 stanów, pieczątki, dane handlowe, checkbox galerii | ✅ sprawdzone w przeglądarce w izolacji |
| **Czy zamykanie ofert FAKTYCZNIE działa na Allegro** | ❌ **NIE SPRAWDZONE** — pierwszy realny przebieg jest testem |
| **Czy zdjęcie bloku faktycznie znika z galerii** | ❌ **NIE SPRAWDZONE** |
| **Czy `stock.sold` to 30 dni czy całość** | ❌ **NIE ROZSTRZYGNIĘTE** |
| Statusy zadań poleceń ILOŚCIOWYCH (HARD_END) | ❌ nie potwierdzone w dokumentacji; `normalizeTaskStatus` myli się w stronę bezpieczną |

---

## 7. Pułapki odkryte W TEJ SESJI (nie powtarzaj)

1. 🔴 **Stub `fetch` w przeglądarce kładzie całą aplikację**, jeśli robi
   `JSON.parse(init.body)` na ciele, którego nie zna — Next.js używa `fetch`
   do RSC/HMR z ciałem nie-JSON, a rzucony wyjątek wewnątrz `fetch` wywraca
   stronę. **Zawsze**: przepuszczaj obce adresy natychmiast (`if (!url.includes('/api/moja-trasa')) return real(...)`)
   i owijaj parsowanie w `try/catch`.
2. 🔴 **Konsola przeglądarki buforuje błędy między nawigacjami.** Po naprawie
   sprawdzaj na **świeżej karcie** (`tabs_create` + `navigate`), inaczej zobaczysz
   stare błędy i uznasz, że nic nie naprawiłeś.
3. ⚠️ **Mapa pieczątek bez fallbacku = biała strona.** `STATUS_BADGE[item.status]`
   przy statusie spoza mapy dawał `Cannot read properties of undefined (reading 'variant')`
   i wywracał **cały panel**. Naprawione, ale to wzorzec do sprawdzenia w innych
   miejscach: `RESULT_BADGE`, `STATE_VIEW`, `statusBadge`.
4. ⚠️ **Heredoc w Bashu wywala się na polskich cudzysłowach i apostrofach.**
   Potwierdzenie starej notatki z `CLAUDE.md` sekcja 10. Duże pliki pisz
   narzędziem `Write`; skrypty `python` też zapisuj przez `Write`, a potem
   uruchamiaj — nie przez heredoc.
5. ⚠️ **Polski cudzysłów zamykający `"` w stringu TS to błąd składni.**
   `"…zakładce „Analiza zaśmieconych ofert"."` — używaj `”` (U+201D).
6. ⚠️ **Nie ufaj własnym asercjom testowym bez sprawdzenia „przed".** Jeden test
   wariantów oblał, bo para i tak była poniżej progu podobieństwa — założenie było
   złe, nie kod. Zmierz, zanim napiszesz oczekiwanie.
7. ⚠️ `vercel` CLI **jest** zainstalowany (54.14.0), mimo że hook startowy sesji
   twierdzi inaczej.

---

## 8. Co dalej — stan otwartych rzeczy

### 🔴 Wymaga użytkownika (realne konto, nie da się zrobić z kodu)

1. **Pierwsze realne wygaszenie duplikatów.** Patrz na pieczątkę **ROZBIEŻNOŚĆ** —
   jeśli się pojawi, to jest właśnie zgłoszony objaw, a w
   `vercel logs … --json` będzie `[dedup] ROZBIEŻNOŚĆ dla oferty …`.
   Brak takich pieczątek = zamykanie działa.
2. **Pierwsze realne wycofanie bloku z opcją galerii.** Zacznij od
   „Sprawdź wycofanie bez zapisywania" i przeczytaj wiersz `galeria`.
3. **Porównać „sprzedane" z panelem Allegro** (sekcja 3 wyżej).
4. **Pierwsze realne usunięcie zdjęć** (naprawa z 14.09 — nadal niesprawdzona).
5. **Pierwszy zapis opisu** — oferta `1818481194` (blokowana przez fałszywy alarm „kremowy").
6. **Pierwsze realne kopiowanie ofert** (wersja z 27.08 — utworzenie oferty nietestowane).

### 🟠 Gotowe, czeka na decyzję

- **`scripts/dedup-audit-recheck.mjs`** — koryguje dziennik audytu: sprawdza
  w Allegro, które z wpisów „zakończono" dotyczą ofert do dziś wystawionych.
  **NIEURUCHOMIONY.** Najpierw podgląd:
  ```bash
  node scripts/dedup-audit-recheck.mjs --account=<ID_KONTA>
  ```

### 🟡 Świadomie NIE zrobione (z uzasadnieniem w `ANALIZA-DUPLIKATY.md` sekcja 7)

- **Odczyt kontrolny w zakładce „Wyłączanie ofert"** — dopuszcza 2000 ofert
  na żądanie, weryfikacja każdej nie zmieściłaby się w `maxDuration`. Dostała
  uczciwe liczniki (`ok` wymaga kompletu potwierdzeń, `pending` osobno), ale nie
  pełną weryfikację.
- **`titleSimilarity` nadal bierze `Math.max`** — decyzja użytkownika; zmiana
  miary przesunęłaby do weryfikacji także realne duplikaty.
- **Próg 0,90 nieskalibrowany** — wymaga realnych nazw (Faza 6 w `docs/dedup/PROGRESS.md`).
- **`hardEndOffers` / `restoreOfferQuantities` bez odczytu kontrolnego.**
- **3 nieużywane importy w `offer-disable.tsx`** — starsze niż ta sesja
  (potwierdzone `git stash`).
- **7 punktów audytu z 12.08** — najcięższe: brak ograniczenia prób logowania,
  ciasteczko = SHA-256(hasło) bez soli.

---

## 9. Mapa zmienionych plików

### Nowe

| Plik | Rola |
|---|---|
| `lib/publication-outcome.ts` | **czysty** moduł: model 8 stanów + odczyt wyniku polecenia + klasyfikacja |
| `app/api/dedup/verify/route.ts` | ponowne sprawdzenie stanu — **wyłącznie odczyt**, bez `dryRun` |
| `scripts/dedup-audit-recheck.mjs` | korekta danych historycznych (**nieuruchomiony**) |
| `tests/helpers/allegro-mock.js` | atrapa API Allegro |
| `tests/helpers/server-env.js` | uruchamianie warstwy serwerowej w izolacji |
| `tests/tsconfig.server.json` | kompilacja warstwy serwerowej |
| `tests/dedup-end.test.js` | 24 scenariusze ścieżki zamykania |
| `tests/blocks-gallery.test.js` | 9 scenariuszy sprzątania galerii |
| `ANALIZA-DUPLIKATY.md` | pełny raport audytu |

### Zmienione — istotne

| Plik | Co |
|---|---|
| `lib/allegro.ts` | `runOfferCommand` czyta zadania per oferta · `waitForCommand` wymaga rozpisanych zadań · `fetchCommandTasks` zamiast `fetchCommandTaskErrors` · `summarizeOutcome` z `pending` · **nowe eksporty**: `changeOffersPublicationDetailed`, `fetchOfferCommerceStats` · 429 z backoffem, 5xx tylko dla GET · `ALLEGRO_API_BASE_OVERRIDE` |
| `lib/dedup-apply.ts` | przepisany: 8 stanów, `reviewOffer` z bramkami, `verifyDuplicateOffers`, budżet czasu, `auditDecision` |
| `lib/dedup-detect.ts` | `findVariantDifferences` + `variantMismatch` / `ambiguousEan` w grupie |
| `lib/dedup-fetch.ts` | dociąganie danych handlowych, `cache: "no-store"`, wielowartościowy parametr GTIN |
| `lib/content-blocks-apply.ts` | `removeBlockImageFromGallery` + wpięcie w ścieżkę wycofywania |
| `components/offer-duplicates.tsx` | 8 stanów w raporcie, „Sprawdź stan ponownie", dane handlowe, próg udziału |
| `components/offer-blocks.tsx` | checkbox galerii, wiersz „galeria" w raporcie, fallback `STATUS_BADGE` |
| `components/offer-disable.tsx` | pieczątka „Bez potwierdzenia" (skutek zmiany w silniku) |
| `types/index.ts` | `OfferCloseState`, `BlockGalleryOutcome`, `VariantDifference`, `pending` w `PublicationResult` |

---

## 10. Komendy

```bash
npx tsc --noEmit && npx next lint
```

```bash
npx tsc -p tests/tsconfig.json && node tests/description-logic.test.js && node tests/dedup-logic.test.js && node tests/content-blocks.test.js
```

```bash
npx tsc -p tests/tsconfig.server.json && node tests/dedup-end.test.js && node tests/blocks-gallery.test.js
```

🔴 **`npm run build` DOPIERO po zatrzymaniu dev servera** — inaczej `.next`
się rozjeżdża i strona zwraca mylące błędy.

Podgląd UI w izolacji (przepis w `CLAUDE.md`, „Weryfikacja i pułapki środowiska"):
`.env.development.local` z **pustym Upstash** + atrapa konta w `.data/` →
**oba pliki USUŃ po testach**.
