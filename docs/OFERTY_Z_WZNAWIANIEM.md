# Oferty z wznawianiem (zakładka 10)

Stan: **WDROŻONE 2026-11-02** — `29198f7` = `dpl_B5MqDKTuLMgpVGBcNAupsfUgnXEy`. Pierwszy przebieg na żywych kontach: §5.
Zasady stałe zakładki: `docs/ZAKLADKI.md` (punkt 10).

## 1. Zlecenie (2026-11-02, skrót wklejonej treści)
Osobna sekcja w menu: na **wszystkich zalogowanych kontach** znaleźć oferty z opcją „Wznawianie oferty: po
zakończeniu wystaw ponownie ofertę z pełną liczbą sztuk”. **Tylko odczyt.**
1. Ustalić pole w API i to, czy `/sale/offers` je zwraca / filtruje (pokazać przed implementacją).
2. „Szukaj” po wszystkich kontach; gdy potrzeba szczegółów każdej oferty — w tle, z limitem równoległości, obsługą
   limitów Allegro, postępem, bez blokowania przeglądarki; wykorzystać istniejący indeks, jeśli jest.
3. Tabela: merchant (konto), ID oferty z linkiem, tytuł, liczba sztuk, status.
4. Sortowanie po merchancie, filtr „tylko konto X”, licznik ofert przy każdym merchancie.
5. Wygasły token / błąd konta — pokazać przy koncie, szukać dalej na pozostałych.
Test: przebieg na wszystkich kontach, ręczne potwierdzenie 2–3 ofert z listy i jednej spoza. Bez funkcji
niezamówionych (np. masowego wyłączania); propozycje na końcu.

## 2. Ustalenia API (2026-11-02)
- Pole: **`publication.republish`** (boolean) w `PublicationRequest` — `POST`/`PATCH /sale/product-offers` i odpowiedź
  `GET /sale/product-offers/{id}`. Opis ze specyfikacji OpenAPI (`developer.allegro.pl/swagger.yaml`):
  „Whether to republish an offer after ending”: `BUY_NOW` — wznawiane **z początkową liczbą sztuk, niezależnie od
  sprzedaży** (= opcja z panelu); `AUCTION` — tylko gdy aukcja nie skończyła się zakupem; `ADVERTISEMENT` — do
  ręcznego zakończenia. Wariantu „z niesprzedanymi” w REST API nie ma.
- `GET /sale/offers` (23 parametry filtra) pola **nie zwraca i nie filtruje** po nim → potrzebny pełny odczyt każdej
  oferty (ok. 62 tys. żądań na 4 kontach).
- Decyzja użytkownika: **A — rozszerzyć indeks z zakładki 09** (zamiast osobnego skanu przy każdym „Szukaj”).

## 3. Jak działa
- Indeks 09 (`lib/ean-index.ts`): rekord i wiersz mają `rp` = `publication.republish` (`true`/`false`; `null`, gdy
  Allegro nie podało pola). Wiersze zapisane przed zmianą nie mają `rp` = „niesprawdzone”. Wersja indeksu
  (`EAN_INDEX_VERSION`) celowo NIE podbita — podbicie zeruje stan (licznik `count`, wersje kubełków) przy starych
  kubełkach, a 09 działa dalej bez przebudowy.
- Dosprawdzanie: `syncAccountStep(…, { checkRepublish: true })` dopisuje do kolejki wiersze bez `rp`
  (`pickUncheckedRepublish`). Przeglądarka wysyła flagę tylko w pierwszym kroku konta. Stare wiersze mają odcisk `h`
  policzony bez `rp`, więc ponowny odczyt zawsze je zapisuje. Zmiany wznawiania później: zdarzenie `OFFER_CHANGED`
  (przyrost 09) i rolowane odświeżanie (rekordy > 7 dni).
