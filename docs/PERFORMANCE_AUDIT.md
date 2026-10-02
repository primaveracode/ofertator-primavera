# Audyt wydajności — Ofertator Primavera

Data: 2026-10-02 · Kod: `main` @ `bedda76` (= produkcja `dpl_CDHrvTgV7p8agieSe5oBc7uYbGez`).
Etapy 1 (pomiar) i 2 (diagnoza) — **żadna linia kodu aplikacji nie została zmieniona**.

---

## 0. Streszczenie

Zawieszanie przeglądarki w „Duplikatach” ma **pięć zmierzonych przyczyn**, wszystkie w zakładce 06.
Pozostałe zakładki działają płynnie (przełączenie 60–90 ms, zero long tasks).

1. **Raport liczony od zera po każdej porcji 200 ofert** — 25× przy 5000 ofertach, łącznie 16,7 s CPU.
2. **Wolne wykrywanie sygnałów zestawu** — 88 % czasu jednego raportu (1,12 z 1,28 s przy 5000).
3. **Wszystkie grupy renderowane naraz** — 96 tys. węzłów DOM przy 5000 ofert, każda karta z `backdrop-filter`.
4. **Miniatury 64 px pobierane w pełnej rozdzielczości** — 1,48 GB obrazów przy 5000 ofert, 3 GB przy 10 000.
5. **Kliknięcie checkboxa renderuje wszystkie grupy** — 349 ms przy 5000, 675 ms przy 10 000.

Przy okazji wyszedł **błąd poprawności** niezwiązany z wydajnością: Next.js zapamiętuje odpowiedzi
Allegro w trasach GET (lista ofert do „Skanuj całe konto” i „Wybierz z listy”) — sekcja 4.

Wycieków pamięci **nie ma**: po pięciu wyjściach i powrotach sterta wraca do ~6 MB, DOM do ~260 węzłów.

---

## 1. Metoda pomiaru

| | |
|---|---|
| Przeglądarka | Chrome (lokalny, `playwright-core` 1.63, headless, okno 1440×900) |
| Aplikacja | **build produkcyjny** (`next build` + `next start`) — tryb dev zawyża czasy Reacta |
| Izolacja | `.env.production.local` (tymczasowy, usunięty): puste Upstash, pusty klucz Anthropic, `ALLEGRO_ENV=sandbox`, atrapa konta w `.data/` |
| Allegro | atrapa HTTP na localhost, **opóźnienie 40 ms na żądanie** (realne Allegro jest wolniejsze — czas skanu na koncie będzie dłuższy, ale koszt po stronie przeglądarki ten sam) |
| Obrazy | adresy `https://a.allegroimg.com/original/…` jak w realnych ofertach; Playwright podaje lokalne JPEG-i: oryginał 1600×1600 = 579 kB, wariant `s128` = 5 kB |
| Dane | generator deterministyczny (ten sam rozmiar = te same oferty): ~40 % ofert w grupach 2–4, 5 % grup to warianty na wspólnym EAN, 4 % zestawy, 3 % bez EAN, 1 % błędny EAN, 5 % zakończonych; opis 3–5 sekcji (~5,6 kB tekstu), galeria 6 zdjęć |
| Scenariusz | wejście w zakładkę → „Skanuj całe konto” → koniec skanu → załadowanie miniatur → kliknięcie checkboxa → 5× wyjście i powrót |
| Metryki | Long Tasks API (> 50 ms), suma blokowania (TBT = Σ(czas − 50 ms)), najdłuższa przerwa między klatkami (`requestAnimationFrame`), sterta JS po wymuszonym GC (CDP), węzły DOM, `<img>`, bajty obrazów, żądania `/api` |

Skrypty pomiarowe leżą w katalogu roboczym sesji (`perf/perf-run.js`, `gen-data.js`, `perf-mock.js`,
`trace-run.js`, `bench-detect.js`); w Etapie 3 proponuję przenieść je do `scripts/perf/`.

