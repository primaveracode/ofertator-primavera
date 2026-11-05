# Audyt duplikatów ofert — przyczyny, strażnik, checker na żywo, sprzątanie

Zlecenie z 2026-11-03 (etapy 0–5). Każdy etap kończy się pokazaniem wyników; żadna oferta nie jest
kończona ani zmieniana bez akceptacji użytkownika.

Stan: **Etap 0 przyjęty 2026-11-03.** Etap 1 zakończony 04.11. Etap 4 wdrożony 04.11 (Perfumeria posprzątana 05.11). Etap 3 (checker) wdrożony 05.11. Etapy 2 i 5 czekają.
Odpowiedzi na 0.5 (2026-11-03): 1 — **tak**, oferty są wystawiane także poza ofertatorem: **własny program zrobiony
przez IT** (kodu nie widzimy — do ustalenia z IT: czy ustawia sygnaturę `external.id`, czy ponawia POST po
timeoucie / 5xx, czy obsługuje 202, czy sprawdza istniejące oferty przed wystawieniem);
Sposób zbierania danych do 1b: **A** — raport „duble na wszystkich kontach” w 06 (tylko odczyt).
2 — **tak**, wszystkie konta to jedna firma, więc limit Allegro „2 oferty w podkategorii” obejmuje nasze konta
wspólnie i ostrzeżenie z D2 ma realne znaczenie.

Legenda: ✅ sprawdzone w kodzie · 📗 sprawdzone w dokumentacji / pomocy Allegro · ❓ niesprawdzone.

---

## Etap 0. Definicja duplikatu

### 0.1 Co mówi Allegro (📗, stan na 2026-11-03)