- `GET /api/republish/search` (`lib/republish-search.ts`), osobno dla każdego konta:
  1. wiersze z `rp === true` (magazyn),
  2. `GET /sale/offers?limit=1` ze statusami indeksu: liczba ofert konta + sprawdzenie tokenu,
  3. tytuł, status i `stock.available` na żywo (`offer.id` po 50, 3 naraz, budżet 40 s). Czego nie zdąży albo gdy
     odczyt padnie, pokazuje z indeksu („z indeksu”, liczba sztuk „—”).
  Log `[republish] szukaj` (znalezione, w indeksie, niesprawdzone, bez pola, na Allegro, z indeksu, błąd per konto).
- UI (`components/republish-offers.tsx`): „Szukaj” → wynik z indeksu od razu. Konta z niesprawdzonymi wierszami albo
  bez zbudowanego indeksu są dosprawdzane w tle pętlą `POST /api/ean-index/sync`; wynik odświeża się po każdym koncie,
  pętla przeżywa zmianę zakładki, jest „Przerwij dosprawdzanie”. Tabela kont: liczba ofert z wznawianiem, sprawdzone /
  w indeksie, uwagi i błąd przy koncie. Filtr kont z licznikami, sortowanie po koncie (w obrębie konta po ID),
  100 wierszy na stronę.
- Zakres: oferty aktywne, aktywowane i szkice — **bez zakończonych** (tak działa indeks 09).

## 4. Testy (2026-11-02)
- `tests/republish-offers.test.js` (czyste, 28) i `tests/republish-search.test.js` (atrapa, 6): pole w rekordzie,
  dosprawdzanie tylko starych wierszy, zero dodatkowych odczytów, gdy wszystko sprawdzone, zdarzenie `OFFER_CHANGED`,
  błąd 401 przy jednym koncie i wynik z pozostałych, brak czasu na odczyt na żywo, zero zapisów do Allegro.
- Przeglądarka w izolacji (atrapa: 3 konta, 710 ofert, jedno konto z unieważnionym tokenem): budowa od zera → 44 + 27
  ofert = dokładnie oferty atrapy z `republish: true` poza zakończonymi; oferta kontrolna bez wznawiania (14000001)
  nieobecna; błąd tokenu przy koncie; sortowanie, filtr, liczniki, link `allegro.pl/oferta/{id}`; po usunięciu `rp`
  z 395 wierszy „Szukaj” dosprawdził dokładnie 395 i wynik wrócił do 44; 375 px bez przewijania strony w poziomie.

## 5. Na żywym koncie
- Pierwsze „Szukaj” (przed 04.11, logi już niedostępne) dosprawdziło stare wiersze. Ponowne „Szukaj” 04.11 08:06 UTC,
  log `[republish] szukaj` (6,2 s, bez kroków `[ean-index] krok` — nic do dosprawdzenia):

  | Konto | Z wznawianiem | W indeksie | Na Allegro | Niesprawdzone | Bez pola | Z indeksu | Błąd |
  |---|---|---|---|---|---|---|---|
  | TagoMago | 4546 | 20 340 | 20 608 | 0 | 0 | 0 | — |
  | DrogeriaPrymulka | 2068 | 18 485 | 18 519 | 0 | 0 | 0 | — |
  | SMA-Kenvue | 5 | 174 | 174 | 0 | 0 | 0 | — |
  | Perfumeria | 555 | 20 074 | 20 182 | 0 | 0 | 0 | — |

  Razem 7174 oferty; tytuł, status i liczba sztuk dla wszystkich odczytane na żywo. 410 ofert z Allegro nie ma jeszcze
  w indeksie (nowe od ostatniej synchronizacji 09) — zakładka pokazuje to w uwagach konta.
- DO ZROBIENIA (użytkownik) — ręcznie w panelu Allegro: 2–3 oferty z listy mają „wystaw ponownie z pełną liczbą sztuk”, jedna spoza listy — nie.
- Jeśli są aukcje (`AUCTION`): `republish: true` znaczy tam co innego (wznowienie tylko bez zakupu) — w razie potrzeby
  dodać typ oferty do wiersza i kolumnę/filtr.
- Propozycja odłożona 04.11 („Nie teraz”): „Szukaj” mógłby dociągać do indeksu oferty, których w nim jeszcze nie ma
  (04.11: 410 na 4 kontach) — tani przegląd listy (`diffListing`) + odczyt tylko nowych.