⚠️ Rozmiary danych dobrałem sam (100 / 1 000 / 5 000 / 10 000). **Nie znam realnej liczby aktywnych
ofert na największym koncie** — „Skanuj całe konto” obsługuje do 100 000. Pytanie na końcu raportu.

---

## 2. Stan wyjściowy

### 2.1 Duplikaty — „Skanuj całe konto”

| | 100 | 1 000 | 5 000 | 10 000 |
|---|---|---|---|---|
| aktywne / pobrane | 95 / 95 | 957 / 957 | 4 759 / 4 759 | 9 501 / 9 501 |
| grupy duplikatów | 23 | 225 | 1 042 | 2 125 |
| czas skanu do raportu | 1,9 s | 12,0 s | 50,5 s | 133,6 s |
| **najdłuższy long task** | 116 ms | 661 ms | **1 702 ms** | **3 339 ms** |
| liczba long tasks | 1 | 11 | 48 | 97 |
| **suma blokowania (TBT)** | 0,1 s | 3,4 s | **24,3 s** | **95,7 s** |
| najdłuższa przerwa między klatkami | 117 ms | 618 ms | 1 972 ms | 4 027 ms |
| sterta JS: start / po wynikach / po 5 cyklach | 3,4 / 8 / 6,1 MB | 3,4 / 33 / 6,2 MB | 3,4 / 137 / 6,4 MB | 3,4 / 272 / 6,5 MB |
| węzły DOM | 2 351 | 20 812 | **96 449** | **195 804** |
| `<img>` / pobrane obrazy | 55 / 55 | 555 / 555 | 2 614 / 2 614 | 5 306 / 5 306 |
| **bajty obrazów** | 31 MB | 314 MB | **1 478 MB** | **3 000 MB** |
| żądania `/api` / bajty | 2 / 0,6 MB | 6 / 5,6 MB | 29 / 27,8 MB | 58 / 55,6 MB |
| wywołania Allegro | 98 | 978 | 4 860 | 9 702 |
| **kliknięcie checkboxa → klatka** | 25 ms | 90 ms | **349 ms** | **675 ms** |
| wejście w zakładkę (pusta) | 95 ms | 84 ms | 103 ms | 94 ms |

Przy 10 000 ofert główny wątek jest zablokowany przez **72 % czasu skanu** (96 z 134 s).
Liczba bajtów obrazów to tylko pobranie — każdy oryginał 1600×1600 po zdekodowaniu zajmuje
~10 MB pamięci obrazu, której sterta JS nie pokazuje. To najbardziej prawdopodobna przyczyna
zawieszania się prawdziwej przeglądarki (w headless Chrome dekodowanie poza ekranem jest odkładane).

**Rozkład pracy głównego wątku w czasie skanu** (ślad Chrome, `devtools.timeline`):

| | 1 000 | 5 000 |
|---|---|---|
| skrypty (JS) | 1,4 s | 18,1 s |
| przeliczanie stylów | 0,5 s | 8,7 s |
| malowanie | 0,3 s | 2,2 s |
| układ (layout) | 0,4 s | 1,7 s |
| GC | 0,1 s | 0,8 s |

### 2.2 Pozostałe sekcje (uproszczony pomiar, 100 ofert w atrapie)

| | czas | najdłuższy long task | DOM | sterta | żądania `/api` |
|---|---|---|---|---|---|
| pierwsze wczytanie aplikacji | 0,8 s | 112 ms | 244 | 3,5 MB | 4 |
| 01 Optymalizacja tytułów | 60 ms | 0 | 244 | 4,2 MB | 0 |
| 02 Kopiowanie ofert | 76 ms | 0 | 314 | 4,7 MB | 0 |
| 03 Wyłączanie ofert | 67 ms | 0 | 251 | 4,6 MB | 0 |
| 04 Analiza zaśmieconych | 58 ms | 0 | 266 | 4,8 MB | 0 |
| 05 Edycja opisów | 88 ms | 0 | 467 | 5,2 MB | 0 |
| 06 Duplikaty (pusta) | 63 ms | 0 | 258 | 5,1 MB | 0 |
| 07 Dodatkowe akapity | 58 ms | 0 | 209 | 5,1 MB | 1 |
| 04: „Wczytaj zdjęcia” dla 95 ofert | 1,6 s | 91 ms | 3 513 | 8,3 MB | 1 |
| 04: rozwinięcie wszystkich galerii | 0,3 s | 0 | — | 6,9 MB | 25 oryginałów = **14 MB** |

