# AUDYT — Ofertator Primavera

Zlecenie: audyt, naprawa błędów, optymalizacja kosztów API Anthropic. Praca etapami,
z zatrzymaniem po każdym etapie. Ten plik: **Etap 0 — stan wyjściowy** (2026-09-30).

> ⚠️ **Rozjazd zlecenia z aplikacją.** Szablon zlecenia opisuje narzędzie do wyceny
> wywozu odpadów (ceny, VAT, rabaty, m³, piętro, demontaż, zdjęcia „odpadów”).
> Ofertator Primavera **nie wycenia niczego** — zarządza ofertami Allegro sklepu
> perfumeryjnego. „Analiza **zaśmieconych** ofert” to ocena, czy ZDJĘCIE PRODUKTU
> łamie zasady galerii Allegro (infografika, znak wodny, logo sklepu, kolaż…).
> W kodzie nie ma cennika, VAT, rabatów ani jednostek. Punkty zlecenia, które zakładają
> wycenę (Etap 1 „obliczenia cen”, Etap 2b p. 8 i 9), przekładam na ten projekt
> w sekcji „Jak zlecenie mapuje się na projekt” na końcu.

---

## 1. Architektura

**Stack:** Next.js 14.2.23 (App Router) · React 18.3 · TypeScript 5.7 · Tailwind 3.4 +
shadcn/ui (Radix) · `@upstash/redis` (magazyn na produkcji) albo pliki `.data/*.json`
(lokalnie) · `xlsx` (SheetJS). Anthropic i Allegro wołane zwykłym `fetch` — **bez SDK**.
Hosting: Vercel (wdrożenia z katalogu przez Vercel CLI, brak remote gita).

**Katalogi:**

| Katalog | Zawartość |
|---|---|
| `app/` | strona główna (7 zakładek) + `/login`; `app/api/**` — 38 tras (Allegro, cleanup, descriptions, dedup, blocks, optimize, models, settings, login) |
| `components/` | jedna duża kontrolka na zakładkę (`title-optimizer`, `offer-copy`, `offer-disable`, `offer-cleanup`, `offer-description-edit`, `offer-duplicates`, `offer-blocks`) + `ui/*` |
| `lib/` | logika serwerowa (Allegro, Anthropic, magazyn) i czysta logika (parsery, ruleset, dedup, bloki, koszt zdjęć) |
| `config/models.ts` | trzy białe listy modeli: tytuły, vision, opisy |
| `tests/` | 8 plików testów w czystym Node (bez frameworka) + atrapa API Allegro |
| `scripts/` | `measure-vision-tokens.mjs` (pomiar, 0 USD), `dedup-audit-recheck.mjs` |
| `middleware.ts` | bramka hasła `APP_PASSWORD` przed każdą trasą |

**Przepływ danych (ogólny):** ID ofert (pole / plik / „Wybierz z listy”) → komponent
zakładki pętli po paczkach → trasa `app/api/*` (walidacja, `dryRun !== false`, pułapy,
budżet czasu) → `lib/allegro.ts` (token konta z magazynu, `GET/PATCH /sale/product-offers`)
i ewentualnie Anthropic → raport per oferta → eksport CSV/XLSX. Nic nie jest „gotową
ofertą” w sensie dokumentu — wynikiem jest zmiana oferty w Allegro albo raport.

---

## 2. Wszystkie wywołania API Anthropic

Klucz: `resolveApiKey()` (`lib/anthropic.ts:43`) — najpierw zapisany w Ustawieniach
(magazyn), potem `ANTHROPIC_API_KEY`. Wszystkie wywołania wyłącznie po stronie serwera.

### 2.1 Analiza zdjęć (vision) — najdroższa ścieżka

