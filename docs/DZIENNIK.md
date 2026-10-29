# Dziennik sesji — Ofertator Primavera

Najnowsze na górze. Wpis = data, co zrobiono, co ustalono, co zostało. Stan bieżący trzyma `CLAUDE.md`
(sekcja 2), wdrożenia — `docs/WDROZENIA.md`. Historia sprzed 28.10 (bloki sesji 12.08–27.10, incydenty,
pomiary, uzasadnienia decyzji) jest w `docs/archiwum/claude-md-2026-10-28.md`.

## 2026-10-29 — Duplikaty: limit zapytań Allegro przy skanie
- Zgłoszenie: skan 584 ofert → „The maximum number of queries per application has been exceeded”. Logi: skan całego konta
  11:45–11:46 (10 porcji w minutę) i kolejne skany 11:52–11:53, wszystkie trasy 200 (błąd per oferta).
- Limity (dokumentacja Allegro): 9000/min na Client ID, po przekroczeniu blokada na minutę; `GET /sale/product-offers/{id}`
  3500/min na konto (allegro-api #9983). Skan miał ~30 odczytów naraz, ponowienia 429 czekały łącznie ~6 s.
- Naprawa (wariant A): 6 odczytów naraz, porcje po kolei; po 429 porcja przerywana i zwracana jako `rate_limited`;
  przeglądarka ponawia po 60 s (do 3 rund); przycisk „Pobierz ponownie nieudane”. Testy: `dedup-end` 2I, UI 22/22.
- Wdrożone: `c448c97` = `dpl_4w8EJBqytoYu1rTn7GgciuiEVL3W` (build, alias, `/` 307, `/login` 200).

## 2026-10-29 — mniej kontekstu na sesję
- `CLAUDE.md` 19 997 → 15 436 znaków: zasady zakładek → `docs/ZAKLADKI.md`, izolacja i Playwright → `docs/TESTY_UI.md`,
  przepis B i logi → `docs/WDROZENIA.md` (usunięte linie sprawdzone skryptem: dosłownie albo rozbudowane w nowym miejscu).
- Dopisane do `CLAUDE.md`: odpowiedzi zwięzłe (prośba użytkownika), polecenia grupowe Allegro (≤ 1000, jedna `modification.value`,
  `/parts`), pytanie o system przy zmianach wizualnych. Poprawka: izolacja wymaga atrapy `ALLEGRO_CLIENT_*` (bez niej `configured: false`).
- Pamięć agenta: 7 notatek (dublowały `CLAUDE.md`, część nieaktualna) usunięte po zapisaniu bajt w bajt w
  `docs/archiwum/pamiec-2026-10-29.md`; `MEMORY.md` = wskaźnik. Test UI Duplikatów → `scripts/dedup/ui-test.js`.
- Nie zrobione (decyzja użytkownika): wyłączenie wtyczek Vercel i Antigravity (`/plugin`).

## 2026-10-29 — Duplikaty: inny tytuł = czysty duplikat, zamykanie bez paczek (D-29)
- Prośba: grupy z tym samym EAN-em i tylko inaczej napisanym tytułem (bez „+ krem”, „gratis”) mają być czystymi
  duplikatami; wyłączyć paczkowanie zamykania; dopilnować, by oferty faktycznie się wyłączały.
- Decyzje użytkownika (pytania A/B/C): weryfikacja tylko przy zestawie i sprzecznym wariancie; jedno żądanie do 200;
  dłuższe sprawdzanie + przycisk „Zakończ ponownie” (bez automatycznego ponawiania END). Pełny opis: `docs/dedup/DECISIONS.md` D-29.
- Logi produkcji 29.10 10:24–10:25: dwa `POST /api/dedup/end` → 200, bez `[dedup] ROZBIEŻNOŚĆ`; co pokazał raport —
  nieznane (użytkownik nie patrzył). Stąd linia podsumowania `[dedup] END konto …` w logach od tej zmiany.
- Znalezione przy okazji: przywracanie miało limit 20 — po zamknięciu > 20 ofert „Przywróć zakończone” by odmówiło (naprawione: 200).
- Słownik zestawów nie łapał „… 100 ml + krem” bez gramatury (chronił to tylko próg tytułów) — doszedł sygnał „+ słowo” w tytule.
- Testy: `dedup-logic` 200, `dedup-end` 39, `dedup-regression` (migawka odświeżona), UI w izolacji 17/17.
- `next dev` generuje w repo `AGENTS.md` (reguły Next dla agentów) — usunięty po teście; wróci przy kolejnym `next dev`.
- Wdrożone za zgodą: `f15d272` = `dpl_6aDGv5HeLFbWHz6Jf75QjzPgKPnz` (build, alias, `/` 307, `/login` 200). Zostaje: pierwszy realny przebieg i logi.

## 2026-10-29 — odchudzenie CLAUDE.md
- `CLAUDE.md` przepisany na zwięzłą instrukcję pracy z indeksem do `docs/` (było ok. 268 tys. znaków).
- Oryginał bez zmian: `docs/archiwum/claude-md-2026-10-28.md`. Lista wdrożeń przeniesiona do `docs/WDROZENIA.md`.

## 2026-10-28 — wklejanie zdjęć i wyszukiwanie zdjęć produktu (zbadane, NIE robione)
Prośba: w 09 wklejanie zrzutów z Wycinania (Win+Shift+S) i „podpięcie Google Search” do szukania packshotów na białym
tle (zespół przysyła zdjęcie z telefonu, jak produkt ma wyglądać). Użytkownik najpierw: „wdrażaj tylko wklejanie”,
potem: „Nic nie rób”. Kod nietknięty. Ustalenia (źródła zweryfikowane 28.10):
- Google Custom Search JSON API: zamknięte dla nowych klientów, wyłączenie 2027-01-01. Następca (Vertex AI Search / Agent
  Search) szuka tylko na wskazanych domenach. Bing Search APIs wyłączone 2025-08-11. Google Lens nie ma oficjalnego API.
- Zostają firmy pośredniczące (SerpApi, Serper, DataForSEO: ok. 0,0006–0,02 $ / wyszukiwanie, darmowe limity) — działają
  wbrew regulaminowi Google (spory sądowe w toku). Cloud Vision Web Detection: 1000 jednostek/mies. za darmo.
- Prawa: pomoc Allegro zabrania kopiowania zdjęć z katalogów, stron i od innych sprzedawców bez pisemnej zgody. Najbezpieczniejsze
  źródło to karta produktu Allegro (`GET /sale/products?phrase=EAN&mode=GTIN`, już używane w 08, ścieżka C).
- Rekomendacja (A): wklejanie + zdjęcia z karty produktu w kroku 3 + przycisk otwierający Google Grafika z EAN-em (człowiek
  wybiera, kopiuje, wkleja). Koszt 0 zł.
- Plan wklejania (gdyby wróciło): `paste` na dokumencie, `clipboardData.files` (bez uprawnień); ignoruj, gdy cel to pole
  tekstowe z tekstem w schowku; nazwa `wklejone-<czas>.png`; dalej przez istniejące `addFiles` w
  `components/ean-photo-editor.tsx` (przez ref; hooki nad wczesnym `return`). Wycinki < 500 px zablokuje `checkUploadFile`.
  „Kopiuj obraz” w Teams bywa HTML-em z obrazem base64. HEIC przeglądarki (poza Safari) nie odczytają.
- Do sprawdzenia: wg wiadomości Allegro walidacja `trustedContent` (blokada zdjęć kartą produktu) była wstrzymana od
  1.10.2025 — zakładka 09 może blokować surowiej, niż Allegro dziś wymaga.

## 2026-10-27/28 — Ofertator 2.0 i „AKTUALIZACJE”
- Nowy wygląd „Framed sheet” wdrożony 27.10; 28.10 napis przycisku „AKTUALIZACJE” znów wersalikami (tylko CSS).
- Niesprawdzone: widoki raportów z prawdziwymi danymi w 04/06/08/09 w nowym wyglądzie.