Bundle: strona główna ładuje **235 kB JS (gzip)** — wszystkie 7 zakładek w jednym pakiecie (114 kB
własny + 87 kB wspólny). Przy obecnych czasach (0,8 s) to nie jest wąskie gardło; potencjał w Etapie 4.

---

## 3. Diagnoza „Duplikatów”

Przepływ: `components/offer-duplicates.tsx` `handleScanWholeAccount` → `loadAllActiveIds`
(`GET /api/allegro/offers`, strony po 1000) → `runScan` → porcje po 200 ID do
`POST /api/dedup/offers` → `fetchDedupOffers` (`lib/dedup-fetch.ts`, 1 × `GET /sale/product-offers/{id}`
na ofertę, współbieżność 6, + statystyki z listy ofert paczkami po 50) → w przeglądarce
`buildDedupReport` (`lib/dedup-detect.ts`) w `useMemo` → render wszystkich `GroupCard`.

Algorytm **nie jest** O(n²) po całym koncie: grupowanie po EAN idzie przez `Map` (O(n)), porównania
par są tylko wewnątrz grup (2–4 oferty). Problem leży w tym, ILE razy i JAK liczymy, oraz ile renderujemy.

| # | Wąskie gardło | Gdzie | Zmierzony koszt | Przyczyna |
|---|---|---|---|---|
| **W1** | Raport liczony od zera po każdej porcji | `offer-duplicates.tsx` `runScan` (`setOffers([...collected])` po każdej porcji) + `useMemo(buildDedupReport(offers, config))` | 5 000: 25 przebudów, **16,7 s CPU**; 10 000: 50 przebudów, **69 s**. Koszt rośnie kwadratowo z rozmiarem konta | każda porcja dokłada 200 ofert, a raport liczy się dla WSZYSTKICH zebranych od początku |
| **W2** | Wolne `detectSetSignals` | `lib/dedup-detect.ts` `detectSetSignals`, `wholeWordRegex`, `safeRegex`, `foldWith` | 0,43 ms na ofertę; **88 % czasu raportu** (1,12 z 1,28 s przy 5000). Podobieństwo tytułów: 83 ms (7 %) | dla KAŻDEJ oferty i każdego słowa słownika od nowa: `foldText` frazy + `new RegExp` (21 słów zestawu + 3 dodatku + 9 wzorców = 33 kompilacje); opis (~5,6 kB) zwijany DWA razy (`foldText` i `foldTextWithPlus`) i przeszukiwany 33 razy |
| **W3** | Wszystkie grupy w DOM naraz | `offer-duplicates.tsx`: `sortedGroups.map(GroupCard)` | 96 tys. węzłów przy 5000 (196 tys. przy 10 000); przeliczanie stylów 8,7 s, malowanie 2,2 s, layout 1,7 s w trakcie skanu | brak paginacji/wirtualizacji; każda karta to `Card` z `backdrop-filter: blur()` (kosztowne przy tysiącach elementów); cała lista renderowana ponownie po każdej porcji |
| **W4** | Miniatury w pełnej rozdzielczości | `lib/dedup-fetch.ts` `offerToDedupInput` (`thumbnail = images[0]`, adres `/original/`) + `GroupCard` `<img className="h-16 w-16">` | 64 px na ekranie, pobierany oryginał: **1,48 GB** przy 5000, **3 GB** przy 10 000; wszystkie od razu | brak wariantu miniatury (`/s128/`), brak `loading="lazy"`, `decoding="async"`, `width`/`height` |
| **W5** | Kliknięcie renderuje wszystko | `GroupCard` bez `React.memo`; `selected: Set` przekazywany KAŻDEJ karcie; `toggleOffer` nowa funkcja przy każdym renderze; `selectedOffers` iteruje wszystkie grupy | **349 ms** (5000), **675 ms** (10 000) na jedno kliknięcie | zmiana zaznaczenia jednej oferty unieważnia wszystkie karty |
| W6 | Opis każdej oferty w stanie przeglądarki | `fetchDedupOffers` → `descriptionText` w odpowiedzi i w `offers` | 24,5 MB tekstu na 5000 ofert (49 MB na 10 000); żądania `/api` 27,8 MB; sterta 137 MB | opis jest potrzebny do wykrywania zestawu po słowach (także dopisanych przez użytkownika), więc leci w całości |
| W7 | Wyniki znikają po wyjściu z zakładki | `components/main-tabs.tsx` odmontowuje zakładki | skan 5000 ofert (50 s na atrapie, kilka minut na Allegro) przepada przy przełączeniu | to zachowanie, nie wyciek — pamięć jest zwalniana poprawnie |
| W8 | Ustawienia wykrywania liczą od zera | `config` w `useMemo` zależy od `threshold`, `priceRatio`, `extraSetWords` | każda zmiana suwaka / znak w polu słów = pełny raport: 1,28 s przy 5000 | sygnały zestawu nie zależą od progu podobieństwa ani ceny, a i tak są liczone ponownie |

