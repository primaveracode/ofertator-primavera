# PROGRESS.md — Dodatkowe akapity

Checklista odporna na `/clear`. **Kontynuuj od pierwszego niezakończonego punktu.**
Statusy: `[x]` zrobione · `[~]` w toku · `[ ]` nietknięte · `[!]` zablokowane (czeka na decyzję)

Ostatnia aktualizacja: **2026-09-15** (koniec Etapu 2)

---

## 🔜 NASTĘPNY KROK
**Etap 3 — silnik wsadowy.** Trasy `apply`/`remove` obsługują już po 10 ofert na żądanie
z budżetem czasu; brakuje warstwy, która dzieli 500 ofert na paczki, zlicza wynik w `BlockJob`,
ponawia błędy przejściowe i eksportuje raport. Dopiero po niej ma sens UI.

⚠️ **Zanim ruszysz dalej — jedna rzecz do rozstrzygnięcia w dokumentacji Allegro (D-14):**
maksymalna liczba sekcji w opisie. Dziś tylko OSTRZEGAMY powyżej 20.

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

## Etap 3 — Silnik wsadowy `[ ]`
- [ ] Paczkowanie klientem (10/żądanie), budżet czasu 250 s pod `maxDuration = 300`
- [ ] Retry 3× z wykładniczym backoffem dla 429/5xx/timeout; **zero retry dla 4xx**
- [ ] Raport joba + eksport CSV (`lib/export-blocks.ts`) + „Ponów tylko nieudane"
- [ ] `COMPLETED_WITH_ERRORS`, gdy cokolwiek padło
- [ ] **D-14: potwierdzić limit sekcji w dokumentacji Allegro** i zamienić ostrzeżenie na bramkę

## Etap 4 — UI: zakładka i edytor `[ ]`
- [ ] Wpis 07 w `components/main-tabs.tsx`
- [ ] Lista bloków: miniatura, typ, pozycja, „aktywny w N ofertach", data wygaśnięcia,
      akcje `Zastosuj` / `Wycofaj wszędzie` / `Edytuj` / `Archiwizuj`
- [ ] Edytor z live preview (zdjęcie lewo / tekst prawo — jak renderuje Allegro),
      licznik znaków, pasek formatowania ograniczony do `ALLOWED_TAGS`
- [ ] Ostrzeżenie o rozjeździe treści (D-12)

## Etap 5 — UI: kreator, zastosowania, wycofywanie `[ ]`
- [ ] Kreator 4 kroków: oferty → pozycja → podgląd + dry-run → uruchomienie
- [ ] Widok zastosowań z filtrem po statusie; `ORPHANED`/`MANUAL_REVIEW` wyróżnione
- [ ] „Wycofaj wszędzie" + dialog z **wpisaniem liczby ofert** powyżej 25
- [ ] Ręczny ratunek pojedynczej oferty z kopii — z wyraźnym ostrzeżeniem o utracie
      późniejszych zmian

## Etap 6 — `expires_at` `[ ]`
- [ ] Pieczątka „do wycofania" po minięciu daty + skrót do „Wycofaj wszędzie" (D-9/Q6)
- [ ] ⛔ BEZ crona — `middleware.ts` zwraca 401 bez sesji i jest nietykalny

---

## Pytania zamknięte
Q1–Q8 rozstrzygnięte 2026-09-15 — zapis w `DECISIONS.md` (D-13 pułapy, D-12 edycja bloku,
D-9 kotwica tekstowa, D-14 limit sekcji, D-15 oryginał zdjęcia).

## Pytania OTWARTE
- **D-14**: maksymalna liczba sekcji w opisie Allegro. Do sprawdzenia w dokumentacji
  w Etapie 3. Do tego czasu ostrzegamy, nie blokujemy.
