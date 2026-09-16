# PROGRESS.md — Dodatkowe akapity

Checklista odporna na `/clear`. **Kontynuuj od pierwszego niezakończonego punktu.**
Statusy: `[x]` zrobione · `[~]` w toku · `[ ]` nietknięte · `[!]` zablokowane (czeka na decyzję)

Ostatnia aktualizacja: **2026-09-16** (moduł kompletny i NA PRODUKCJI; biblioteka i upload zdjęcia potwierdzone na żywym koncie)

---

## ✅ CO JUŻ DZIAŁA NA PRODUKCJI (potwierdzone 2026-09-16)

Użytkownik przeszedł zakładkę na żywym koncie **TagoMago** i potwierdził: „widzę, że na ten
moment wszystko działa w tej sekcji". Zweryfikowane na PRAWDZIWYM koncie:

- zakładka **07** renderuje się i biblioteka bloków działa,
- **utworzenie bloku** (`POST /api/blocks/library`) — blok „Ekologiczne Pakowanie",
  typ ZDJĘCIE I TEKST, pozycja NA KOŃCU OPISU,
- **upload zdjęcia do Allegro** (`POST /api/blocks/image` → `POST /sale/images`) — miniatura
  renderuje się z adresu `allegroimg.com`, czyli plik naprawdę trafił do Allegro,
- przy okazji: **token konta TagoMago działa** (upload bez ważnego tokenu by nie przeszedł),
  więc notatka w `CLAUDE.md` sekcja 1 o „martwym tokenie" była nieaktualna — poprawiona.

---

## 🔜 NASTĘPNY KROK
**Dodanie i wycofanie bloku NA PRAWDZIWEJ OFERCIE.** To JEDYNA ścieżka modułu, której nikt
jeszcze nie przejechał na żywych danych — reszta (biblioteka, edytor, upload zdjęcia) jest
już potwierdzona na produkcji, patrz sekcja wyżej.

Kolejność pierwszego użycia:
1. utwórz blok `TEXT_ONLY` (nie wymaga zdjęcia — mniej rzeczy może pójść nie tak),
2. **„Sprawdź bez zapisywania" na JEDNEJ ofercie** — obejrzyj podgląd „przed → po",
3. dodaj realnie, sprawdź ofertę na Allegro,
4. **wycofaj** i sprawdź, czy reszta opisu jest nietknięta,
5. dopiero potem blok `IMAGE_TEXT` (dochodzi upload zdjęcia) i większa paczka.

⚠️ Gdyby w raporcie pojawiła się pieczątka **„niepotwierdzone"** — weź numer oferty
i sprawdź `vercel logs … --json` pod kątem `[blocks] PATCH opisu bez potwierdzenia`.

⚠️ **D-14 nadal otwarte:** maksymalna liczba sekcji w opisie Allegro. Dziś tylko OSTRZEGAMY
powyżej 20 — do potwierdzenia w dokumentacji.

⛔ Nic w tym module nie zmienia ofert bez jawnego `dryRun: false`.

---

## Etap 1 — Rdzeń logiki ✅ ZAKOŃCZONY (2026-09-15)