**Czego NIE znalazłem** (sprawdzone): porównywania wszystkiego ze wszystkim, hashowania lub
porównywania obrazów w przeglądarce, obrazów base64 w stanie, `setInterval`/pollingu, nieusuwanych
nasłuchiwaczy, `URL.createObjectURL` w tej zakładce, wycieków pamięci.

**Sieć:** wzorzec „1 żądanie na ofertę” do Allegro jest **wymuszony przez API** (lista ofert nie zawiera
EAN-u, zbiorczego odpowiednika nie ma — `docs/dedup/CONTEXT.md` 2.2). Po stronie przeglądarki żądań
jest mało (29 przy 5000). Czas skanu na realnym koncie zależy głównie od opóźnień Allegro przy
współbieżności 6 — to temat na osobną decyzję (limity zapytań), nie na optymalizację przeglądarki.

---

## 4. Znalezisko poza zakresem: Next.js zapamiętuje odpowiedzi Allegro (błąd poprawności)

Podczas pomiaru 1000 ofert lista ID przyszła z pamięci poprzedniego przebiegu (95 ofert zamiast 957),
a atrapa nie dostała żadnego zapytania. Wpis w `.next/cache/fetch-cache`:
`GET …/sale/offers?limit=1000&offset=0&publication.status=ACTIVE`, **`revalidate: 31536000` (rok)**.

- **Mechanizm:** Next.js 14 domyślnie zapamiętuje `fetch` wykonany w trasach **GET** (Data Cache).
  `export const dynamic = "force-dynamic"` tego nie wyłączyło. Trasy POST nie są dotknięte.
- **Klucz** obejmuje nagłówek `Authorization`, więc na produkcji nieaktualna odpowiedź żyje do
  rotacji tokenu Allegro (~12 h), a nie rok. W tym oknie ta sama lista wraca bez pytania Allegro.
- **Dotyczy** wywołań Allegro bez `cache: "no-store"` w trasach GET: `/api/allegro/offers`
  („Skanuj całe konto”, „Wybierz z listy” we wszystkich zakładkach), a także trasy GET
  `/api/allegro/copy-settings`, `/api/allegro/offer/[offerId]` i `GET /v1/models` w `/api/models`
  (te trzy sprawdzone w kodzie, nie zmierzone — zmierzona jest tylko lista ofert).
- **Skutek:** nowo wystawione oferty nie trafiają do skanu, a lista wyboru pokazuje stare statusy.
  Duplikaty częściowo się bronią (status każdej oferty jest potem czytany trasą POST), ale skan
  całego konta może po cichu pominąć oferty — fałszywie ujemny wynik.