| Pole | Wartość |
|---|---|
| Kod | `lib/image-analysis.ts` → `analyzeOfferImages` → `classifyBatch` → `callModel` (`:340`) |
| Trasa / UI | `POST /api/cleanup/analyze` ← `components/offer-cleanup.tsx:523` |
| Model | z UI, biała lista `VISION_MODELS`; domyślny **`claude-sonnet-5`**; też Haiku 4.5, Sonnet 4.6, Sonnet 4.5. Model spoza listy → **po cichu** domyślny |
| `max_tokens` | `250 × liczba wiadomości + 250` → **500** przy 1. próbie, **1000** przy ponowieniu kontraktu |
| `temperature` | nie ustawiane |
| `thinking` | **nie ustawiane** — na Sonnet 5 pominięcie = **adaptive thinking WŁĄCZONY** (patrz 2.6) |
| `stream` | nie |
| System prompt | `buildSystemPrompt()` — stały, **4082 znaki**, z `cache_control: ephemeral` |
| Wiadomość | 1 obraz przez **URL** (`allegroimg.com`, Anthropic pobiera oryginał) + instrukcja ~220 znaków (pozycja zdjęcia). Przy ponowieniu: dochodzi odpowiedź modelu + korekta |
| Częstotliwość | **1 wywołanie na ZDJĘCIE** (`IMAGES_PER_CALL = 1`); do 4 równolegle w obrębie oferty; klient wysyła po **1 ofercie** na żądanie, sekwencyjnie. +1 płatne przy odpowiedzi niezgodnej z kontraktem (`CONTRACT_ATTEMPTS = 2`). Do 3 ponowień przy 429/5xx/błędzie sieci |
| Cache wyników | SHA-256 z (wersja rulesetu, URL, model, pozycja) w jednym kluczu magazynu, limit 5000 wpisów; trafienie = 0 USD |
| Bramka kosztu | dialog powyżej 5 ofert; szacunek `ofert × 6 × costPer1k / 1000` |
| Telemetria | jedna linia `[image-analysis] zużycie tokenów` na ofertę (suma `usage`), tylko log |

### 2.2 Optymalizacja tytułów

| Pole | Wartość |
|---|---|
| Kod | `lib/anthropic.ts` → `optimizeTitle` (`:65`) |
| Trasa / UI | `POST /api/optimize` ← `components/title-optimizer.tsx:141` |
| Model | `STATIC_MODELS` + modele z `GET /v1/models`; domyślny **`claude-sonnet-4-6`**; lista zawiera też Opus 4.8, Haiku 4.5, Fable 5 |
| `max_tokens` | 256 |
| `temperature` | **0.4** (patrz 2.6) |
| `thinking` / `stream` | nie / nie |
| System prompt | `DEFAULT_SYSTEM_PROMPT` (`lib/prompt.ts`, ~3100 znaków) albo edytowany w UI (limit 12 000) — **bez `cache_control`** |
| Wiadomość | stary tytuł + jedno zdanie instrukcji |
| Częstotliwość | **1 wywołanie na tytuł**, współbieżność 3 w przeglądarce; serwer ponawia 5xx/sieć do 3×, klient ponawia 429 do 6× |

### 2.3 Edycja opisów — tryb AI