Źródło główne: pomoc Allegro „W jakich sytuacjach oferta może zostać usunięta”
(<https://help.allegro.com/pl/sell/a/w-jakich-sytuacjach-oferta-moze-zostac-usunieta-lL5oexXxzSE>):

- W jednej **podkategorii** sprzedający może mieć najwyżej **dwie** oferty tego samego produktu w stanie
  **„Nowy”** — **niezależnie od liczby kont** (liczone na sprzedającego, nie na konto).
- Oferty są uznawane za powielone, gdy zgadzają się **jednocześnie**: produkt, z którym oferta jest
  połączona, parametry (w tym EAN) i miniatury.
- Zestaw produktów nie jest duplikatem pojedynczego produktu.
- Skutek: Allegro może zakończyć nadmiarowe oferty przed czasem; zostawia tę z większym
  zainteresowaniem (Smart!, promowanie, Allegro Ads, Super Cena, GMV); powiadamia mailem, kupującego
  z zakończonej oferty przekierowuje na aktywną, zwraca opłaty proporcjonalnie.

Uzupełnienie z DevPortalu:
- 2022-02-15 „Zakańczamy powielone oferty tego samego przedmiotu”
  (<https://developer.allegro.pl/news/zakanczamy-powielone-oferty-tego-samego-przedmiotu-WvGPmALEZCL>):
  limit 2 ofert od 8.02.2022; oferta zakończona jako duplikat ma w API `endedBy: "ADMIN"`
  (`GET /sale/offers/{id}`, `GET /sale/offer-events`) — to da się wykorzystać w Etapie 1b.
- 2023-10-16 „W wybranych kategoriach wystawisz maksymalnie 5 ofert tego samego produktu”
  (<https://developer.allegro.pl/news/w-wybranych-kategoriach-wystawisz-maksymalnie-5-ofert-tego-samego-produktu-ZMqZ29j0Gur>):
  w wybranych kategoriach najwyżej 5 aktywnych ofert powiązanych z jednym produktem (stan „Nowy”,
  bez zestawów); szósta publikacja jest odrzucana.
- Pełny tekst regulaminu (`allegro.pl/regulamin`) zwraca 403 — nie obchodzone. Przeszukane dwa
  oficjalne PDF-y regulaminu z `assets.allegrostatic.com`: przepisu o limicie w treści głównej nie
  znalazłem (wg moderatora Allegro jest w pkt 5.4 i załączniku 10) — opieram się na stronie pomocy.

**Wniosek ważny dla nas:** dla Allegro dwie nasze oferty tego samego EAN-u na **różnych kontach** tej samej
firmy liczą się do wspólnego limitu. U nas to celowe (nie dubel) — ale od **trzeciej** takiej oferty
w tej samej podkategorii (stan „Nowy”) Allegro może zakończyć nadmiar. Patrz decyzja D2.

### 0.2 Jak definiuje to dziś zakładka 06 (✅ `lib/dedup-detect.ts`)

- Grupa = ≥ 2 oferty **jednego konta**, status ACTIVE/ACTIVATING (brak statusu nie wyklucza), ten sam
  poprawny EAN (GTIN-8/12/13/14, cyfra kontrolna, klucz GTIN-14). Tytuł, cena, zdjęcia i kategoria NIE
  grupują.
- `DO_WERYFIKACJI` tylko przy zestawie / gratisie / „+ słowo”, sprzecznym wariancie w tytułach
  i ofercie z kilkoma EAN-ami; reszta = `DUPLIKAT` (D-29).
- Oferta bez poprawnego EAN-u jest **pomijana** (z uzasadnieniem).
- Skan ręczny, jedno konto, wynik tylko w przeglądarce.

Fałszywe alarmy (06 może podpowiedzieć zamknięcie oferty, która nie jest dublem):
1. ✅ Wariant porównywany jako zbiór tokenów: „SPF 30 50 ml” vs „SPF 50 50 ml” = `DUPLIKAT`
   (`findVariantDifferences`; potwierdzone 30.10).
2. ✅ EAN z samych zer przechodzi walidację (`gtinChecksumValid`) — może zgrupować różne produkty.
3. ✅ Zestawy nierozpoznane: „100ml+krem” (bez spacji), „2-pack”, „duo”, „& balsam”, „z kosmetyczką”,
   „coffret”, „giftset”, „kpl” — zestaw wygląda jak czysty duplikat pojedynczego produktu.
4. ✅ Kilka produktów w `productSet` nie daje „niejednoznaczny” (`lib/dedup-fetch.ts` liczy
   `eanValueCount` tylko z wybranego kandydata).

Nadmierna ostrożność (niegroźne, ale szum):
5. ✅ Sygnał „kilka EAN-ów w opisie” działa także przy `scanDescription: false`
   (`detectSetSignals`, linia ~687), a własny kod zapisany w opisie jako UPC-12 zamiast EAN-13 liczy
   się jako „inny EAN” (`lib/dedup-fetch.ts:134` porównuje surowe cyfry, nie GTIN-14).

Pominięcia (dubel istnieje, 06 go nie pokaże):
6. ✅ Oferty bez poprawnego EAN-u — brak zapasowego klucza (karta produktu, sygnatura, miniatura).
7. ✅ Brak wykrywania ciągłego: tylko ręczny skan jednego konta, bez historii „nowych dubli”.
8. ❓ Zgłoszone 30.10 przez agenta, jeszcze niesprawdzone: ten sam ID dwa razy na wejściu, podpowiedź
   zachowująca ofertę bez statusu / ACTIVATING, fałszywe zestawy („X 50”, „opakowanie”, „Paleta”),
   `allowWholeGroup` bez resetu w UI (`docs/DZIENNIK.md`, 30.10). Sprawdzę w Etapie 1.

### 0.3 Proponowana definicja

**Klucze produktu oferty** (z indeksu 09 / pełnej oferty):
- **EAN** — poprawny GTIN (8/12/13/14, cyfra kontrolna), klucz GTIN-14; **nie** same zera; oferta
  z kilkoma różnymi EAN-ami = „niejednoznaczna”.
- **Karta produktu** — `productSet[].product.id`, gdy oferta ma dokładnie jeden produkt.
- **Sygnatura** — `external.id` bez wielkości liter i odstępów, min. 3 znaki.
- **Miniatura** — identyfikator pliku pierwszego zdjęcia (`imageId`, bez wariantu rozmiaru).

**Oferta żywa** = ACTIVE lub ACTIVATING (brak statusu = traktuj jak żywą, jak dziś w 06).

**Dubel twardy** — wszystkie warunki naraz:
- to samo konto, obie oferty żywe,
- ten sam EAN,
- żadna z ofert nie jest zestawem (słownik 06 po poprawkach z 0.2 pkt 3) ani „niejednoznaczna”,
- tytuły nie mają sprzecznego wariantu (pojemność/odcień/liczba sztuk; po poprawce z 0.2 pkt 1).
→ Odpowiada dzisiejszemu `DUPLIKAT` z 06. Strażnik (Etap 2) blokuje wystawienie, checker (Etap 3)
dopisuje do „Nowe duble”, sprzątanie (Etap 4) może podpowiedzieć ofertę do zakończenia.

**Dubel prawdopodobny** — to samo konto, obie oferty żywe, nie twardy, i co najmniej jedno:
- (a) ten sam EAN, ale jest zestaw / sprzeczny wariant / „niejednoznaczna” (dzisiejsze `DO_WERYFIKACJI`),
- (b) brak EAN-u u co najmniej jednej z ofert i ta sama karta produktu albo ta sama sygnatura,
- (c) brak EAN-u u obu, ta sama miniatura (ten sam plik) i podobny tytuł (≥ 0,90, miara z 06).
- Nigdy: dwie oferty z RÓŻNYMI poprawnymi EAN-ami (inny odcień potrafi dzielić kartę i sygnaturę).
→ Wymaga oceny człowieka: strażnik tylko ostrzega (nie blokuje), checker pokazuje osobno,
sprzątanie nigdy nie podpowiada zakończenia automatycznie.

**Nie jest dublem:**
- ten sam EAN na różnych kontach (decyzja biznesowa) — ale patrz D2,
- zestaw vs pojedynczy produkt, warianty z różnymi EAN-ami,
- oferta zakończona (ENDED) albo szkic (INACTIVE) obok żywej — to nie dubel, ale strażnik pokaże ją
  z propozycją „wznów / uzupełnij istniejącą zamiast tworzyć nową”.

**Świadomie różnice wobec Allegro:** liczymy na konto i surowiej (Allegro dopuszcza 2 oferty
w podkategorii, my traktujemy już drugą jako dubel); nie wymagamy tej samej podkategorii ani tej samej
miniatury dla dubla twardego (ten sam EAN wystarcza — jak dziś w 06).

### 0.4 Decyzje do podjęcia

- **D1. Definicja z 0.3** — A: przyjąć (rekomendacja) · B: przyjąć ze zmianami · C: inna.
- **D2. Ten sam EAN na różnych kontach** — A: nie dubel, ale osobna informacja „ryzyko limitu Allegro”,
  gdy ≥ 3 nasze żywe oferty tego samego EAN-u na różnych kontach (Allegro liczy limit na sprzedającego,
  bez sprawdzania podkategorii — indeks jej nie ma) (rekomendacja) · B: całkowicie pomijać ·
  C: liczyć jak dubel.
- **D3. Zdjęcia w dublu prawdopodobnym** — A: dokładnie ten sam plik miniatury z indeksu (koszt 0,
  natychmiast) (rekomendacja) · B: A + perceptual hash miniatur `s80` (pobranie ~62 tys. małych plików,
  obliczenia na serwerze, wyłapie to samo zdjęcie wgrane ponownie).

### 0.5 Pytania (nie do ustalenia z kodu)

1. Czy zespół wystawia oferty także poza ofertatorem (panel Allegro, BaseLinker/Base, Sellasist,
   inne integratory, import z pliku)? Jeśli tak — jakimi narzędziami i na których kontach.
2. Czy wszystkie podłączone konta należą do jednej firmy (jeden NIP)? Od tego zależy, czy limit Allegro
   „niezależnie od liczby kont” obejmuje nasze konta wspólnie (D2).

### 0.6 Uwagi na kolejne etapy (wstępne — rozwinięte w Etapie 1a niżej)

- ✅ Jedyne miejsce w kodzie, które tworzy ofertę: `copyOffer` (`lib/allegro.ts`, `POST /sale/product-offers`,
  zakładka 02). Brak importu, szablonów, masowego wystawiania i jobów tworzących oferty; zakładka 10
  tylko czyta. Klient HTTP nie ponawia POST po 5xx (tylko po 429). Szczegółowa analiza — Etap 1a.
- ❓ Checker „co kilka minut”: plan Vercel Hobby pozwala na cron raz na dobę (`vercel.json`). Pętla przy
  otwartej karcie (jak indeks 09, co 15 min) albo zewnętrzny wyzwalacz / wyższy plan — decyzja w Etapie 3.
- ❓ Sandbox Allegro nie jest skonfigurowany (jest tylko atrapa lokalna `ALLEGRO_API_BASE_OVERRIDE`) —
  testy Etapu 5 na atrapie; przed czymkolwiek na żywym koncie zapytam.

---

## Etap 1a. Ścieżki tworzenia ofert — audyt kodu (tylko odczyt, 2026-11-03)

### 1a.1 Mapa: co w ofertatorze może dać drugą żywą ofertę tego samego produktu

| Ścieżka | Plik / funkcja | Tworzy ofertę? |
|---|---|---|
| 02 Kopiowanie | `components/offer-copy.tsx` `run` → `POST /api/allegro/copy` → `copyOffers` → `copyOneOffer` (`lib/allegro.ts`, `POST /sale/product-offers`) + zbiorcze `ACTIVATE` | ✅ **TAK — jedyne miejsce** |
| 03 Wyłączanie „Przywróć” | `/api/allegro/publication` (`ACTIVATE`) | nie tworzy, ale **wskrzesza** zakończoną ofertę |
| 06 „Przywróć zakończone” | `/api/dedup/restore` (`ACTIVATE`) | jw. |
| 01, 04, 05, 07, 08, 09 | tylko `PATCH` istniejących ofert | nie |
| 10, indeks 09, cron `/api/cron/ean-index` | tylko odczyt | nie |
| import, szablony, masowe wystawianie, joby | — | **nie istnieją** |

Wznawianie: ofertator nie ma własnego (10 tylko czyta). Wznawianie Allegro (`publication.republish`, 📗: „Whether
to republish an offer after ending”, BUY_NOW z początkowym stanem) działa na ofercie ZAKOŃCZONEJ — samo nie daje
dwóch żywych ofert naraz. ❓ Czy wznowiona oferta zachowuje numer — rozstrzygnie 1b (daty `createdAt`).

### 1a.2 Ustalenia z dokumentacji Allegro (📗 `developer.allegro.pl/swagger.yaml`, 2026-11-03)

- `POST /sale/product-offers`: `201` (utworzona) albo **`202`** („accepted for processing, but the processing has
  not been completed”) z nagłówkami `Location` (zasób statusu) i `Retry-after`; ciało w obu przypadkach to ten
  sam schemat oferty. **Brak klucza idempotencji** — POST przyjmuje tylko `Accept-Language`.
- Status: `GET /sale/product-offers/{offerId}/operations/{operationId}` → `202` w toku (`PENDING` /
  `IN_PROGRESS` / `COMPLETED`), **`303`** po zakończeniu (`Location` = oferta).
- Pełna oferta ma **`createdAt`** i `updatedAt` — daty utworzenia do Etapu 1b są dostępne (1 odczyt na ofertę).
- `GET /sale/offer-events`: zdarzenia z **24 h**, tylko oferty ACTIVE/ACTIVATING; **nie ma zdarzenia „utworzono”**
  — nowa oferta pojawia się jako `OFFER_ACTIVATED` (szkic INACTIVE nie daje zdarzeń). Zgodne z §2.3
  `docs/EAN_PHOTO_UPDATE.md`.

### 1a.3 Błędy i luki (od najpoważniejszych)

Kryteria zlecenia: ponowienia, 202, idempotencja, podwójne kliknięcie / wiele kart, wyścigi, zgubione ID, wznawianie.

| # | Luka | Dowód (✅ kod) | Jak powstaje dubel |
|---|---|---|---|
| **B1** | **Brak strażnika przed utworzeniem.** Nic nie sprawdza, czy konto docelowe ma już ofertę z tym EAN-em / kartą / sygnaturą | `copyOneOffer` idzie od odczytu źródła prosto do `POST` | to samo źródło skopiowane drugi raz, dwa różne źródła z tym samym EAN-em, albo konto docelowe miało już własną ofertę (z panelu, z innego narzędzia) |
| **B2** | **„Pamięć skopiowanych” tylko w pamięci karty.** `copiedIds` to `useSessionState` (`lib/session-state.ts` — zmienna modułu) | `offer-copy.tsx:203` | F5, druga karta, drugi komputer, druga osoba → ta sama lista kopiuje się ponownie bez ostrzeżenia |
| **B3** | **5xx / brak odpowiedzi na POST raportowane jako zwykły błąd**, nie „stan nieznany” (łamie zasadę domu nr 3) | `copyOneOffer`: `!createRes.ok` → `status: "error"` z treścią błędu; wyjątek `fetch` → `copyOffers` → „Nieoczekiwany błąd kopiowania tej oferty.” | Allegro mogło ofertę utworzyć; „Ponów nieudane” (`retryFailed`) i zwykłe „Kopiuj” wyślą ją znowu |
| **B4** | **Zerwane połączenie przeglądarka ↔ serwer gubi wynik paczki** (do 10 ofert) | `offer-copy.tsx` `run`: `catch` → tylko toast „Błąd połączenia…”; wyniki paczki nie trafiają do raportu ani do `copiedIds` | utworzone oferty zostają „niewidoczne” i wracają w kolejnym „Kopiuj” |
| **B5** | **Odpowiedź nieczytelna (504 bramy) nie blokuje ponowienia.** Komunikat „NIE WIADOMO, czy oferta powstała” jest, ale ID nie są oznaczone, a `retryFailed` je obejmuje | `offer-copy.tsx` `run` (`!data`), `retryFailed` | jeden klik „Ponów nieudane” po timeoucie = dubel |
| **B6** | **`202` bez numeru oferty** → wynik `ok: true` bez `newOfferId` → nie trafia do `copiedIds`; statusu operacji nikt nie sprawdza | `copyOneOffer` (`created?.id`), `remember` w `run` | ❓ zależy, czy ciało 202 zawsze ma `id` (schemat ten sam co 201) — sprawdzić na atrapie i w logach |
| **B7** | **Brak blokady serwerowej** na parę (konto docelowe, oferta źródłowa / EAN) | brak `withLock`/`tryLock` w ścieżce kopiowania | dwie karty lub dwie osoby kopiujące to samo naraz |
| **B8** | **Podwójny klik w oknie potwierdzenia** — przycisk „Kopiuj” w dialogu nie jest blokowany przez `running` (tylko `runIds.length === 0`) | `offer-copy.tsx:1194` | ❓ szybki dwuklik może uruchomić `run` dwa razy równolegle — do odtworzenia w Etapie 5 |
| **B9** | **Brak dziennika utworzonych ofert.** Numer nowej oferty żyje tylko w odpowiedzi i stanie karty; logi Vercela trzymają ~1 h | brak zapisu w `lib/storage.ts` po `POST` | nie da się później ustalić, co powstało w ofertatorze (utrudnia 1b) ani odzyskać zgubionego ID |
| **B10** | **Wskrzeszanie bez sprawdzenia bliźniaka** — „Przywróć” w 03 i 06 aktywuje zakończoną ofertę, choć w międzyczasie mogła powstać nowa z tym EAN-em | `/api/allegro/publication`, `/api/dedup/restore` | stara + nowa oferta żywe naraz |

Co jest dobrze (✅): POST nie jest ponawiany po 5xx ani timeoucie (tylko po 429 — wtedy Allegro nic nie wykonało);
numery ID w żądaniu są odsiewane z powtórzeń; współbieżność 3 działa na różnych ofertach; wyjątek przy aktywacji
nie gubi numerów utworzonych ofert (pakiet P3b); przyciski na stronie są blokowane w trakcie przebiegu (`canCopy`
zawiera `!running`); żaden cron ani job nie tworzy ofert.

Dodatkowo: 02 celowo **nie kopiuje sygnatury** (`external` w `COPY_STRIP_FIELDS`). Skutek dla wykrywania: kopie nie
mają sygnatury — a to też ślad pochodzenia (oferta bez sygnatury, której tytuł i zdjęcia są na innym koncie
starsze = najpewniej kopia).

### 1a.4 Zakładka 06 — punkty sprawdzone teraz (uzupełnienie 0.2 pkt 8)

- ✅ **Fałszywe zestawy z wzorców ilości:** `\bopak\w*\b` łapie „opakowanie” (częste w opisach), `\bpalet\w*\b`
  — „paleta cieni” (jeden produkt), `\bx\s*\d+\b` — „X 50”. Skutek: twardy dubel spada do „do weryfikacji”
  (pominięcie, bez podpowiedzi zamknięcia) — kierunek bezpieczny, ale zaniża liczbę dubli.
- ✅ **Skan całego konta nie odsiewa powtórzonych numerów** między stronami listy (`loadAllActiveIds`, stronicowanie
  po `offset` na żywym koncie). Ta sama oferta dwa razy = fałszywa grupa „oferta sama ze sobą”; podpowiedź jej nie
  zaznaczy (remis), skutki dla END do sprawdzenia w Etapie 2.
- ✅ **Podpowiedź ignoruje status** — może zostawić ofertę ACTIVATING / bez statusu, a zakończyć aktywną
  (`suggestInGroup` porównuje tylko sprzedane → wizyty → obserwujący).
- ✅ **„Zgoda na całą grupę” nigdy się nie resetuje** (`allowWholeGroup`, `offer-duplicates.tsx:324`) — zostaje
  zaznaczona na kolejny przebieg.
- ✗ Obalone: ten sam ID dwa razy z pola tekstowego — pole odsiewa powtórzone linie (`uniqueNonEmptyLines`).

### 1a.5 Wnioski przed Etapem 1b

- Ofertator ma **jedną** ścieżkę tworzenia (02) i w niej kilka realnych dróg do dubla (B1–B5 pewne, B6/B8 do
  odtworzenia). Najsilniejsza strukturalnie: **B1 + B2** — ponowne skopiowanie tej samej listy w nowej sesji.
- Każda z tych dróg daje dubel na **koncie docelowym**, z kopią bez sygnatury, utworzoną sekundy–minuty
  (B3–B5, B8) albo godziny–dni (B1, B2) po pierwszej.
- Dubli spoza ofertatora kod nie wyjaśni — potrzebne dane (1b) i odpowiedź na pytanie 0.5.1.
- Dane produkcji są tylko w Upstash (lokalnie `UPSTASH_*` celowo puste) — 1b wymaga narzędzia w aplikacji.

---

## Etap 1b. Dowody z danych — narzędzie (wariant A, WDROŻONE 2026-11-03: `a950eb5` = `dpl_13fY7nnkyqwDFKRghQsqktVPWHki`)

Panel na górze zakładki 06: **„Duble na wszystkich kontach”**. Tylko odczyt.

| Element | Plik |
|---|---|
| Czysta logika (definicja z Etapu 0, grupowanie O(n), czas powstania, CSV) | `lib/dup-audit.ts`, testy `tests/dup-audit.test.js` (37) |
| Raport z magazynu indeksu 09 + świeży odczyt szczegółów ofert | `lib/dup-audit-server.ts` |
| `POST /api/dup-audit/report` (bez Allegro), `POST /api/dup-audit/details` (≤ 60 ofert, 6 naraz, 429 → reszta „nie podjęto próby”) | `app/api/dup-audit/*`, testy `tests/dup-audit-routes.test.js` (10, atrapa) |
| Panel | `components/dup-audit-panel.tsx` (wpięty w `components/offer-duplicates.tsx`) |

Zasady:
- Indeks 09 obejmuje ACTIVE / ACTIVATING / INACTIVE (bez ENDED) — żywe = ACTIVE, ACTIVATING, brak statusu.
- Zestaw rozpoznawany tylko z tytułu (indeks nie ma opisu); znane błędy słownika 06 (0.2, 1a.4) działają też tu —
  ich naprawa w Etapie 2. EAN z samych zer odrzucany już tutaj.
- Odpowiedź ≤ 4,5 MB: listy grup i „różnych kont” skracane jawnie (`groupsShown/groupsTotal`,
  `crossShown/crossTotal`, komunikat w UI); liczniki kont zawsze pełne.
- „Dociągnij daty”: `createdAt`, status i sygnatura z `GET /sale/product-offers/{id}`; po 429 przerwa 60 s (do 3 razy),
  oferta 404 = „brak w Allegro”, przerwanie i powrót do zakładki nie gubią postępu (stan sesji).
- Logi: `[dup-audit] raport` (liczniki per konto), `[dup-audit] szczegoly` (per porcja).

Sprawdzone: `npm test` (wszystkie), `tsc`, lint, czysty build; przeglądarka w izolacji (magazyn plikowy, atrapa
indeksu 3 kont, 666 ofert): liczniki zgodne z danymi (59 twardych, 43 prawdopodobne, 23 EAN-y ryzyka, konto bez indeksu
oznaczone), dociąganie dat na podstawionej trasie (4 żądania po ≤ 60, 18 × 404 oznaczone, przycisk „Daty dociągnięte”),
375 px bez przewijania w poziomie, konsola bez błędów. Znaleziony i naprawiony błąd: oferty 404 wracały do „do
dociągnięcia”. Skala: 68 tys. syntetycznych ofert — raport 0,4 s.

### Instrukcja (po wdrożeniu)
1. Zakładka 09: indeks zbudowany na wszystkich kontach (panel 06 pokaże „niezbudowany” przy brakach).
2. Zakładka 06 → „Policz duble” → liczby na konto.
3. „Dociągnij daty (N)” — 1 odczyt na ofertę z grup (przy ~6 tys. ofert ok. kilku minut, karta otwarta).
4. „Eksport CSV” → plik do analizy; zaraz potem logi `[dup-audit]` do raportu przyczyn (wynik → sekcja 1b.2 niżej).

### 1b.2 Wyniki z produkcji (pierwszy przebieg 2026-11-04 ok. 08:42, logi `[dup-audit]`)

Raport: 59 073 oferty w indeksie, 1,4 s, wszystkie 4 konta z gotowym indeksem, lista grup pełna (795 z 795).

| Konto | Żywe oferty | Grupy twarde | Oferty nadmiarowe | Grupy prawdopodobne |
|---|---|---|---|---|
| DrogeriaPrymulka | 18 344 | 180 | 198 | 69 |
| Perfumeria | 19 973 | 127 | 129 | 74 |
| SMA-Kenvue | 174 | 1 | 1 | 27 |
| TagoMago | 20 232 | 189 | 199 | 128 |
| **Razem** | **58 723** | **497** | **527** | **298** |

- Dubel twardy dotyczy ok. 0,9 % żywych ofert; nadmiarowe (do zakończenia po decyzji) — 527.
- **Ryzyko limitu Allegro: 17 667 EAN-ów** ma ≥ 3 żywe oferty na różnych kontach (liczba bez sprawdzania podkategorii
  i stanu „Nowy” — indeks ich nie ma). Wg pomocy Allegro limit to 2 oferty produktu w podkategorii na sprzedającego,
  niezależnie od kont — przy jednej firmie to skala, której Allegro może dotknąć. Do decyzji biznesowej (poza zakresem
  dubli w obrębie konta).
- Daty utworzenia: 1 725 ofert z grup odczytane w 31 porcjach (07:42:54–07:43:46), 0 błędów, 0 zniknętych, 0 × 429.
  Rozkład odstępów i sygnatur jest w panelu i w CSV — logi go nie zawierają (luka w logowaniu; dopisać linię
  podsumowania czasu przy kolejnej zmianie).

Analiza eksportu CSV (`duble-wszystkie-konta-2026-11-04.csv` u użytkownika, 1 725 wierszy, skrypt w scratchpadzie sesji):

**Najkrótszy odstęp między ofertami grupy**

| Odstęp | Twarde | Prawdopodobne |
|---|---|---|
| < 10 s | 6 | 8 |
| 10–60 s | 3 | 7 |
| 1–10 min | 8 | 17 |
| 10–60 min | 19 | 20 |
| 1–24 h | 16 | 30 |
| 1–7 dni | 46 | 9 |
| 7–30 dni | 52 | 13 |
| 30–180 dni | 115 | 93 |
| > 180 dni | 232 | 101 |

**Sygnatury w grupach twardych (najstarsza → najnowsza oferta)**
- obie z sygnaturą: **475 z 497 (96 %)**, w tym **ta sama sygnatura: 454 (91 %)**; starsza bez → nowsza z: 22;
  **nowsza bez sygnatury: 0**.
- Sygnatura najnowszej oferty: liczba (numer produktu, np. `1158657`) — 490; `bundle` — 7.

**Kiedy powstała nowsza oferta (grupy twarde)**
- **396 z 497 (80 %) od lipca 2026**: 07 — 91, 08 — 93, 09 — 85, 10 — 124 (ok. 100 nowych dubli miesięcznie, rośnie);
  wcześniej pojedyncze (2025-07: 20, 2026-04: 21).
- Wśród dubli od lipca 2026 ta sama sygnatura w 365 z 396 (92 %). Mediana wieku starszej oferty w chwili wystawienia
  nowszej: **148 dni** — to nie ponowienie, tylko wystawienie produktu, który już ma aktywną ofertę.
- Dni „hurtowe”: 2026-07-21 Prymulka 29, 2026-07-20 Prymulka 22, 2026-08-31 Prymulka 15, 2026-10-03 TagoMago 13,
  2026-08-27 Prymulka 12, 2026-08-11 Perfumeria 12, 2026-08-20 Prymulka 11, 2026-07-24 TagoMago 10.
- Godzina (PL): głównie 9–15, szczyt 14:00 (78 z 497); nocą pojedyncze (np. seria 2026-04-08 23:36–23:39).
- Odstęp < 1 min tylko w 9 grupach twardych (2 %), np. Prymulka 18484378338 / 18484378382 (3 s, sygn. `bundle`),
  18485054411 / 18485054521 (3 s, `1076441`), 18876963365 / 18876971087 (1 min 46 s, `1162538`).

### 1b.3 Wnioski — przyczyny według częstości

1. **Ponowne wystawienie produktu, który ma już aktywną ofertę, przez narzędzie ustawiające sygnaturę = numer
   produktu** — ok. 91 % dubli twardych (ta sama sygnatura, odstęp tygodnie–miesiące, wystawiane seriami w dni
   robocze). Ofertator tego nie robi: kopiowanie (02) celowo usuwa sygnaturę, a żadna nowsza oferta w dublu twardym
   jej nie ma pustej. Najpewniejsze źródło: **własny program IT** (nie sprawdza istniejących ofert przed wystawieniem;
   Allegro pozwala to sprawdzić tanio: `GET /sale/offers?external.id=…`, do 100 sygnatur w jednym żądaniu).
   ❓ Do potwierdzenia z IT; drugie możliwe źródło: „Wystaw podobną” w panelu Allegro (czy kopiuje sygnaturę — niesprawdzone).
2. **Podwójne wystawienie w jednym przebiegu** (sekundy–minuty, ta sama sygnatura) — ok. 2 % (9 grup < 1 min,
   17 < 10 min). Wzór ponowienia po timeoucie / podwójnego uruchomienia — też w narzędziu z sygnaturą, nie w 02.
3. **Ofertator (02)** — w obecnych danych **0 dubli twardych** z nowszą ofertą bez sygnatury. Luki B1–B10 są realne,
   ale nie widać ich skutków; naprawa ich chroni na przyszłość, nie usuwa obecnego strumienia dubli.
4. Prawdopodobne (298): więcej szybkich odstępów (32 < 10 min) — w dużej części zestawy / warianty pod tym samym EAN-em
   (świadome oferty) albo oferty bez EAN-u; wymagają oceny, nie są podstawą do wniosków o przyczynie.

---

## Etap 4. Sprzątanie istniejących dubli (WDROŻONE 2026-11-04: `dpl_ETRQJEe2YqvvbBf9X19k3DzrFW78`, decyzja D-30)

Kolejność na prośbę użytkownika (C): sprzątanie przed Etapem 2. Odpowiedzi: kryteria „sprzedane → obserwujący →
promowanie → wizyty → starsza”, najpierw poprawić wszystkie potwierdzone błędy wykrywania, bez pola „kto”.

**Co już było w 06 i zostaje (✅ kod):** tryb próbny domyślny, wpisanie liczby od 25, ponowna klasyfikacja na serwerze
(D-25), lista wyjątków, blokada „cała grupa”, **pełna kopia oferty przed END** (`dedup-snapshot:{konto}:{oferta}`),
END przez `changeOffersPublicationDetailed`, **odczyt kontrolny** (zamknięta = `CLOSE_CONFIRMED` dopiero po odczycie),
dosprawdzanie ~2 min, „Zakończ ponownie”, **dziennik** (kiedy, oferta, EAN, decyzja, powód, wynik, status przed, kopia),
przywracanie z podglądem.

**Nowe (commity 04.11):**
| Commit | Zmiana |
|---|---|
| `6645cde` | wariant porównywany z licznościami słów („SPF 30 50 ml” vs „SPF 50 50 ml” → do weryfikacji) |
| `aa7249d` | EAN z samych zer odrzucany (też w opisie i w indeksie 09) |
| `629fc6a` | słownik zestawów: nowe zestawy, bez fałszywych „opakowanie”, „paleta”, „X 50” |
| `ee0c4c4` | kilka kodów / produktów = niejednoznaczna; własny EAN w opisie jako GTIN-14; sygnał opisu tylko przy skanie opisu |
| `b85c09c` | skan konta bez powtórzonych ofert; zgoda na całą grupę tylko na jeden przebieg |
| `32dc3ad` | kryteria D-30 (`config/dedup-keeper.ts`), promowanie (`/api/dedup/promo`), data utworzenia |
| (kolejny) | „Sprzątaj (N)” w panelu wszystkich kont → przełączenie konta i skan 06 grup twardych |

Nie zrobione z listy audytu: „& balsam” jako zestaw (fałszywe „Dolce & Gabbana”). „Kto” — świadomie pominięte (decyzja).

**Sprawdzone:** `npm test` (wszystkie, w tym nowe `dedup-fetch` 13, `dedup-suggest` 36, `dedup-logic` +24),
`dedup-regression` bez `--update` (identyczne), `tsc`, lint, czysty build; przeglądarka w izolacji: „Sprzątaj (32)”
przełącza konto, skanuje 32 oferty, dociąga promowanie, zaznacza 16 słabszych w 16 grupach z uzasadnieniami
(sprzedane / promowanie / wizyty), przy ofercie „utworzona” i „promowanie”, 375 px bez przewijania, konsola czysta.

**Instrukcja (po wdrożeniu):** 06 → „Policz duble” → przy koncie „Sprzątaj (N)” → po skanie przejrzyj podpowiedzi
(pieczątka z powodem przy każdej ofercie) → „Tryb próbny” → „Zakończ zaznaczone” (od 25 ofert wpisanie liczby) →
raport z odczytem kontrolnym; „Przywróć zakończone” cofa. Limit jednego zamknięcia: 200 ofert (Prymulka 198 i TagoMago
199 nadmiarowych mieszczą się w jednym przebiegu, jeśli wszystkie dostaną podpowiedź).

Narzędzie analizy eksportu: `scripts/dedup/analyze-dup-audit-csv.js` (`node scripts/dedup/analyze-dup-audit-csv.js <plik.csv>`).

### Etap 4 — pierwsze sprzątanie na produkcji (2026-11-05, logi `[dedup]`)

- Konto **Perfumeria** (`22739879`): skan 06 (09:29–09:34, porcje po 200, wszystkie 200), promowanie: **91** ofert
  z aktywnym pakietem, lista kompletna.
- Zamknięcie 1 (09:34:58): wskazano 94, wysłano 94 — **potwierdzone odczytem 94**, w toku 0, nieodczytane 0,
  rozbieżne 0, błędy 0, pominięte 0 (8 s).
- Zamknięcie 2 (09:40:25): wskazano 56, wysłano 56 — **potwierdzone 56**, reszta 0 (6 s).
- Razem **150 ofert zakończonych i potwierdzonych** (raport 1b liczył 129 nadmiarowych w grupach twardych tego konta
  — reszta to najpewniej grupy z pełnego skanu konta i oferty wybrane ręcznie; logi tego nie rozróżniają).
- Pozostałe konta (Prymulka, TagoMago, SMA-Kenvue) — nie sprzątane w tym przebiegu.

---

## Etap 3. Checker dubli na żywo (WDROŻONY 2026-11-05: `dpl_5rpxr6f2JFBWus84YgdLLaLE2vm8`, decyzja D-31)

**Jak najtaniej śledzić zmiany (📗):** `GET /sale/offer-events` — zdarzenia z 24 h, tylko oferty ACTIVE/ACTIVATING
(nowa oferta = `OFFER_ACTIVATED`, koniec = `OFFER_ENDED`), do 1000 na żądanie, kursor `from`. Pełny skan ofert to
1 odczyt na ofertę (~60 tys.) — odrzucony. Indeks 09 już z tego korzysta (przyrost, kursor > 23 h → tani przegląd
listy, rolowane odświeżanie), więc checker go reużywa zamiast budować drugi mechanizm.

**Działanie:** krok = przyrost indeksu na każdym koncie z gotowym indeksem → grupy dubli z indeksu (tylko przy zmianie)
→ porównanie z zapamiętanym stanem → zdarzenia „nowy dubel” (nowa grupa albo nowa oferta w istniejącej grupie) →
świeży odczyt nowych ofert (data utworzenia, sygnatura). Źródło: oferta z dziennika kopii 02 = „ofertator”, inaczej
„zewnętrzne”. Grupa, która zniknęła (posprzątana), zamyka zdarzenie sama.

**Harmonogram (plan Hobby):** otwarta karta co 10 min (`config/dup-watch.ts`) + cron raz na dobę po synchronizacji
indeksu. Kilka kart i cron — jeden krok naraz (`tryLock`). Bez otwartej karty w nocy wykrycie najpóźniej rano.

**Odporność:** błąd jednego konta (token, 429, odczyt indeksu) nie zatrzymuje pozostałych i jest pokazany przy koncie;
konto niegotowe nie daje fałszywych „zniknięć” ani „nowych”; konto gotowe pierwszy raz dostaje punkt startu;
zapis stanu pod blokadą (przejrzenie w trakcie kroku nie przepada); 429 przy odczycie nowych ofert — bez dat, reszta
bez zmian. Koszt: z Allegro 1 żądanie zdarzeń na konto + odczyt zmienionych ofert; Upstash — tylko zmienione kubełki
(pamięć wersji w ciepłej funkcji; zimny start czyta cały indeks, ~20 MB).

**Pliki:** `lib/dup-watch.ts` (czysta, 23 testy), `lib/dup-watch-server.ts`, `lib/copy-journal.ts`,
`/api/dup-watch/{tick,status,ack}` (10 testów na atrapie), krok w `/api/cron/ean-index`, `components/dup-watch.tsx`,
licznik w `components/app-rail.tsx`. Atrapa Allegro oddaje teraz zdarzenia tylko ofert sprzedawcy z tokenu (jak Allegro).

**Sprawdzone:** `npm test` (wszystkie), `tsc`, lint, czysty build; przeglądarka w izolacji: licznik w menu (2),
prawdziwy krok z otwartej karty (punkt startu bez zalania listy, błąd tokenu atrapy przy kontach), „Przejrzane” → licznik 1,
„Sprzątaj” ze zdarzenia przełącza konto i skanuje 2 oferty grupy, 375 px bez przewijania, konsola czysta.

**Instrukcja:** 06 → „Nowe duble” (licznik też w menu). „Sprawdź teraz” wymusza krok. Przy dublu: „Sprzątaj” albo
„Przejrzane”. Logi: `vercel logs -q dup-watch` (`[dup-watch] krok`).