- **Proponowana poprawka:** `cache: "no-store"` w `allegroFetchByToken`/`allegroFetch` jako
  wartość domyślna (jedno miejsce, obejmuje wszystko). Wymaga Twojej zgody — to zmiana
  działania współdzielonego klienta HTTP (`lib/allegro.ts`).

---

## 5. Plan Etapu 3 (do akceptacji)

Kolejność od największego zysku. Każdy krok: osobny commit, pomiar przed/po, test regresji wyników.

**Krok 0 — test regresji (przed jakąkolwiek zmianą).** Generator danych + snapshot raportu
(grupy, oferty, statusy, rodzaje ofert, podobieństwa, sygnały, uzasadnienia) dla 100 / 1000 / 5000
ofert i kilku konfiguracji (próg, słowa dodatkowe, bez opisu) jako stały test w `tests/`.
Każda optymalizacja musi dawać **identyczny** raport.

| Krok | Zmiana | Spodziewany zysk | Zmienia wyniki? |
|---|---|---|---|
| 1 | **W2:** wyrażenia słownika kompilowane raz na konfigurację, opis zwijany raz | `detectSetSignals` kilkukrotnie szybsze | nie (sprawdzi test regresji) |
| 2 | **W1 + W8:** pamięć sygnałów zestawu per oferta (`WeakMap` po obiekcie oferty + konfiguracji słownika); przy kolejnej porcji liczone tylko nowe oferty; suwak progu nie przelicza sygnałów | 16,7 s → koszt jednego raportu; suwak bez przeliczania sygnałów | nie |
| 3 | **W4:** miniatury z wariantu Allegro (`/s128/` albo najmniejszy potwierdzony), `loading="lazy"`, `decoding="async"`, stałe wymiary | 1,48 GB → kilkanaście MB, tylko widoczne | nie (wygląd ten sam) |
| 4 | **W3:** paginacja grup („Pokaż kolejne 50”), bez nowej biblioteki | 96 tys. węzłów DOM → ~2 tys.; style/malowanie/layout proporcjonalnie | nie (sortowanie i liczniki bez zmian) |
| 5 | **W5:** `React.memo` na `GroupCard`, zaznaczenie przekazywane jako wartość dla grupy, stabilny `onToggle` | kliknięcie: 349 ms → kilka ms | nie |
| 6 | pomiar końcowy; jeśli pojedynczy raport nadal > 200 ms przy realnej skali — dzielenie pracy na porcje albo Web Worker (osobna propozycja) | — | nie |

**Do Twojej decyzji (nie ruszam bez zgody):**
- **A.** Poprawka cache Next.js z sekcji 4 (`cache: "no-store"` w kliencie Allegro).
- **B.** Paginacja (krok 4, bez zależności) **czy** wirtualizacja listy (np. `react-window` — nowa
  biblioteka, płynne przewijanie bez przycisku). Rekomendacja: paginacja.
- **C.** W7: zachowanie wyników skanu po przełączeniu zakładki (np. trzymanie stanu w pamięci
  aplikacji na czas sesji). To zmiana zachowania, nie optymalizacja.
- **D.** W6: przeniesienie wykrywania sygnałów zestawu na serwer (opis nie leciałby do przeglądarki,
  −24 MB na 5000 ofert). Zmiana architektury — tylko jeśli kroki 1–5 nie wystarczą.

**Pytania:**
1. Ile **aktywnych ofert** ma największe konto, na którym używasz „Duplikatów”? (dobiorę skalę testów
   i podam realny limit płynnej pracy)
2. Jaki czas skanu całego konta jest dla Ciebie akceptowalny? (dziś na atrapie: 50 s / 5000 ofert;
   na Allegro będzie dłużej przez opóźnienia API)

---

## 6. Wdrożone zmiany (2026-10-02) i wyniki

Decyzje użytkownika: **A** — tak, **B** — paginacja, **C** — „fajnie by było” (zrobione).
Na produkcji od `dpl_2ygumMZAmdjvweg58qNTM4y6gjdp` (commit `88cc65c`).