| Pole | Wartość |
|---|---|
| Kod | `lib/description-ai.ts` → `editDescriptionWithAi` (`:207`) |
| Trasa / UI | `POST /api/descriptions/preview` (`mode: "ai"`) ← `components/offer-description-edit.tsx:551` |
| Model | `DESCRIPTION_MODELS`, domyślny **Haiku 4.5**; też **Sonnet 5**, **Opus 4.8** |
| `max_tokens` | 8192 |
| `temperature` | **0.2** (patrz 2.6) |
| `thinking` / `stream` | nie ustawiane / nie |
| System prompt | reguły HTML + ochrona wariantów + **lista fraz chronionych tej oferty** (zmienna per oferta → nie da się cache'ować) |
| Wiadomość | nazwa oferty + polecenie użytkownika + WSZYSTKIE elementy TEXT opisu (JSON) |
| Częstotliwość | **1 wywołanie na ofertę**, tylko przy podglądzie (zapis nie woła modelu); klient po 1 ofercie, sekwencyjnie; dialog kosztu przed startem |

### 2.4 Lista modeli (0 tokenów)

`lib/anthropic.ts` → `listModels` (`GET /v1/models?limit=100`) — przy każdym otwarciu
aplikacji (`components/settings-provider.tsx:64`, `/api/models`) oraz w walidacji modelu
tytułu (cache w pamięci 10 min). Nie zużywa tokenów.

### 2.5 Poza aplikacją

`scripts/measure-vision-tokens.mjs` → `POST /v1/messages/count_tokens` (0 USD, ręcznie,
opcja `--count-tokens`). Nieuruchomiony.

### 2.6 🔴 Rozbieżności z aktualnym API (z dokumentacji Anthropic, NIE z realnego wywołania)

Wstępne ustalenia do potwierdzenia w Etapie 1:

1. **`temperature` na modelach, które go nie przyjmują.** Na Sonnet 5, Opus 4.8 i Fable 5
   niedomyślne `temperature` zwraca **HTTP 400**. Dotyczy:
   - tytułów (`0.4`) przy wyborze **Opus 4.8** albo **Fable 5** z listy,
   - opisów AI (`0.2`) przy wyborze **Sonnet 5** albo **Opus 4.8** — czyli dwóch z trzech
     modeli na liście. Działa tylko domyślny Haiku 4.5.
2. **Analiza zdjęć na Sonnet 5 działa z adaptive thinking** (pominięte `thinking` =
   włączone). Tokeny myślenia są płatne stawką wyjściową i liczą się do `max_tokens = 500`
   → ryzyko obcięcia (`stop_reason: max_tokens` → `ANALYSIS_FAILED`) i ukrytego kosztu.
3. **Prompt caching nie trafi na Haiku 4.5.** Minimalny prefiks: Haiku 4.5 — 4096 tokenów,
   Sonnet 5 / 4.6 / 4.5 — 1024. Prompt vision (4082 znaki ≈ 1,3–1,9 tys. tokenów, zależnie
   od tokenizera) cache'uje się na Sonnetach, na Haiku **nigdy** — po cichu.
4. **Tytuły bez prompt cachingu.** Prompt ~3100 znaków (~1000 tokenów) leci w całości
   przy każdym tytule. Na granicy progu 1024 dla Sonnet 4.6.
5. **Cennik w `config/models.ts` jest nieaktualny.** Sonnet 5 kosztuje dziś $2 / $10
   za 1 mln tokenów (opis „cena wprowadzająca do 31.08.2026” jest przeterminowany).
   Sonnet 5 ma nowy tokenizer (~30% więcej tokenów tekstu niż Sonnet 4.6) i obraz do
   **4784 tokenów** (2576 px), więc `costPer1k = 9` jest zaniżone.

**Orientacyjny koszt 1 zdjęcia** (wyliczenie, nie pomiar — pomiar w Etapie 2a):

| Model | obraz | prompt | wyjście | ≈ $/1000 zdjęć |
|---|---|---|---|---|
| Sonnet 5 ($2/$10), zdjęcie ≥2000 px | ~4784 tok. | ~1,9 tys., z cache 0,1× | 100–200 + thinking | **~11–13** (+ thinking) |
| Haiku 4.5 ($1/$5) | ≤1568 tok. | ~1,5 tys., **bez cache** | 100–200 | **~4** |

---

## 3. Testy, linter, build — punkt wyjścia

Uruchomione 2026-09-30 na `a20625c` (drzewo czyste). Brak skryptu `npm test`.

| Krok | Polecenie | Wynik |
|---|---|---|
| Typy | `npx tsc --noEmit` | ✅ 0 błędów |
| Linter | `npx next lint` | ✅ „No ESLint warnings or errors” |
| Testy logiki | `npx tsc -p tests/tsconfig.json` + 6 plików | ✅ 137 + 186 + 131 + 72 + 19 + 120 = **665** |
| Testy ścieżek zapisu (atrapa Allegro) | `npx tsc -p tests/tsconfig.server.json` + 2 pliki | ✅ 24 + 9 = **33** |
| Build | `npm run build` | ✅ 38 tras + `/`, `/login`, middleware |

**Razem: 698 testów, 0 niezaliczonych.** Liczba zgodna z CLAUDE.md (policzoną wcześniej
statycznie) — to pierwsze faktyczne uruchomienie na HEAD.

Czego testy NIE pokrywają: żadna ścieżka wywołująca Anthropic nie ma testu (brak atrapy
Anthropic), `lib/publication-outcome.ts` nie ma własnych testów.

---

## 4. Jak zlecenie mapuje się na projekt

| Punkt zlecenia | W tym projekcie |
|---|---|
| Etap 1: ceny, rabaty, VAT, jednostki, waluty | **Nie istnieją.** Zastępuję: poprawność liczników, pułapów i paczek, parserów ID, statusów zapisu do Allegro |
| Etap 1: obsługa błędów API | dotyczy Anthropic **i** Allegro (tu są już znane błędy 1–6 z CLAUDE.md „START TUTAJ”) |
| Etap 1: upload zdjęć | podmiana zdjęcia plikiem (galeria, opis) i zdjęcie bloku — HEIC, WebP, EXIF, rozmiar |
| Etap 2: „zdjęcia odpadów” | zdjęcia **galerii ofert** — pobierane przez Anthropic z URL, nie przesyłane z przeglądarki |
| 2b p.1 preprocessing w przeglądarce | nie ma sensu po stronie klienta (zdjęcia nie przechodzą przez przeglądarkę). Odpowiednik: pobranie i zmniejszenie na serwerze (etap 3 w `ANALIZA-ZASMIECONE.md`, wymaga `sharp`) |
| 2b p.2 bramka jakości (rozmycie, jasność) | słabo pasuje: zdjęcia są już w ofertach, użytkownik nie robi ich na nowo |
| 2b p.3 cache po pHash | pasuje wprost (Z-09, etap 3) |
| 2b p.4/5 kaskada modeli, triage na miniaturze | pasuje (Haiku → Sonnet 5 przy `UNCERTAIN`) |
| 2b p.6/7 kolaż, wiele zdjęć w wywołaniu | pasuje (`IMAGES_PER_CALL`, etap 4) |
| 2b p.8 „model wyciąga cechy, kod liczy cenę” | odpowiednik już jest: model zwraca kategorie + pewność, próg liczy kod (`applyDetectionFilter`). Do zrobienia: structured output zamiast parsowania tekstu |
| 2b p.9 prowadzone robienie zdjęć | **nie dotyczy** |
| 2a zestaw testowy 10–20 zestawów | = „zbiór złoty” (etap 2 w `ANALIZA-ZASMIECONE.md`, cel 100–200 zdjęć) |
| Etap 3: rate limiting, captcha | aplikacja wewnętrzna za hasłem; brak limitu prób logowania (znany punkt audytu 12.08) |

---

## 5. Wykonane 2026-09-30 — tryb „tylko infografiki” (na życzenie użytkownika, przed Etapem 1)

Decyzja użytkownika: płacić wyłącznie za wyłapanie infografik (zdjęcie produktu + nałożony
tekst obok albo na nim); napis na opakowaniu to nie infografika. Szczegóły: CLAUDE.md sekcja 16.

| | Pełny ruleset (dotąd) | Tryb infografik (nowy, domyślny) |
|---|---|---|
| Wywołania | 1 na zdjęcie | 1 na ofertę (do 8 zdjęć) |
| Rozdzielczość | oryginał (do 4784 tok. na Sonnet 5) | 512 px, wariant `/s512/` Allegro (361 tok.) |
| Model domyślny | Sonnet 5 (myślenie włączone domyślnie) | Sonnet 5, myślenie wyłączone (Haiku odrzucony po teście) |
| Odpowiedź | tablica JSON z obiektem na zdjęcie | jedna litera na zdjęcie + opis zgłoszonych |
| **$/1000 zdjęć** | **6,04 zmierzone** (Sonnet 5, 8 zdjęć) | **1,11 zmierzone** (Sonnet 5, 25 zdjęć) |

Liczby w ostatnim wierszu to POMIAR z pola `usage` (sekcja 7).

Commity: `b72c458` (tryb + poprawki w tych samych miejscach), `470e7e4` (`temperature`).
Testy: 698 → **798**, wszystkie zielone; `tsc`, lint, build zielone. **Nic nie wdrożono.**

## 6. Tabela błędów

| # | Ważność | Plik | Opis | Status |
|---|---|---|---|---|
| 1 | krytyczny | `app/api/descriptions/restore`, `app/api/cleanup/backups` | przywracanie opisów/zdjęć bez trybu próbnego i bez dialogu, bez kopii stanu sprzed; opisy po cichu ucinane do 50 | do naprawy (Etap 1) |
| 2 | wysoki | `lib/allegro.ts` `backupStocks` | powtórny HARD_END nadpisuje kopię stanów zerem → RESTORE_STOCK przywraca 0 | do naprawy (Etap 1) |
| 3 | wysoki | `lib/offer-description.ts` `patchOfferDescription` | zapis opisu uznany za udany po samym HTTP 200/202, bez odczytu | do naprawy (Etap 1) |
| 4 | średni | `components/offer-cleanup.tsx` dialog kosztu | nieprawdziwe zdania („górna granica”, „czułość unieważnia pamięć”) | **naprawiony** `b72c458` |
| 5 | średni | `lib/export-cleanup.ts` | zdjęcie wczytane bez analizy eksportowane jako „ZGODNE” | **naprawiony** `b72c458` |
| 6 | wysoki | `app/api/cleanup/analyze`, `components/offer-cleanup.tsx` | oferty z błędem liczone jako „przeanalizowane, 0 naruszeń” i chowane przez filtr | **naprawiony** `b72c458` |
| 7 | wysoki | `lib/anthropic.ts`, `lib/description-ai.ts` | `temperature` → HTTP 400 na Sonnet 5 / Opus 4.8 (opisy) i Opus 4.8 / Fable 5 (tytuły) | **naprawiony** `470e7e4` (wg dokumentacji; bez realnego wywołania) |
| 8 | średni | `lib/image-analysis.ts` (pełny ruleset) | Sonnet 5 bez `thinking` = adaptive thinking przy `max_tokens` 500: koszt i ryzyko obcięcia | do decyzji (zmiana wpływa na trafność — po pomiarze) |
| 9 | niski | `lib/anthropic.ts` tytuły | Fable 5 zawsze myśli, `max_tokens` 256 prawdopodobnie ucina odpowiedź; model i tak nieopłacalny do tytułów | do decyzji (usunąć z listy?) |
| 10 | niski | `app/api/descriptions/preview` | `.slice(0, 5)` — ciche obcięcie listy ofert (łamie zasadę domu nr 5; UI wysyła po 1, więc dziś bez skutku) | do naprawy (Etap 1) |
| 11 | niski | `lib/anthropic.ts`, `lib/description-ai.ts`, `lib/image-analysis.ts` | `fetch` do Anthropic bez limitu czasu | do naprawy (Etap 1) |
| 12 | niski | `config/models.ts` | `costPer1k` Sonnet 5 = 9 (zaniżone dla pełnego rulesetu), opis „cena wprowadzająca do 31.08” przeterminowany | do naprawy (Etap 1) |
| 13 | — | pozostałe z CLAUDE.md „START TUTAJ” p. 6 (kopiowanie, `/api/allegro/save`, bloki, skrypt dedup) | jak opisano tam | do naprawy (Etap 1) |

Etap 1 (pełny przegląd funkcji) **nie został jeszcze wykonany** — tabela obejmuje błędy znane
z przeglądu 24.09 i znalezione przy pracy nad trybem infografik.

---

## 7. Pomiar na żywym modelu — 2026-09-30

Klucz testowy użytkownika w `.env.local`, magazyn w katalogu tymczasowym (puste Upstash), prawdziwy
kod aplikacji (`analyzeOfferImages`) na publicznych zdjęciach Allegro. Łączny koszt wszystkich
przebiegów testowych: ~$0,20.

**Zestaw:** 25 zdjęć z Allegro (8 packshotów perfum z napisami na pudełkach, galerie „Francuskie
Perfumy”, masażera i uchwytu samochodowego, w tym 6 przypadków granicznych) + 9 infografik
syntetycznych złożonych na canvasie z prawdziwych zdjęć produktów (7 z tekstem, 2 bez).
⚠️ Najpopularniejsze listingi Allegro mają dziś czyste galerie (Allegro egzekwuje zasady zdjęć),
więc prawdziwych infografik w próbce nie było — stąd syntetyczne. To test dymny, nie zbiór złoty.

| | Haiku 4.5 v1 | Sonnet 5 v1 | Haiku 4.5 v2 | **Sonnet 5 v2** |
|---|---|---|---|---|
| paczki niezgodne z kontraktem | 4/6 | 1/6 (obcięta) | 0/6 | 0/6 |
| infografiki syntetyczne wykryte | 2/7 | 7/7 | 7/7 | **7/7** |
| czyste zdjęcia (16) zgłoszone błędnie | 3 | 2 | 4 | **1** |
| graniczne (6) zgłoszone jako infografika | 1 | 1 | 5 | 2–3 (zależnie od przebiegu) |
| $/1000 zdjęć (zmierzone) | 0,85 (z ponowieniami) | 1,07 | 0,53 | **1,11** |

Punkt odniesienia — pełny ruleset v3, Sonnet 5, te same 8 packshotów: **$6,04/1000 zdjęć**
(8 wywołań, 10,6 tys. tok. wejścia bez cache + 11,5 tys. z cache + 6,9 tys. zapisu, 760 wyjścia),
~8 s. Tryb infografik: 1 wywołanie, 3,8 tys. tok. wejścia, 63 wyjścia, ~3 s.
**Oszczędność ~5,4× na zdjęcie** (mniej niż szacowane 10–15×, bo oryginały w próbce miały 1280 px,
a nie 2000+; przy większych oryginałach różnica rośnie).

Pozostały błąd Sonneta 5: pudełko stojące obok produktu z NADRUKOWANYMI ikonami i podpisami.
Przy zdjęciu głównym usunięcie wymaga osobnego potwierdzenia w UI; zawsze decyduje człowiek.

| # | Ważność | Plik | Opis | Status |
|---|---|---|---|---|
| 14 | wysoki (warunkowo) | konfiguracja produkcji | klucz bez workspace'u daje 400 na każdym wywołaniu Anthropic — jeśli produkcja ma taki klucz, żadna funkcja AI tam nie działa | do sprawdzenia |
| 15 | niski | `lib/image-infographic.ts` | ikony z podpisami nadrukowane na pudełku obok produktu zgłaszane jako infografika (1/16) | znane, do zbioru złotego |

---

## 8. Stan na koniec sesji 2026-09-30

- **Na produkcji** (`dpl_GsViRcd65qhALmoQMLKKehbBzHa9` = `46f3ae1`): tryb „tylko infografiki”
  (domyślny), poprawka `temperature`, błędy 4/5/6/7 z tabeli, ruleset v3 z 21.09 oraz
  **bezwzględny zakaz analizy ofert NIVEA** (decyzja użytkownika; `lib/analysis-exclusions.ts`,
  sprawdzany w trasie `analyze` przed wywołaniem modelu, oba tryby; CLAUDE.md sekcja 17).
- **Niesprawdzone na produkcji:** czy produkcyjny klucz Anthropic jest przypisany do workspace'u
  (punkt 14) i pierwszy przebieg na koncie sklepu.
- **Niezrobione:** Etap 1 (pełny przegląd funkcji; błędy 1–3 najpierw), Etap 3 (propozycje
  oszczędności poza analizą zdjęć), `docs/COST_OPTIMIZATION.md`.
- Testy: 842 w 11 plikach, zielone; `tsc`, lint, build zielone.