- [x] Rekonesans repo; sześć ustaleń spisanych w `CONTEXT.md` 2.1–2.6
- [x] `CONTEXT.md`, `DECISIONS.md`, `PROGRESS.md`
- [x] Typy w `types/index.ts` (sekcja „Dodatkowe akapity", ~160 linii, wyłącznie dopisek)
- [x] `lib/content-blocks.ts` — kanonizacja, **własny SHA-256**, budowa sekcji, walidatory,
      wstawianie/wycinanie, **bramka `verifyOnlyChange`**
- [x] `lib/content-blocks-locate.ts` — **kaskada wycofywania**, 4 ścieżki + piąty szczebel tekstowy
- [x] `lib/content-blocks-store.ts` — biblioteka, ewidencja, oryginały zdjęć, kopie, raporty jobów
- [x] Oba czyste moduły dopisane do `files:` w `tests/tsconfig.json`
- [x] `tests/content-blocks.test.js` — **131 testów** (w tym 22 scenariusze pełnego cyklu życia)
- [x] `npx tsc --noEmit` ✅ · `npx next lint` ✅ · istniejące **302 testy** ✅ (137 + 165)

### Co zostało sprawdzone, a czego NIE
| | |
|---|---|
| ✅ SHA-256 | wektory NIST **oraz** porównanie z `node:crypto` na 12 próbkach (granice bloku 55/56/57, 63/64/65 B, 100 kB) |
| ✅ Kanonizacja | różne białe znaki, encje, cudzysłowy typograficzne, `<strong>`→`<b>`, query w URL-u zdjęcia → ten sam fingerprint |
| ✅ Bramka zapisu | 11 testów, w tym wszystkie próby „przy okazji" ruszenia cudzej sekcji |
| ✅ Kaskada | wszystkie 4 ścieżki + przesunięcie sekcji, dwie identyczne sekcje, sekcja rozrośnięta, blok jako jedyna sekcja |
| ❌ Cokolwiek z Allegro | Etap 1 nie dotyka sieci — zero żądań, zero kosztów |

---

## Etap 2 — Pojedyncza oferta ✅ ZAKOŃCZONY (2026-09-15)

- [x] `lib/content-blocks-apply.ts`: `applyBlockToOffer`, `removeBlockFromOffer`, `ensureBlockImage`
- [x] Trasy: `/api/blocks/{library,image,apply,remove,applications}`
- [x] `dryRun !== false` na `apply` i `remove`; pułap 10 ofert/żądanie; budżet czasu 250 s
- [x] Odczyt potwierdzający po każdym PATCH-u (druga próba po 2,5 s) → status `pending`
- [x] Sprawdzenie na uruchomionej aplikacji w izolacji — **26 sprawdzeń**, wszystkie zielone
- [x] `.env.development.local` i atrapa konta **usunięte po testach**

### Co znalazły testy na uruchomionej aplikacji
1. 🔴 **Błąd sanityzacji (naprawiony).** `validateBlockDraft` sprawdza treść ZNORMALIZOWANĄ,
   więc przejście walidacji NIE znaczyło, że wejście jest czyste — a trasa zapisywała do
   magazynu SUROWY `contentHtml`. Blok z `<script>` i `<a href>` zapisał się bez protestu.
   Do Allegro i tak poszłaby treść czysta (sekcję buduje `buildBlockSection`), ale w magazynie
   i w podglądzie na żywo siedziałby niedozwolony HTML. Naprawa: zapis przechodzi przez
   `normalizeDescriptionHtml`, jak w edytorze wizualnym opisów.
2. ⚠️ **Fałszywy alarm kodowania.** Polskie znaki wracały jako `U+FFFD` — to konsola Windows
   wysyłała cp1250 w `curl`, nie aplikacja. Klient wysyłający jawny UTF-8: round-trip czysty.
   **Do testów tych tras używaj klienta sterującego kodowaniem**, nie `curl` z konsoli.

### Czego NIE dało się sprawdzić lokalnie
`apiBase` jest zaszyty w `getAllegroConfig` (bez zmiennej środowiskowej), a atrapa konta
zwraca `invalid_token` już na `GET` oferty — więc **realne dodanie i wycofanie bloku na
ofercie nie zostało wykonane**. Sprawdzono natomiast, że żądanie do Allegro FAKTYCZNIE
wychodzi (błąd tokenu w raporcie per oferta), a cała logika decyzyjna ma pokrycie w 131 testach.

---

## Etapy 3–6 — Silnik wsadowy i UI ✅ ZAKOŃCZONE (2026-09-15)

Zrealizowane razem, bo w tej architekturze silnik wsadowy JEST częścią klienta
(brak kolejki — `CONTEXT.md` 2.2), więc rozdzielanie ich na osobne wdrożenia nie miałoby sensu.

- [x] Wpis **07 „Dodatkowe akapity"** w `components/main-tabs.tsx` (ikona `BetweenHorizontalStart`)
- [x] `components/offer-blocks.tsx` — biblioteka, kreator zastosowania, widok zastosowań, raport
- [x] `components/block-editor.tsx` — edytor z podglądem na żywo
- [x] `lib/export-blocks.ts` — eksport raportu do CSV (średnik + BOM) i XLSX
- [x] Paczkowanie klientem po 10, pasek postępu, **„Przerwij"** (`AbortController`)
- [x] Retry 3× z wykładniczym backoffem dla 429/5xx/timeout; **zero retry dla 4xx**
- [x] **Odmowa wstępna zatrzymuje przebieg** z JEDNĄ przyczyną (patrz niżej)
- [x] Dialog z **wpisaniem liczby ofert** powyżej 25
- [x] „Wycofaj wszędzie" + „Usuń wpis z ewidencji" dla `ORPHANED`/`MANUAL_REVIEW`
- [x] `expires_at`: pieczątka **„do wycofania"** po minięciu daty (Etap 6 — BEZ crona, D-9)
- [x] `app/login/page.tsx`: spis narzędzi 6 → **7**

### Dwie rzeczy, które wyszły dopiero w przeglądarce
1. **Odmiana polska.** `plOffers` daje MIANOWNIK, więc przycisk mówił „Dodaj blok do 3 **oferty**".
   Dopisane lokalne `plOffersGen` (dopełniacz: „do 3 ofert") i `plOffersLoc` (miejscownik:
   „aktywny w 3 ofertach"). **Nie używaj samego `plOffers` po przyimkach „do", „z", „w".**
2. **Odmowa wstępna rozsmarowana po ofertach.** Blok `IMAGE_TEXT` bez zdjęcia dawał 400, a klient
   raportował to jako N osobnych błędów — „12 błędów" zamiast jednej przyczyny. Teraz
   `NonRetryableError` **zatrzymuje cały przebieg**, pokazuje powód RAZ w banerze, a oferty,
   których nie tknięto, wracają jako **„nie podjęto próby"** — nigdy nie znikają z rozliczenia.

### Jak to sprawdzono w przeglądarce (izolacja od produkcji)
| Sprawdzenie | Wynik |
|---|---|
| Liczba zakładek w szynie | **7**, ostatnia „07 Dodatkowe akapity" |
| Biblioteka z dwoma blokami | pieczątki typu, pozycji i daty wygaśnięcia poprawne |
| Licznik ofert: 1 / 3 / 5 | „do 1 oferty" / „do 3 ofert" / „do 5 ofert" |
| 520 ID przy pułapie 500 | „500 ofert w tym przebiegu", ostrzeżenie o 20 pozostałych, **pole nadal ma 520 linii** |
| „Sprawdź bez zapisywania" | ciało żądania `dryRun: true` |
| „Dodaj blok" po dialogu | ciało żądania `dryRun: false` |
| Dialog przy 2 ofertach | bez pola potwierdzenia (poniżej progu 25) |
| Dialog przy 30 ofertach | przycisk zablokowany do wpisania **dokładnie** „30" |
| Raport Z DANYMI | kafle liczbowe, pieczątki per oferta, eksport CSV/XLSX |
| Edytor bloku | pola, licznik „54 / 30000 znaków", podgląd w układzie Allegro |
| 375 px | `scrollWidth == clientWidth`, **zero elementów wystających** |
| Konsola | zero błędów Reacta (400-tki to celowe testy odmowy) |

---

## Pytania zamknięte
Q1–Q8 rozstrzygnięte 2026-09-15 — zapis w `DECISIONS.md` (D-13 pułapy, D-12 edycja bloku,
D-9 kotwica tekstowa, D-14 limit sekcji, D-15 oryginał zdjęcia).

## Pytania OTWARTE
- **D-14**: maksymalna liczba sekcji w opisie Allegro. Do sprawdzenia w dokumentacji.
  Do tego czasu `describeDescriptionSize` ostrzega powyżej 20 i NIE blokuje, a odmowę
  Allegro raportujemy jako błąd oferty z jego własnym komunikatem.