| Commit | Zmiana | Zmierzony efekt |
|---|---|---|
| `ea1dc1a` | test regresji + narzędzia pomiarowe | — |
| `9ca966a` | **A:** `cache: "no-store"` dla Allegro i Anthropic | lista ofert świeża (przed: 95 ofert z pamięci przy 287 w atrapie) |
| `85f6a26` | W2: słownik zestawów kompilowany raz | raport 5000: 1280 → 757 ms (Node) |
| `18dd68f` | W1/W8: pamięć sygnałów i par tytułów | skan 5000, suma CPU raportu: 9,2 → 0,9 s; 10 000: 38 → 2,2 s; zmiana progu 5000: 729 → 19 ms |
| `7723d51` | W4: miniatury `s80`, leniwe | obrazy przy 5000: 1 478 MB → 0,06 MB (widoczne) |
| `a24626f` | **B / W3:** paginacja 50 grup | 5000: DOM 96 tys. → 7 tys., najdłuższy task 750 → ~115 ms, TBT 9,0 → ~0,46 s |
| `a4227b3` | W5: `React.memo` kart | klik przy 500 grupach: 207 → 14 ms |
| `f17fd52` | dane testowe bez fałszywego „opakowania”, migawka z `bedda76` | regresja: identyczne wyniki |
| `128d5b6` | **C / W7:** stan sesji (`lib/session-state.ts`) | skan trwa w tle, wynik po powrocie; sterta stała między cyklami (brak wycieku) |
| `3633cd3` | zakładki 02–07 na żądanie | First Load JS 236 → 163 kB; CPU 4×: pierwsze przełączenie 212–440 → 145–200 ms |
| `88cc65c` | poprawki narzędzia pomiarowego | — |

**Stan na HEAD, zwykły procesor** (atrapa Allegro 40 ms; najdłuższy long task podczas skanu):
100 ofert ~65 ms · 1 000 ~170–210 ms · 5 000 ~100 ms · 10 000 ~96 ms (2 z 3 przebiegów; 1 odstający 497 ms) ·
20 000 147 ms. Sterta po wynikach: 5 000 ≈ 61 MB, 20 000 ≈ 214 MB (W6 — opisy w stanie).

### ⚠️ Zastrzeżenia do liczb

- **Narzędzie pomiarowe zawyżało wyniki** do commita `88cc65c`: jego pętla `requestAnimationFrame`
  wymuszała przeliczenie stylów w każdej klatce (600 w 10 s zamiast 17). Dotyczyło to w podobnym
  stopniu pomiarów „przed” i „po” z sekcji 2 i z commitów, więc kierunek i rząd wielkości zmian są
  wiarygodne, ale wartości bezwzględne z sekcji 2 są nieco zawyżone.
- **Pomiar końcowy obu wersji (bedda76 vs HEAD) poprawionym narzędziem NIE został wykonany** —
  użytkownik zlecił wdrożenie w trakcie. Do zrobienia: `scripts/perf/README.md`.
- **Wolniejszy komputer (CPU 4×), 5 000 ofert:** najdłuższy task nadal ~1,2 s na porcję skanu
  (skrypty 17,5 s, style 8,3 s łącznie). Zwykły procesor jest płynny, słabszy — nie.

### Propozycje na później (nie wdrożone)

1. **Raport duplikatów w Web Workerze** — przebudowa raportu i ewentualnie sortowanie poza głównym
   wątkiem; to jest największa reszta pracy na słabszym komputerze. Zmiana architektury → decyzja.
2. **Stabilne obiekty grup między przebudowami** — dziś każda porcja tworzy nowe obiekty grup, więc
   `React.memo` kart nie pomija renderu w trakcie skanu. Szacunek: mniej JS na porcję.
3. **W6:** sygnały zestawu liczone na serwerze, opis nie leci do przeglądarki (−24 MB przy 5000,
   sterta ~2–3× mniejsza). Zmiana architektury → decyzja.
4. Zakładka 04: rozwinięte galerie pobierają oryginały (25 zdjęć = 14 MB); warianty `sNNN` ≥ 180 px
   bywają oryginałem (zmierzone 7/27), więc bez prostej poprawki.
