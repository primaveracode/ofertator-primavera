# Zmiana zdjęć po EAN — wszystkie konta Allegro

Stan: **ETAP 0 (rozpoznanie) — 2026-10-09.** Kod aplikacji NIE był zmieniany.
Zlecenie: wkleić numer/link oferty albo frazę linii („Essence Poutline”) → zobaczyć wszystkie
oferty z tym EAN-em na wszystkich kontach → wgrać nowe zdjęcie i podmienić je jednym przebiegiem,
z podglądem, kopią, „Cofnij” i historią. Żadna zmiana na żywej ofercie bez potwierdzenia użytkownika.

Legenda pewności: ✅ sprawdzone w kodzie repo · 📗 sprawdzone w dokumentacji/specyfikacji Allegro
(źródło podane) · 🟡 wniosek / informacja nieoficjalna · ❓ nieudokumentowane — do sprawdzenia na żywo.

Specyfikacja OpenAPI czytana 2026-10-09: `https://developer.allegro.pl/swagger.yaml`.

---

## 1. Jak ofertator trzyma konta i tokeny (✅ kod)

| Element | Ustalenie |
|---|---|
| Magazyn kont | `lib/token-store.ts` → klucz `allegro-accounts` w `lib/storage.ts` (Upstash Redis na produkcji, `.data/` lokalnie). Rekord: `id` (z JWT), `label`, `env`, `accessToken`, `refreshToken`, `expiresAt`. Tokeny nigdy nie wychodzą do przeglądarki. |
| Logowanie | OAuth2 authorization code z `state` i `prompt=confirm` (`buildAuthorizeUrl`). Zakres uprawnień ustawiony w panelu Allegro Developer (aplikacja nie wysyła `scope`). |
| Odświeżanie | `getValidTokenForAccount` odświeża minutę przed wygaśnięciem (`EXPIRY_MARGIN_MS`); `refreshActiveTokens` działa pod blokadą per konto + podwójne sprawdzenie (refresh token Allegro jest jednorazowy — inaczej `invalid_grant`). |
| Wywołania | `allegroFetchByToken` (wewnętrzny) i eksport `allegroFetchForAccount(accountId, path, init)` — ponawia 429 z `Retry-After`, 5xx tylko dla GET, `cache: "no-store"`. **Nowy kod korzysta wyłącznie z tych eksportów** (zasada domu nr 3). |
| Operacje między kontami | `getAccountById(id, env)` — każdy zapis jawnie wskazuje konto; `activeId` jest wspólny dla całej aplikacji, więc nowa funkcja NIE może na nim polegać (ta sama zasada co w zakładce 08). |

### Endpointy Allegro, z których aplikacja już korzysta (✅ kod)

| Endpoint | Gdzie | Po co |
|---|---|---|
| `GET /sale/offers` | `listOffersForAccount` | lista ofert konta (filtr `name`, `publication.status`, `offer.id`), `primaryImage`, `external.id`, statystyki |
| `GET /sale/product-offers/{id}` | `getOfferImages`, `lib/dedup-fetch.ts`, `lib/thumbnail-scan.ts`, `lib/offer-description.ts` | pełna oferta: `images`, `productSet`, `parameters`, opis |
| `GET /sale/product-offers/{id}/parts?include=stock` | kopia stanów przed HARD_END | |
| `PATCH /sale/product-offers/{id}` | `patchOfferImages`, `patchOfferName`, `patchOfferDescription` | zapis pojedynczych pól |
| `GET /sale/product-offers/{id}/operations/{opId}` | `getOperationStatus` | status zapisu 202 |
| `POST /sale/images` (binarnie na `upload.allegro.pl`) | `uploadOfferImageBinary` | podmiana zdjęcia plikiem, bloki |
| `POST /sale/images` (JSON `{url}`) | `uploadImageByToken` (wewn.) | kopiowanie ofert między kontami, ponowne wgranie przy przywracaniu |
| `GET /sale/products?phrase=EAN&mode=GTIN`, `GET /sale/products/{id}` | `lookupCatalog` (`lib/thumbnail-scan.ts`) | karta produktu po EAN |
| `GET /sale/categories/{id}` | `categoryPath` | rozpoznanie Erotyki |
| `PUT /sale/offer-publication-commands`, `…/offer-quantity-change-commands` + `/tasks` | `runOfferCommand` | END/ACTIVATE/ilości |
| `GET /sale/shipping-rates`, `/sale/return-policies`, `/sale/implied-warranties`, `/sale/warranties` | kopiowanie | ustawienia konta |

---

## 2. Ustalenia z API Allegro

### 2.1 Skąd EAN oferty — 📗
- Parametr **`225693`** (EAN/GTIN; ISBN 245669, ISSN 245673) — news „Parametr GTIN w ofertach oraz produktach”.
- W `GET /sale/product-offers/{id}` siedzi głównie w **`productSet[].product.parameters`** (parametry produktu
  z `options.isGTIN`), czasem w `parameters` oferty. Stare pole `ean` jest tylko do odczytu (usunięte z zapisu 2021).
- ✅ Kod już to umie: `lib/dedup-fetch.ts` (`GTIN_PARAMETER_IDS`, `isGtinParameter`, wielowartościowy GTIN,
  `product.idType === "GTIN"`). **Reużywamy tej logiki, nie piszemy drugiej.**

### 2.2 Wyszukiwanie ofert konta po EAN / ID produktu — 📗 **NIE DA SIĘ bezpośrednio**
- `GET /sale/offers` ma filtry: `offer.id`, `name`, `external.id` (do 100), `publication.status`, `category.id`,
  `product.id.empty` (tylko „czy ma produkt”), ceny, format sprzedaży i inne — **brak filtra po EAN i po ID produktu**.
  Odpowiedź (`OfferListingDto`) **nie zawiera** `productSet`, ID produktu ani EAN-u.
- Nie ma listy `GET /sale/product-offers`; `/parts` zwraca tylko `stock` i `price`.
- `GET /sale/products?phrase=<EAN>&mode=GTIN` zwraca **produkty z katalogu** (nie nasze oferty).

**Wniosek:** jedyna droga do „wszystkie oferty z tym EAN-em na wszystkich kontach” to **własny indeks**:
1 × `GET /sale/product-offers/{id}` na każdą ofertę (przy ~50 tys. ofert ≈ 50 tys. żądań przy pełnej synchronizacji).
Twoje założenie z etapu 1 jest więc trafne — bez indeksu każde wyszukanie trwałoby kilkadziesiąt minut.

Pomocniczo: `external.id` (sygnatura) JEST filtrem listy — fallback „po sygnaturze” da się zrobić na żywo, bez indeksu.

### 2.3 Synchronizacja przyrostowa — 📗 `GET /sale/offer-events`, ale z dwoma haczykami
- Typy: `OFFER_ACTIVATED`, **`OFFER_CHANGED`** („description or photos” — zdjęcia się liczą), `OFFER_ENDED`,
  `OFFER_STOCK_CHANGED`, `OFFER_PRICE_CHANGED`, `OFFER_ARCHIVED`, … Parametry: `from` (ID ostatniego zdarzenia), `limit` ≤ 1000, `type[]`.
- 🔴 **Zdarzenia tylko z ostatnich 24 godzin.** Jeśli synchronizacja nie ruszy przez dobę, kursor przepada → trzeba pełnej.
- 🔴 **Tylko oferty ACTIVE i ACTIVATING.** Zmiany w szkicach (INACTIVE) i zakończonych (ENDED) nie dają zdarzeń
  (wyjątek `OFFER_ARCHIVED`). Dla nich: okresowa pełna synchronizacja albo pomijanie ich w indeksie.
- Jedna zmiana może dać kilka zdarzeń (deduplikujemy po ID oferty).

### 2.4 Upload zdjęć `POST /sale/images` — 📗 / ❓
- 📗 Dwa warianty: plik binarny (`image/jpeg|png|webp`) na **`upload.allegro.pl`** albo JSON `{url}` („podaj link,
  pobierzemy zdjęcie”). Odpowiedź `{location, expiresAt}`; `expiresAt` = „usuniemy plik, jeśli nie użyjesz go w ofercie”.
  Błędy 413 / 415 / 422.
- ❓ **Czy adres zdjęcia wgranego na konto A można wpisać w ofertę konta B — dokumentacja milczy.**
  Allegro „rozpoznaje zdjęcia, które są już w jego bazie” (news o AI Act z 13.07.2026), ale o własności nic nie mówi.
  ✅ Ofertator przy kopiowaniu ofert i tak wgrywa zdjęcia ponownie na konto docelowe (to działa na produkcji).
- **Propozycja (bez zgadywania):** wgrywamy plik **osobno na każde konto** (bajty mamy w ręku, to kilka żądań).
  Działa niezależnie od odpowiedzi na ❓, a koszt jest pomijalny. Współdzielenie adresu można ewentualnie
  sprawdzić później jednym testem i przejść na nie, gdyby było potrzebne.

### 2.5 Zmiana zdjęć oferty — 📗
- `PATCH /sale/product-offers/{id}` z samym `{ "images": [...] }` — JSON Merge Patch (RFC 7396): pominięte pola
  zostają nietknięte. `images` = tablica adresów (stringów), **zastępowana w całości** („wszystko albo nic”).
- 202 = „przyjęte, nie skończone” → status przez `…/operations/{id}` (tutorial: „nie jest to gwarancja poprawnej
  edycji”). ✅ `patchOfferImages` już robi PATCH + odczyt potwierdzający + drugą idempotentną próbę.
- Limit galerii: konto zwykłe 10, firmowe **16 — łącznie ze zdjęciami z karty produktu** (`GallerySizeException`).

### 2.6 🔴 CO WIDZI KLIENT przy ofercie powiązanej z kartą produktu — najważniejsze ryzyko
1. 📗 **Karta produktu może ZABLOKOWAĆ zdjęcia oferty.** Od 21.07.2025 Allegro waliduje „zaufane wartości produktu”:
   produkt ma `trustedContent.paths` (np. `images`, `description`, `name`) = „elementy, które muszą być zgodne
   między produktem a ofertą”. News: „będziemy blokować edycję takich elementów jak opis, zdjęcia, kategoria i nazwa”.
   → Dla takiej oferty PATCH `images` zostanie **odrzucony albo nadpisany zdjęciami produktu**. Musimy to wykrywać
   PRZED zapisem (odczyt `GET /sale/products/{productId}` → `trustedContent.paths` zawiera `images`) i pokazywać
   jako „zdjęcia zablokowane przez kartę produktu”, a nie jako błąd.
2. 📗 Zdjęcia z karty są **dołączane do galerii oferty** i liczą się do limitu 16. Miniaturą na liście wyników jest
   „zawsze zdjęcie ustawione jako pierwsze” (help.allegro.com, zasady zdjęć).
3. ❓ **Kolejność „zdjęcia sprzedawcy vs zdjęcia karty” na stronie aukcji — nieudokumentowana.** Ekspert Allegro na
   forum (nieoficjalnie): zdjęcia karty idą PO zdjęciach sprzedawcy. Ale ✅ nasza obserwacja z 06.10 (oferta
   18982111806, `docs/THUMBNAIL_FIX.md` §13): panel sprzedawcy pokazywał usta jako miniaturę, a publiczna strona —
   kolejność z karty produktu. **Sprzeczne → rozstrzygnąć pomiarem na żywej ofercie, zanim zbudujemy publikację.**
4. 📗 Sprzedawca NIE edytuje zdjęć karty wprost. Jest `POST /sale/products/{productId}/change-proposals`
   (propozycja zmiany, wymaga `images`, `name`, `category`, `parameters`; limit **100 propozycji/dzień** na
   użytkownika; zatwierdza Allegro).

**Konsekwencja dla projektu:** każdy EAN w widoku zmiany zdjęć dostaje „diagnozę widoczności” per oferta:
- `edytowalne` — oferta bez produktu albo produkt bez blokady zdjęć → podmiana działa;
- `zablokowane przez kartę` — `trustedContent` obejmuje `images` → pomijamy przy publikacji; jedyna droga to
  propozycja zmiany karty (osobny, późniejszy krok — za zgodą);
- `niepewne` — brak dostępu do katalogu (403) → publikujemy, ale weryfikacja po zapisie rozstrzyga.

### 2.7 Limity zapytań — 📗
- **9000 żądań/min na Client ID** (wspólne dla całej aplikacji i wszystkich kont!) — przekroczenie = blokada na minutę.
- Na wybranych zasobach „leaky bucket” per użytkownik (spowolnienie, 429 przy zbyt wielu równoległych).
- Pełna synchronizacja 50 tys. ofert przy spokojnym tempie ~10 żądań/s ≈ **1,5 godziny**; zostawia zapas dla
  reszty aplikacji. Szybciej się da, ale nie warto ryzykować blokady pozostałych zakładek.

---

## 3. Co da się wykorzystać z istniejącego kodu (✅)

| Potrzeba | Istniejący element | Ocena |
|---|---|---|
| EAN z oferty | `lib/dedup-fetch.ts` (`findGtinInParameters`, źródła EAN, wielowartościowy GTIN) | **reuse** — wydzielić czystą funkcję, bez zmiany zachowania Duplikatów |
| Parsowanie linku / ID | `lib/parse-offer-ids.ts` (bierze ostatni ciąg ≥ 8 cyfr, odrzuca `1,23E+10`) | **reuse** |
| Zapis zdjęć z potwierdzeniem | `patchOfferImages` (PATCH + odczyt + druga idempotentna próba, `confirmed`, `orderMatches`) | **reuse** — rdzeń publikacji |
| Upload pliku | `uploadOfferImageBinary` (domena upload, 413/415/422) | **reuse** — raz na konto |
| Kopia przed zmianą | `lib/image-backup-store.ts` (`image-backup.{konto}.{oferta}`, 10 kopii / 180 dni) | **reuse** — z powodem `ean-photo` |
| Cofnięcie | `restoreOfferImagesFromBackup` + `lib/image-restore-plan.ts` (tryb próbny, ponowne wgranie spod adresu, gdy Allegro odrzuci stary) | **reuse** dla „Cofnij” per oferta i per operacja |
| Białe tło | Worker `lib/thumbnail-fix-worker.ts` (wypełnienie bez modelu → IS-Net w przeglądarce, kontrola jakości „produkt piksel w piksel”, JPEG 95) | **reuse** — przyjmuje `url`; plik z dysku podamy jako `blob:` URL. Działa w przeglądarce, więc białe tło liczy się PRZED wysłaniem na serwer |
| Karta produktu | `lookupCatalog` (`lib/thumbnail-scan.ts`) | **reuse** + nowy odczyt `trustedContent` |
| Kolejka jobów | ❌ **nie istnieje**. „Joby” w module bloków to tylko raporty; masowe operacje dzieli przeglądarka (paczki, `AbortController`, ponowienia 429/5xx — `components/offer-blocks.tsx`, `offer-copy.tsx`) | wzorzec do skopiowania dla publikacji |
| Praca w tle | ❌ brak workerów, brak Vercel Cron (`vercel.json` nie istnieje), trasy mają `maxDuration` 60–300 s | trzeba zdecydować (pkt 4.2) |
| Baza danych | ❌ brak — tylko klucze Redis (limit żądania Upstash ~1 MB, dlatego ciężkie dane idą pod osobne klucze) | trzeba zdecydować (pkt 4.1) |
| Wnioski z Duplikatów | `/sale/offers` bez EAN → 1 GET na ofertę; `cache: "no-store"` na każdym GET (Data Cache Next 14); wydajność listy: paginacja, `React.memo`, stan sesji (`lib/session-state.ts`), zakładka ładowana na żądanie | stosujemy od początku |

---

## 4. Plan i decyzje do podjęcia

### 4.1 Indeks ofert — gdzie trzymać
Szacunek: ~50 tys. ofert × (konto, ID, tytuł, status, EAN, sygnatura, ID produktu, marka, linia, odcień,
lista zdjęć ~10 adresów) ≈ **30–45 MB**.

- **A (rekomendacja): Upstash Redis, który już mamy** — bez nowej usługi.
  - `ean-idx.offer.{konto}.{oferta}` — pełny rekord z listą zdjęć (czytany tylko dla wybranego EAN-u, `MGET`);
  - `ean-idx.shard.{konto}.{n}` — zwarte wiersze do wyszukiwania (tytuł, EAN, marka, linia, odcisk listy zdjęć,
    miniatura), porcje < 500 kB; wyszukiwanie linii czyta wszystkie porcje (~7–10 MB) i filtruje na serwerze,
    z pamięcią w ciepłej funkcji;
  - `ean-idx.ean.{EAN}` — lista `{konto, oferta}` → wyszukanie po EAN to 1–2 odczyty;
  - `ean-idx.state.{konto}` — kursor `offer-events`, data pełnej synchronizacji, liczniki.
  - Ryzyko: pojemność planu Upstash (do sprawdzenia w panelu) i czas wyszukiwania linii (1–3 s).
- **B: Postgres (Neon z Vercel Marketplace)** — prawdziwa tabela, wyszukiwanie SQL, ale nowa usługa, nowe zmienne
  środowiskowe, migracje i zależność w buildzie.

### 4.2 Synchronizacja w tle — jak ją uruchamiać
Zdarzenia Allegro żyją 24 h, więc przyrost musi ruszać **częściej niż raz na dobę**.
- **A (rekomendacja): Vercel Cron** co 1–2 h (przyrost z `offer-events`) + pełna synchronizacja w nocy, porcjami
  (każde wywołanie ≤ 300 s, kontynuuje od zapisanego miejsca). Wymaga: planu Vercel z częstszym cronem (Hobby = raz
  na dobę), `CRON_SECRET` i **wyjątku w `middleware.ts`** dla jednej trasy cron (dziś bramka hasła odpowiada 401
  na każde `/api/*` bez sesji). To zmiana w chronionym pliku — tylko za Twoją zgodą.
- **B: synchronizacja napędzana przeglądarką** — gdy ktoś otworzy zakładkę, przeglądarka w tle woła małe porcje
  synchronizacji (jak skan Duplikatów; strona się nie blokuje). Bez zmian w middleware, ale indeks świeży tylko
  wtedy, gdy ktoś zajrzy; po dobie przerwy — pełna synchronizacja.
- Zawsze: przycisk „odśwież ten EAN” + **odczyt na żywo z API każdej oferty tuż przed zmianą** (indeks nigdy nie
  jest źródłem prawdy dla zapisu).

### 4.3 Zakres indeksu
- **A (rekomendacja):** ACTIVE + ACTIVATING (pokrywają je zdarzenia) + INACTIVE odświeżane pełną synchronizacją.
  ENDED pomijane (nie są widoczne dla klienta; ~często dużo ich jest).
- B: wszystkie statusy, także ENDED.

### 4.4 Kopia „oryginalnych plików”
- **A (rekomendacja):** kopia listy adresów (jak dziś) + przy cofnięciu, gdy Allegro odrzuci stary adres, ponowne
  wgranie spod tego adresu (mechanizm już jest). Pliki na `allegroimg.com` zwykle pozostają dostępne.
- B: dodatkowo kopia bajtów zdjęć w Vercel Blob (nowa usługa; ~kilkaset kB × zdjęcie × oferta).

### 4.6 Decyzje użytkownika (2026-10-09)
| Pkt | Decyzja |
|---|---|
| 4.1 Indeks | **A — Upstash Redis** |
| 4.2 Synchronizacja | **A — Vercel Cron** (+ odczyt na żywo przed każdą zmianą) |
| 4.3 Zakres | **A — ACTIVE + ACTIVATING + INACTIVE**, bez ENDED |
| 4.4 Kopia | **A — lista adresów** + ponowne wgranie spod adresu przy cofaniu |

🔴 **Ustalone po decyzji (odczyt `vercel api /v2/teams/…`): projekt jest na planie Hobby.** Cron na Hobby =
**najwyżej 1 uruchomienie na dobę** (z dokładnością do godziny), jedno wywołanie ≤ 300 s. Skutki:
- sam cron NIE utrzyma 24-godzinnego okna `offer-events` (doba + rozrzut godziny = luka),
- pierwsza pełna budowa (~50 tys. GET-ów, ~1,5 h) nie zmieści się w wywołaniu crona.

Wariant hybrydowy na Hobby (bez kosztów) — do potwierdzenia:
1. **Pierwsza budowa indeksu z przeglądarki** (przycisk „Zbuduj indeks”, postęp, pauza i wznowienie od zapisanego
   miejsca — jak skan całego konta w Duplikatach).
2. **Cron 1×/dobę**: zdarzenia od kursora (gdy mieści się w 24 h) + tani przegląd list ofert wszystkich kont
   (`GET /sale/offers` po 1000 — nowe/zniknięte oferty, zmiana statusu, zmiana `primaryImage`) + odświeżenie
   najstarszych rekordów w budżecie czasu (~2–3 tys. ofert dziennie, cały indeks w ~3 tyg. nawet bez zdarzeń).
3. **Ten sam krok przyrostowy z przeglądarki**, gdy zakładka jest otwarta (np. co 15 min) — w dni robocze
   kursor zdarzeń nie wygasa.
4. Przycisk „odśwież ten EAN” + odczyt na żywo każdej oferty przed zapisem.
Alternatywa: plan Pro (cron co godzinę) — wtedy punkt 3 zbędny.

✅ **Decyzja użytkownika (09.10): wariant hybrydowy na Hobby (pkt 1–4).** Krok 0b — oferta wskazana przez
użytkownika (numer do podania).

### 4.5 Etapy (każdy kończy się pokazaniem wyników; nic nie trafia do Allegro bez Twojego „OK”)
| Etap | Zakres | Zapisy w Allegro |
|---|---|---|
| 0 | ten dokument | — |
| **0b (nowy)** | **pomiar widoczności** na 1–2 Twoich ofertach z kartą produktu: `images` z API vs strona aukcji vs `trustedContent` karty. Rozstrzyga pkt 2.6.3 przed budową publikacji | — (tylko odczyt) |
| 1 | indeks: czysta logika (EAN, marka/linia/odcień, odcisk galerii) + magazyn + trasy synchronizacji + status w UI | — |
| 2 | wyszukiwanie po ofercie/linku (+ fallback ID produktu → sygnatura) i po linii (grupy po EAN, filtry) | — |
| 3 | widok zmiany: porównanie, 4 tryby, białe tło (worker z zakładki 08), wybór ofert, podgląd „przed → po”, bramka „jedno zdjęcie główne = jeden EAN” | — |
| 4 | publikacja: kopia, upload na każde konto, PATCH tylko `images`, odczyt potwierdzający (zdjęcia + „inne pola bez zmian”), kolejka w przeglądarce z live statusem, „Cofnij” per oferta / operacja, historia z notatką BOK | ✅ za potwierdzeniem w dialogu |
| 5 | test na wskazanym przez Ciebie EAN-ie (≥ 2 konta), potem „Essence Poutline” | ✅ za Twoim „OK” |

Zasady domu, które obowiązują od pierwszej linii: `dryRun !== false` na trasach zapisu, pułap + budżet czasu
(odmowa całego żądania powyżej limitu), status „niepotwierdzone” zamiast fałszywego sukcesu, czysta logika w
`tests/tsconfig.json` z testami, wpis w `config/changelog.ts` przy wdrożeniu, wdrożenie tylko za osobną zgodą.

---

## 4b. Krok 0b — pomiar widoczności (oferta 14000639513, 2026-10-09)

Oferta wskazana przez użytkownika: „WIBO Lip Sensation błyszczyk do ust 6 5g”, sprzedawca „Oficjalny sklep
Tagomago”, EAN **5901571043661**, powiązana z kartą produktu „Błyszczyk perłowy powiększające Wibo 5 ml”
(`allegro.pl/produkt/…-446d809b-69e1-4db4-bfde-978a40a365aa`).

| Źródło | Co pokazuje |
|---|---|
| Publiczna strona aukcji (`/oferta/14000639513`, galeria + JSON-LD) | **1 zdjęcie**: `112d07/4715ad094aedb4491fb61d72e190/WIBO-Lip-Sensation-blyszczyk-do-ust-6-5g` (nazwa pliku = tytuł OFERTY) |
| Publiczna strona karty produktu (`/produkt/…`, JSON-LD) | **6 innych zdjęć** (`111f23/…`, `11f342/…`, `11533c/…`, `110477/…`, `1164aa/…`, `110fb0/…`), strona przekierowała na `?offerId=18786860172` — możliwe, że to zdjęcia wyróżnionej oferty innego sprzedawcy, nie samej karty |
| API `GET /sale/product-offers/14000639513` — zakładka 04 na produkcji, zrzut użytkownika 09.10 | `images`: **1 zdjęcie** (ten sam błyszczyk, MINIATURA); sekcji „Z KATALOGU” **brak** (`productSet[].product.images` puste); w opisie 1 zdjęcie (ten sam kadr) |
| `trustedContent` karty | ⏳ odczyt dołożony w etapie 3 (podgląd zmiany, per produkt, z pamięcią) |

**Wniosek (potwierdzony):** dla tej oferty API `images` = dokładnie to, co widzi klient; zdjęcia karty nie są
dołączane. Podmiana `images` będzie widoczna na aukcji (o ile karta nie blokuje zdjęć — `trustedContent`).
Rozbieżność z ofertą 18982111806 (06.10) dotyczyła oferty, która MIAŁA zdjęcia karty w galerii — taki przypadek
widok zmiany oznaczy osobno („galeria zawiera zdjęcia karty produktu”).
**Uwaga:** zdjęcie bywa też w OPISIE (osobne pole). Etap 3 dostanie opcję „podmień także w opisie” (mechanizm
`replaceDescriptionImage` już istnieje), domyślnie wyłączoną.

## 4c. ETAP 1 — indeks ofert (WDROŻONY 2026-10-09: `75b466f` = `dpl_83eFzFTgCLxCi7xxmsJppRUKYt7m`)

### Co powstało
| Plik | Rola |
|---|---|
| `lib/offer-gtin.ts` | CZYSTA: odczyt GTIN/EAN z surowej oferty — **wydzielony bez zmian** z `lib/dedup-fetch.ts` (ten reeksportuje nazwy; `dedup-end` 24/24 i `dedup-regression` zielone) |
| `lib/ean-index.ts` | CZYSTA: `extractIndexRecord` (EAN z cyfrą kontrolną, ID produktu, sygnatura, marka/linia/odcień z parametrów, zdjęcia oferty, liczba zdjęć karty), `imageId` (stały identyfikator pliku allegroimg bez wariantu rozmiaru), `galleryFingerprint`, `diffListing`, `parseOfferEvents`/`offersFromEvents`, `pickStale`, `bucketOf` |
| `lib/ean-index-store.ts` | magazyn: `ean-idx.state.{konto}`, `ean-idx.b.{konto}.{0…63}` (zwarte wiersze), `ean-idx.o.{konto}.{oferta}` (pełny rekord ze zdjęciami), `ean-idx.lp.{konto}.{n}` (strony listy w trakcie przeglądu, sprzątane) |
| `lib/ean-index-sync.ts` | `syncAccountStep` (fazy new → list → fetch → idle, budżet czasu, zapis postępu, blokada „spróbuj zająć” per konto), `syncAllAccounts` (cron) |
| `lib/storage.ts` | **dopisane** `tryLock` (nie czeka i nie wykonuje pracy przy zajętej blokadzie) |
| `app/api/ean-index/status`, `…/sync`, `app/api/cron/ean-index` | stan; krok ≤ 25 s z przeglądarki; cron 270 s (sekret `CRON_SECRET`, bez niego 503) |
| `middleware.ts` | wyjątek `/api/cron/*` od bramki hasła (trasa sama sprawdza sekret) |
| `vercel.json` | cron `15 2 * * *` (UTC, raz na dobę — limit planu Hobby) |
| `components/ean-photos.tsx` | zakładka **09**: stan kont, „Zbuduj / dokończ indeks”, „Przerwij”, „Przebuduj” konto, przyrost co 15 min przy otwartej zakładce; pętla w stanie sesji (zmiana zakładki jej nie przerywa) |

### Zasady działania
- Z Allegro WYŁĄCZNIE odczyt (`GET /sale/offers`, `GET /sale/product-offers/{id}`, `GET /sale/offer-events`) — test 13 pilnuje, że nie ma ani jednego PATCH/POST/PUT.
- Pierwsza budowa: kursor zdarzeń ustawiany PRZED przeglądem listy (zmiany w trakcie budowy wyjdą w zdarzeniach).
- Przegląd listy kończy się po `totalCount` (nie po „krótszej stronie”).
- Odczyt: równoległość 6, porcje po 24; oferta, której nie da się odczytać 3 razy, wypada z kolejki z wpisem błędu (widocznym w UI); cała porcja nieudana → krok kończy się z komunikatem.
- Przyrost: zdarzenia od kursora (pomija zmiany ceny/stanu/licytacje); kursor starszy niż 23 h → tani przegląd listy (nowe/zniknięte oferty, zmiana statusu, tytułu, miniatury, sygnatury); raz na 20 h rolowane odświeżenie do 2500 rekordów starszych niż 7 dni.
- Zmiana kształtu rekordu (`EAN_INDEX_VERSION`) = pełna przebudowa.

### Jak sprawdzono
- `tests/ean-index.test.js` — **73** testy czystej logiki; `tests/ean-index-sync.test.js` — **14** scenariuszy na atrapie
  (budowa po stronach, ENDED pomijane, zdarzenia CHANGED/ENDED, kursor > 23 h, brak zbędnych odczytów, 3 próby i błąd,
  blokada zajęta, restart, trasy, cron 503/401/200, zero zapisów do Allegro, zmiana wersji).
- Atrapa dostała opcjonalne (`listFiltersAndPages`) filtry statusów, stronicowanie i `offer-events`, a pełna oferta
  — sygnaturę `external.id` (jak prawdziwe Allegro; bez tego indeks widział fałszywą zmianę przy każdym przeglądzie).
- Przeglądarka, izolacja (puste Upstash, sandbox, 2 konta-atrapy, atrapa 1500 ofert z opóźnieniem 120 ms): budowa
  obu kont → 2 × 1438 (1500 − 62 zakończone ✓), „Przerwij” w trakcie przebudowy (stary indeks dostępny), wznowienie
  do końca, 375 px bez przewijania w poziomie, serwer bez błędów. Pliki testowe usunięte.
- Pełne testy (czysta logika + serwerowe + regresja Duplikatów), `tsc`, lint, czysty build (`/` 169 kB) — zielone.

### Wdrożenie (09.10, zgoda użytkownika „Tak, dodaj oraz wdrażaj”)
- `CRON_SECRET` dodany do Vercel (Production, zaszyfrowany; losowe 32 bajty hex — wartość nigdzie nie wypisana).
- Logi builda: prebuild ORT, `Compiled successfully`, trasy `/api/cron/ean-index`, `/api/ean-index/{status,sync}`,
  `Build Completed`, `Deployment completed`; alias = ten sam `dpl_`; wdrożenie ma `crons: /api/cron/ean-index 15 2 * * *`.
- `/` 307, `/login` 200 („Dziewięć narzędzi”, „Zmiana zdjęć po EAN”), `/api/ean-index/status` 401 „Wymagane logowanie”
  (bramka), `/api/cron/ean-index` 401 „Brak dostępu.” (trasa sama — sekret ustawiony, bez niego byłoby 503).
- Następny krok użytkownika: zakładka 09 → „Zbuduj / dokończ indeks” (zostawić kartę otwartą ~1,5 h przy ~50 tys. ofert; można
   przerwać i wznowić). Logi: `[ean-index] cron` (raz na dobę).
- Wpis w `config/changelog.ts`: `2026-10-09-ean-indeks`.

## 4d. ETAP 2 — wyszukiwanie (WDROŻONY 2026-10-09: `bb6861f` = `dpl_3J2A5oWoTvudfUtTYMXTtVKZWBqr`, region fra1)

### Co powstało
| Plik | Rola |
|---|---|
| `lib/ean-search.ts` | CZYSTA: `parseOfferRef` (numer, link `/oferta/…-ID`, `?offerId=`, separator tysięcy; zapis wykładniczy odrzucony), `eanKey` (GTIN-14), `findRelated`, `imageSets` (A = najczęstszy zestaw), `matchesLine`/`searchLine`/`groupByEan`, `filterGroups`, `thumbUrl` |
| `lib/ean-index-search.ts` | serwer: `lookupByOffer`, `searchByLine`, `refreshOffers`; pamięć kubełków w ciepłej funkcji (czyta tylko kubełki o zmienionej wersji) |
| `app/api/ean-index/lookup` (POST), `…/search` (GET), `…/refresh` (POST, ≤ 60 ofert) | trasy, tylko odczyt |
| `components/ean-search-panel.tsx` | krok 2 zakładki 09: dwa tryby, tabela ofert z miniaturą, kontem, linkiem, statusem, liczbą zdjęć i zestawem zdjęć; grupy linii (paginacja 30, `React.memo`), filtry konto/status/„tylko różne zdjęcia”, „Odśwież z Allegro” |

### Zasady dopasowania (🔴 fałszywe dopasowanie groźniejsze niż brak — w etapie 4 zdjęcie trafi do wszystkich wybranych)
- **Pewne** = wyłącznie ten sam POPRAWNY EAN (porównanie GTIN-14, więc UPC-12 = EAN-13).
- **„Prawdopodobnie ten sam — sprawdź”** = oferty BEZ poprawnego EAN-u z tą samą kartą produktu (pierwsze) albo tą samą
  sygnaturą (bez wielkości liter/odstępów, min. 3 znaki). Oferta z INNYM poprawnym EAN-em nigdy tu nie trafia (inny odcień
  potrafi dzielić kartę albo sygnaturę). Pokazywane osobno, nie będą zaznaczane automatycznie.
- Oferta źródłowa: zawsze świeży odczyt z Allegro; konto ustalane z indeksu (1 żądanie), a gdy oferty tam nie ma — próba
  na wszystkich kontach (cudza oferta → 403 = „nie to konto”). Zakończona też działa (wynik z jej EAN-em, do indeksu nie trafia).
- Świeży odczyt poprawia indeks — tylko gdy synchronizacja konta nie trwa (ta sama blokada), inaczej jej zapis stanu nadpisałby zmianę.
- Linia: każdy token frazy musi być POCZĄTKIEM słowa w tytule/marce/linii („lip” ≠ „flip”; ograniczenie: „red” → „redukcja”);
  marka z parametru, a bez niego z tytułu. Grupy: EAN; bez EAN-u — wspólna karta produktu, inaczej każda oferta osobno.
  Powyżej 1500 trafień — brak grup i komunikat „zawęź frazę” (pół wyniku wyglądałoby jak komplet).
- Wyniki pokazują ostrzeżenie, gdy któreś konto nie ma jeszcze zbudowanego indeksu.

### Jak sprawdzono
- `tests/ean-search.test.js` — **60**; `tests/ean-index-search.test.js` — **14** scenariuszy na 2 kontach (atrapa z
  właścicielem oferty po tokenie): link z konta B, oferta spoza indeksu (dopisana), zakończona, bez EAN-u (produkt →
  sygnatura), cudza/nieistniejąca → 404, zły numer → 400 bez żądań, linia z grupą „różne zdjęcia”, filtr marki, odświeżenie
  (nowe zdjęcia, zakończona, cudza), limity, blokada synchronizacji, pamięć kubełków (0 odczytów bez zmian, 1 po zmianie), zero zapisów.
- Przeglądarka (izolacja, 2 konta-atrapy, 1028 ofert, prawdziwe miniatury z allegroimg): indeks 513 + 515; link do
  oferty → 3 oferty / 2 konta / 2 zestawy, oferta ze starym zdjęciem „B — inne zdjęcia”; „prawdopodobny” po karcie produktu;
  linia „Essence Poutline” → 12 wariantów, 28 ofert, 3 grupy z różnymi zdjęciami (dokładnie te z atrapy), 2 bez EAN-u;
  filtry; „Odśwież z Allegro”; 404 dla obcego numeru; 375 px bez przewijania w poziomie. Znaleziony i naprawiony
  `<div>` (pieczątka) w `<p>`. Pliki testowe usunięte.
- Pełne testy, `tsc`, lint, czysty build (`/` 169 kB) — zielone.

## 4e. Wolna budowa indeksu na produkcji — przyczyna i poprawka (09.10, w tym samym wdrożeniu)

Zgłoszenie użytkownika: budowa od 15:30, o 16:14 TagoMago dopiero 30%.
- **Przyczyna 1 (błąd kodu):** `applyIndexChanges` po KAŻDEJ porcji 24 ofert brał blokadę i robił odczyt + zapis
  OSOBNO dla każdego dotkniętego kubełka (~100 sekwencyjnych zapytań do Upstash na 24 oferty, kubełki coraz większe).
- **Przyczyna 2:** funkcje w regionie **iad1** (USA) — każdy odczyt oferty z Allegro przez Atlantyk.
- **Przyczyna 3:** równoległość 6.
- **Poprawka:** bufor zmian w kroku, zapis hurtem co 8 s / 400 ofert (MGET dotkniętych kubełków + pipeline SET
  w porcjach < 700 kB, bez blokad kubełków — wystarcza blokada konta `ean-idx.sync.{konto}`), stan zapisywany dopiero
  po zapisie bufora (awaria nie gubi ofert — test 15), równoległość 12 / porcje 48, `storage.deleteKeys`,
  `vercel.json` `regions: ["fra1"]` (decyzja użytkownika: „zmień region, najwyżej wrócimy”), log `[ean-index] krok`.
- **Pomiar na produkcji po wdrożeniu (konto TagoMago, ~21,4 tys. ofert):** 1632 / 1872 / 1488 / 1487 ofert na krok
  25 s (≈ 60–70 ofert/s), z czego Allegro ~23,5–24 s, magazyn ~1,5–2 s; bez 429. Kroki co ~27 s.
  Region bazy Upstash nieznany (założona na upstash.com, zmienna „sensitive”) — przy 2 s na krok nie ma to znaczenia.
- Powrót do USA w razie potrzeby: usunąć `regions` z `vercel.json` i wdrożyć.

## 4f. ETAP 3 — widok zmiany (WDROŻONY 2026-10-12: `9e22521` = `dpl_3wFSs2pDp8HGCoN9ybgSrmbwMEAQ`)

Przed etapem sprawdzono etapy 1–2 na produkcji (12.10): indeks 61 972 ofert, 4/4 konta gotowe; log `[ean-index] krok`
o 10:48 czytał zdarzenia od kursora (`zdarzenia` > 0, `lista` 0) — kursor był świeży, czyli cron 02:15 działa; testy
`ean-index` 73, `ean-search` 60, `ean-index-sync` 16, `ean-index-search` 14 zielone. (Logi Hobby trzymają ~1 h — sam
przebieg crona niewidoczny w `vercel logs --since`.)

### Decyzje użytkownika (12.10, pytania §6.2)
| Pkt | Decyzja |
|---|---|
| 1. Stare zdjęcie główne przy podmianie | **A — znika z galerii** (`replace-main`) |
| 2. Zdjęcie w opisie | **A — opcja w etapie 4, domyślnie wyłączona** (`replaceDescriptionImage`) |
| 3. Białe tło | **A — na żądanie + podpowiedź**, gdy wykrywacz z zakładki 08 uzna tło za niebiałe |

### Co powstało
| Plik | Rola |
|---|---|
| `lib/ean-photo-plan.ts` | CZYSTA: tryby `replace-main` / `replace-at` (po `imageId` wskazanego kafla — ten sam PLIK w ofertach o różnej kolejności; inaczej pozycja) / `insert-at` / `replace-all`; nowe zdjęcia jako znaczniki `new:N` (adres powstanie w etapie 4 osobno na każdym koncie); `diffGallery` (kept/moved/new, removed, po `imageId`, krotności); limit 16 łącznie z `catImgs`; `trustedPaths`/`trustBlocksImages` (defensywnie: napisy albo obiekty `path`/`name`); `offerEligibility` (gone → error → ended → catalog-only → blocked → uncertain → editable); `defaultSelected` (prawdopodobne nigdy); `mainPhotoConflicts` (to samo nowe główne dla różnych EAN-ów albo oferty bez EAN-u); `summarizePlans`; `checkUploadFile` (JPEG/PNG/WEBP, ≥ 500 px, ≤ 26 Mpx) |
| `lib/ean-photo-prepare.ts` + `POST /api/ean-photos/prepare` | ≤ 60 ofert, TYLKO odczyt: `GET /sale/product-offers/{id}` + `GET /sale/products/{pid}` raz na kartę (pamięć 10 min w ciepłej funkcji; `trustedContent` z wpisu `productSet` oferty, gdy jest — bez żądania); 403 katalogu/404/błąd → `unknown` („niesprawdzone”); 404 oferty → `gone`, 403 → błąd; poprawka indeksu przez `patchIndex` (wyeksportowane z `lib/ean-index-search.ts`) |
| `components/ean-photo-editor.tsx` | krok 3 zakładki 09 (karta `#ean-photo-editor`): cel w stanie sesji `ean.editor.target` ustawiany przyciskami „Zmień zdjęcia” (wynik po ofercie; bez EAN-u — sama oferta + prawdopodobne; każda otwarta grupa linii — grupa bez EAN-u = wszystko „prawdopodobne”); odczyt na żywo paczkami po 60; pliki z dysku (SHA-256, wymiary, klasa tła z `analyzeBackground` na 128 px); „Białe tło” = Worker `lib/thumbnail-fix-worker.ts` z `url: blob:` (działa), wynik użyty tylko gdy QC + kontrola pliku przeszły, tło niejednolite albo wynik „model pominięty” → dialog zgody na model; tryby, kliknięcie kafla = `replace-at`; wiersze ofert (40 na stronę, `React.memo`) z galerią przed → po; podsumowanie; bramka EAN z potwierdzeniem; „Opublikuj — etap 4” wyłączone |
| `tests/helpers/allegro-mock.js` | produkt z `trustedPaths` → `trustedContent: { paths }` |

### Jak sprawdzono
- `tests/ean-photo-plan.test.js` — **117**; `tests/ean-photo-prepare.test.js` — **10** scenariuszy (2 konta: karta blokuje
  zdjęcia / tylko nazwę / bez karty, karta czytana raz i z pamięci, zakończona, tylko karta, 403 katalogu → niesprawdzone,
  404/403 oferty, poprawka indeksu, 61 ofert → 400 bez żądań, obce konto/duplikat/zły numer pominięte, zero PATCH/POST/PUT).
- Przeglądarka, izolacja (puste Upstash, sandbox, atrapa 2 kont z prawdziwymi zdjęciami allegroimg, port 4480): wynik po
  ofercie → krok 3, 6 ofert, kwalifikacja (blokada karty, „tylko karta”, prawdopodobny niezaznaczony), zaznaczono 3 z 4;
  `replace-main` (3 oferty, 2 konta, 3 zdjęcia znikną); 2 pliki w `replace-main` → odmowa z komunikatem; `insert-at` 1 →
  oferta z 15 zdjęciami „17 > 16”; kliknięcie kafla → ten sam plik na pozycji 1 / 2 / 2 w trzech ofertach; prawdopodobna
  zaznaczona → konflikt EAN z potwierdzeniem; białe tło (tło 236 → wypełnienie, 0,3 s, QC ok, podgląd „po” z wersją białą);
  zdjęcie z cieniem → „nie wyszło … model pominięty”; zmiana zakładki zachowuje stan; 375 px bez przewijania w poziomie;
  konsola i serwer bez błędów; w sieci tylko `POST /api/ean-photos/prepare`.
- Pełne testy (czysta logika 1579, serwerowe 183 + regresja), `tsc`, lint, czysty build (`/` 170 kB) — zielone.

### Etap 4 — na co uważać (z etapu 3)
- Pliki i wyniki białego tła żyją tylko w pamięci karty (`ean.editor.files`, Blob + `blob:` URL) — publikacja w tej samej sesji.
- Bramka EAN: `conflictAck` w stanie sesji — etap 4 MUSI go wymagać przed publikacją, gdy `mainPhotoConflicts` niepuste.
- `uncertain` (403 katalogu) są zaznaczane — rozstrzyga odczyt potwierdzający po PATCH; `patchOfferImages` potwierdza ZBIÓR, kolejność sprawdzać wprost.
- Plan liczony na odczycie sprzed publikacji — przed PATCH ponowny odczyt i porównanie `before` (ktoś mógł zmienić galerię).

## 4g. ETAP 4 — publikacja, kopia, „Cofnij”, historia (WDROŻONY 2026-10-12: `786a8da` = `dpl_bdPHiqdq5JoNguKxFBaLy2hMRvey`)

### Przebieg (klient → serwer)
1. „Opublikuj” (krok 3) — aktywne, gdy są zaznaczone oferty z poprawnym planem, pliki gotowe, odczyt skończony, a konflikt
   „zdjęcie główne dla różnych EAN-ów” potwierdzony. Dialog: tryb, konta (liczby), ile miniatur się zmieni / ile zdjęć zniknie,
   notatka BOK (≤ 500 zn.), opcja „podmień też w opisie” (tylko `replace-main`/`replace-at`, domyślnie wyłączona — decyzja 6.2-2 A),
   od 25 ofert wpisanie liczby ofert (`TYPED_CONFIRM_FROM`).
2. Pliki: wersja z białym tłem albo oryginał; > 4 MB albo zły typ → przeglądarka koduje JPEG 92 z dłuższym bokiem ≤ 2560 px
   (limit ciała funkcji Vercel 4,5 MB). Za duży nawet po tym → wszystkie oferty „błąd”, nic nie wysłano.
3. Per konto: `POST /api/ean-photos/upload?accountId&dryRun=false` (bajty; `uploadOfferImageBinary` → upload.allegro.pl) dla
   KAŻDEGO nowego pliku użytego w planach tego konta, tuż przed zapisem jego ofert (Allegro kasuje niewykorzystany plik).
   Ponowienie przy braku odpowiedzi/429/5xx (3 próby). Nieudane wgranie → oferty tego konta „błąd”, pozostałe konta lecą dalej.
4. `POST /api/ean-photos/apply` paczkami po 5 (serwer ≤ 10, budżet 250 s): `resolveTarget` zamienia `new:N` na adresy TEGO konta.
   Serwer (`lib/ean-photo-apply.ts`): walidacja (adresy tylko `https://*.allegroimg.com`, bez duplikatów, ≥ 1) → świeży odczyt →
   galeria ≠ `expected` (plan z podglądu) → `stale`, nic nie zapisano → `dryRun` → kopia `image-backup` (powód `ean-photo`; bez
   kopii brak zapisu) → `patchOfferImages` → `ok` tylko gdy zbiór I kolejność zgodne (inaczej `pending`) → opis (gdy zaznaczono:
   `descriptionReplacements` po `imageId`, `replaceDescriptionImage` na każdej pozycji, odczyt potwierdzający; porażka opisu NIE
   unieważnia galerii) → odczyt końcowy: `offerFingerprint` (tytuł, cena, format, kategoria, parametry, opis; bez stanu i statusu)
   → `otherChanged` → `patchIndex` → wynik do historii (`ean-photo-op.{id}` + `ean-photo-ops`).
5. Klient: 4xx z trasy = odmowa całego żądania przed zapisem → „błąd”; 5xx/brak odpowiedzi = „niepotwierdzone” (nie wiadomo).
   „Przerwij” zatrzymuje kolejne paczki/konta (bez przerywania żądania w locie). Po końcu: toast z licznikami, zmienione oferty
   ODZNACZONE (drugi przebieg nie powtórzy zmiany po cichu), odświeżenie odczytu, odświeżenie historii.
6. Krok 4 „Historia zmian” (`components/ean-photo-history.tsx`): operacje (data, tytuł, tryb, liczniki), szczegóły: notatka, pliki,
   każda oferta z wynikiem, komunikatem, opisem, „inne pola”, miniaturami przed → po. „Cofnij” (oferta) / „Cofnij całą operację”
   po dialogu → `POST /api/ean-photos/undo` (≤ 10/żądanie): `undoCheck` — galeria = opublikowana (zbiór) → `restoreOfferImagesFromBackup`
   z kopią tej operacji (dokładnie do listy sprzed zmiany, z ponownym wgraniem spod adresu, gdy Allegro odrzuci stary) + cofnięcie
   opisu tylko na pozycjach, gdzie nadal jest nasze zdjęcie; galeria zmieniona później → `stale`, nic nie robimy; już jak przed →
   pominięte. Wynik zapisywany w pozycji (`undo`).

### Zmiany poza nowymi plikami
- `lib/allegro.ts` `getAllegroConfig`: `uploadBase` też korzysta z `ALLEGRO_API_BASE_OVERRIDE` (TYLKO sandbox + adres lokalny —
  produkcja nie wchodzi w tę gałąź), żeby wgrywanie dało się sprawdzić na atrapie.
- `types/index.ts`: `ImageBackupEntry.reason` += `"ean-photo"` (przywracanie traktuje jak `replace` — dokładnie do kopii).
- Atrapa: wgrywanie binarne (`binaryUploads()` z tokenem konta, `uploadBinaryFail`), tryb PATCH `reorder`.

### Jak sprawdzono
- `tests/ean-photo-publish.test.js` — **50**; `tests/ean-photo-apply.test.js` — **16** scenariuszy (2 konta: dryRun wgrania, 415/400/413,
  osobny adres na każde konto; dryRun zapisu bez historii; zapis z opisem — galeria, opis, tekst nietknięty, kopia `ean-photo`, historia
  z notatką; indeks dogonił; `stale` bez zapisu i bez kopii; `reorder` → `pending`; 422 → błąd; walidacja adresów/duplikatów/pustej
  galerii/konta, 11 ofert → 400; historia; cofnięcie próbne; „Cofnij” galerii i opisu + drugi raz pominięte; cofnięcie po późniejszej
  zmianie → `stale` bez zapisu; zapisy wyłącznie `/sale/images` i PATCH ofert).
- Przeglądarka (izolacja, atrapa 2 kont, prawdziwe zdjęcia allegroimg): dialog (konta, liczniki, notatka, opis), publikacja 3 ofert na
  2 kontach → 3/3 „zmieniono”, w ofercie konta B podmienione zdjęcie w opisie, zmienione oferty odznaczone; historia z notatką;
  „Cofnij” jednej oferty (galeria + opis) i całej operacji → „cofnięto 3”; 375 px bez przewijania w poziomie; serwer bez błędów.
- Pełne testy (czysta logika 1629, serwerowe 199 + regresja), `tsc`, lint, czysty build (`/` 170 kB).

### Niesprawdzone na żywym Allegro (pierwsza publikacja = test; zacząć od JEDNEJ oferty)
- czy adres pliku wgranego binarnie na konto przyjmuje PATCH `images` tego konta (na produkcji to samo robi podmiana w zakładce 04 — działa),
- zachowanie oferty z kartą `trustedContent` ∋ `images` (oznaczamy jako zablokowane — czy Allegro odrzuca, czy nadpisuje),
- kolejność po zapisie (czy Allegro nie przestawia zdjęć karty przed nasze) — raport pokaże „niepotwierdzone”.

## 4h. Pierwsza publikacja na produkcji (12.10) — fałszywe „niepotwierdzone” i poprawka (WDROŻONA: `100f847` = `dpl_GDLF5EMaN2EhrEjsvDGJqn18LqyF`)

**Przebieg:** EAN OLIVIA GARDEN Healthy Hair Ionic Paddle Large Brush, 3 oferty na 3 kontach (Perfumeria 18991775324,
DrogeriaPrymulka 18708073773, TagoMago 18991526642), tryb „Nowe zdjęcie główne”. Użytkownik: miniatura zmieniła się na każdym
koncie. Raport: 3 × „niepotwierdzone”. Logi `[cleanup] PATCH images bez potwierdzenia`: Perfumeria i TagoMago `wyslano: 2,
poZapisie: 3`, Prymulka `wyslano: 3, poZapisie: 3` (zbiór adresów różny); Prymulka dodatkowo `otherChanged: opis`.
**Przyczyna (wg użytkownika):** „nowe” zdjęcie było wzięte z galerii — plik był już w bazie Allegro. Allegro rozpoznało go
i ułożyło galerię po swojemu (dołożona kopia / inny adres), a `patchOfferImages` porównuje pełne adresy co do znaku.
Dokładnych adresów nie mamy (logi nie miały list; historia ma, ale bez logowania agent jej nie przeczyta) — od tej poprawki
log `[ean-photos] galeria po zapisie inna niż wysłana` zawiera listy `przed` / `wyslano` / `poZapisie`.
❓ Zmiana OPISU w Prymulce bez naszego udziału (opcja opisu nie była użyta przy niepotwierdzonej galerii) — przyczyna nieznana;
następnym razem log pokaże, czy się powtarza.

**Poprawka:**
- `verifyGallery` (`lib/ean-photo-publish.ts`, czysta): porównanie po `imageId` — `exact` / `extra` (nasze zdjęcia są, miniatura
  i kolejność nasze, Allegro coś dołożyło → „zmieniono” z ostrzeżeniem i liczbą dołożonych) / `mismatch` (brak naszego, inna
  miniatura, inna kolejność → „niepotwierdzone” z konkretnym powodem). `applyOfferPhotos` ocenia wynik tą funkcją, nie
  `outcome.confirmed` (`patchOfferImages` bez zmian).
- Krok 3: ostrzeżenie, gdy nowy plik to zdjęcie z galerii którejś z ofert (pHash miniatur `s80`, ≤ 6 bitów z 64, do 300 zdjęć,
  pamięć w sesji) — „Allegro może dołożyć kopię zamiast potraktować je jak nowe”.
- Atrapa: tryby PATCH `slug` i `extra` (`extraImage`); testy: `ean-photo-publish` 63 (+13), `ean-photo-apply` 18 (+2,
  w tym „Cofnij” po dołożonym zdjęciu).

## 4i. Zdjęcia z OPISU trzymają galerię (09.11) — galeria i opis jednym zapisem (WDROŻONE 09.11: `c76baee` = `dpl_84AgqTF2RE5848MDZfC8fuFKFGXz`)

**Zgłoszenie:** po podmianie pierwszego zdjęcia miniatura się zmienia, ale kolejne stare zdjęcia zostają. Przy „Zastąp całą
galerię” (stary przód + tył, nowy tylko przód) tył zostaje w galerii, a w opisie dalej są stare zdjęcia — trzeba je zmieniać ręcznie.

**Przyczyna (logi produkcji 09.11, 08:22 i 08:59 UTC, + strona oferty):** Oway Soothing Remedy (EAN 8029352236907), 3 oferty na
3 kontach (18990511305, 18982412109, 18990069793): `przed: [stare]`, `wyslano: [nowe]`, `poZapisie: [nowe, stare]`, `ocena: extra`.
Stare zdjęcie było w OPISIE oferty. **Reguła Allegro: każde zdjęcie z opisu jest też w galerii — brakujące Allegro dokłada na koniec
`images`.** To samo tłumaczy „dołożone poprzednie zdjęcie” z 12–14.10 (OLIVIA GARDEN, WIBO; §4h) — domysł „zdjęcie z karty
produktu” był tam błędny. Dawna opcja „podmień w opisie” działała tylko w `replace-main`/`replace-at`, była domyślnie wyłączona
(§4f pkt 2) i szła DRUGIM zapisem, po galerii.

**Decyzje użytkownika (09.11, zastępują §4f pkt 2):** przy „Zastąp całą galerię” z mniejszą liczbą nowych zdjęć nadmiarowe stare
znikają z opisu (tekst zostaje); zmiana zdjęć w opisie domyślnie WŁĄCZONA (nowy klucz sesji `ean.editor.descSync`).

**Co zmieniono:**
- `lib/ean-photo-plan.ts` (czyste): `planDescription` — zdjęcie opisu, którego plik znika z galerii, dostaje nowe z tej samej pozycji
  galerii; brak nowego na tej pozycji → znika z opisu; gdyby opis został bez zdjęć, pierwsze dostaje nowe główne. `descriptionHeld` —
  co zostanie w galerii przy niezmienianym opisie (podgląd, pieczątka „O”); `summarizePlans` liczy `descriptions` i `heldImages`.
- `lib/ean-photo-publish.ts` (czyste): `resolveDescriptionActions` (`new:N` → adres na koncie; brak = odmowa), `applyDescriptionActions`
  (na świeżym opisie, po `imageId`; pusta sekcja znika), `descriptionByFile` (porównanie opisu „po pliku”). Usunięte
  `descriptionPairs`, `descriptionReplacements`.
- `lib/ean-photo-apply.ts`: przy zmianie opisu kopia opisu (`description-backup…`, powód `image`), potem PATCH `images` +
  `description` RAZEM (`patchGalleryWithDescription`: limit 60 s, 4xx = odmowa całości, 5xx / brak odpowiedzi → rozstrzyga odczyt,
  drugi odczyt po 2,5 s, bez ponawiania zapisu). Bez zmiany opisu — jak dotąd `patchOfferImages`. Walidacja: nowe zdjęcie opisu
  musi być w galerii docelowej. Opis z nieznanym elementem nie jest zmieniany (`descUnsupported`, podgląd to mówi). `extraMessage`
  rozpoznaje zdjęcia z opisu; log `[ean-photos] galeria po zapisie…` ma `wOpisie` i `opisZmieniany`.
- „Cofnij”: wpis z kopią opisu → galeria i opis wracają RAZEM jednym PATCH-em, tylko gdy oba są nadal nasze (odcisk opisu po
  pliku), z kopiami `before-restore` obu pól. Stare wpisy (opis zmieniany osobno) — najpierw opis, potem galeria.
- `lib/ean-photo-prepare.ts`: `descImages`, `descUnsupported` do podglądu. Trasa `apply` przyjmuje `newUrl: null` (usunięcie z opisu).
- UI krok 3: opcja „Zmień też zdjęcia w opisie” przy wyborze trybu (poza „Wstaw na pozycję”), wiersz „W opisie: przed → po”,
  ostrzeżenie o zdjęciach zatrzymanych przez opis; dialog liczy oferty ze zmianą opisu. Historia: liczba podmienionych i usuniętych.
- Atrapa: `descriptionImagesInGallery` (reguła Allegro), 422 opisu odrzuca cały PATCH.

**Jak sprawdzono:** `ean-photo-plan` 135, `ean-photo-publish` 67, `ean-photo-apply` 32, `ean-photo-prepare` 10; `npm test` całość,
`tsc`, lint, build — zielone. Test 29 (kolejność cofania starego wpisu) sprawdzony odwróceniem kodu — łapie błąd. Przeglądarka
w izolacji: `scripts/ean-photos/run-ui-test.sh` (pełny serwer na atrapie z regułą Allegro, 2 konta, przód + tył w galerii i opisie)
— 28/28: podgląd opisu, opcja domyślnie włączona, ostrzeżenie po wyłączeniu, publikacja 2 ofert (galeria = nowe zdjęcie; w opisie
przód podmieniony, tył usunięty, tekst nietknięty), historia, „Sprawdź bez zapisu”, „Cofnij” (galeria i opis jak przed), 375 px.

**Niesprawdzone na żywym Allegro (pierwsza publikacja = test; zacząć od JEDNEJ oferty):** czy PATCH `images` + `description`
razem przechodzi (05 i 07 wysyłają sam opis) i daje galerię `exact`; czy Allegro nie przerabia opisu tak, że odcisk się nie
zgadza (wtedy „niepotwierdzone”, a „Cofnij” odmawia — bez szkody). Oferty Oway poprawione 09.11 ręcznie — sprawdzić.
❓ Ta sama reguła może tłumaczyć zdjęcia „wracające” w 04 (`docs/AUDYT_04_USUWANIE_2026-11-03.md`, oferta 18484251898) —
sprawdzić, czy są w opisie.

## 6. ETAP 3 — PLAN (✅ ZROBIONY 12.10 — wynik w §4f; zostawione jako historia)

Zakres ze zlecenia: widok zmiany zdjęć dla wybranego EAN-u (z wyniku po ofercie ALBO z grupy linii) — porównanie,
4 tryby, białe tło, wybór ofert, podgląd „przed → po”, bramka „jedno zdjęcie główne = jeden EAN”.
🔴 **Etap 3 NIC nie zapisuje w Allegro** (publikacja, upload, kopie, „Cofnij”, historia = etap 4). Pliki i wyniki
obróbki żyją tylko w pamięci przeglądarki (jak w zakładce 08, decyzja 11.8-6 A).

### 6.1 Kroki wykonawcze
1. **Czysta logika `lib/ean-photo-plan.ts`** (+ `tests/ean-photo-plan.test.js`, dopisać do `tests/tsconfig.json`):
   - `planGallery(current: string[], change, newRefs)` → nowa lista zdjęć dla 4 trybów:
     `replace-main` (pozycja 1), `replace-at` (wskazana pozycja / wskazane zdjęcie po `imageId`), `insert-at`
     (pozycja, reszta przesunięta), `replace-all` (nowy zestaw w kolejności wgrania);
   - walidacja: min. 1 zdjęcie, limit galerii (16 konto firmowe / 10 zwykłe — **łącznie ze zdjęciami karty produktu**
     `catImgs`), brak duplikatów, pozycja w zakresie, oferta, której galeria to same zdjęcia karty → pomiń;
   - „przed → po”: które pozycje się zmieniają (do podglądu i podsumowania „zmienisz X ofert na Y kontach”);
   - bramka EAN: `mainPhotoConflicts(assignments)` — to samo zdjęcie główne (SHA-256 pliku) przypisane do RÓŻNYCH EAN-ów
     → wymaga dodatkowego potwierdzenia (zasada bezpieczeństwa ze zlecenia).
2. **Odczyt na żywo przed podglądem** — nowa trasa tylko-odczyt, np. `POST /api/ean-photos/prepare { refs }` (≤ 60, jak
   `refresh`): dla każdej oferty `GET /sale/product-offers/{id}` (aktualna galeria `images`, `catImgs`, status,
   `productId`) + **`trustedContent` karty produktu** (`GET /sale/products/{productId}`, pamięć per produkt):
   `paths` zawiera `images` → oferta „zablokowana przez kartę produktu” (bez checkboxa, z wyjaśnieniem), 403 katalogu →
   „niepewne”. Indeks NIGDY nie jest źródłem prawdy dla zmiany (§2.6, §4.2).
3. **UI `components/ean-photo-editor.tsx`** (otwierany przyciskiem „Zmień zdjęcia” — dziś wyłączony w
   `components/ean-search-panel.tsx`, w wyniku po ofercie i w każdej grupie linii):
   - przeciągnij i upuść / wybór plików (kilka naraz; JPEG/PNG/WEBP, sprawdzenie wymiarów: dłuższy bok ≥ 500 px,
     ≤ 26 Mpx — jak `ALLEGRO_IMAGE_TYPES` i walidacja w zakładce 04);
   - wybór trybu (4) + pozycji/zdjęcia do podmiany (kliknięcie kafla w galerii);
   - **„Białe tło”**: Worker `lib/thumbnail-fix-worker.ts` (`FixJob.url` = `URL.createObjectURL(plik)` — worker robi
     `fetch(url)`, `blob:` działa), podgląd przed/po + wynik kontroli jakości (`qc.passed`, ostrzeżenia); model IS-Net
     tylko za zgodą (~205 MB, jak w zakładce 08); użyty wynik = `ProcessedImage.blob` (JPEG 95);
   - lista ofert z checkboxami: **domyślnie zaznaczone wszystkie z tym samym EAN-em**, „prawdopodobne” NIEzaznaczone,
     zablokowane/zakończone bez checkboxa;
   - podgląd per oferta „przed → po” (miniatury galerii, zmienione pozycje wyróżnione) + podsumowanie;
   - przycisk „Opublikuj” WYŁĄCZONY z dopiskiem „etap 4”.
4. Testy, `tsc`, lint, build, sprawdzenie w przeglądarce w izolacji (atrapa: `scratchpad` sesji 09.10 nie przetrwa —
   wzór atrapy 2 kont w §4d; atrapa musi obsłużyć `GET /sale/products/{id}` z `trustedContent` — dopisać opcję w
   `tests/helpers/allegro-mock.js`), wpis `config/changelog.ts`, wdrożenie TYLKO za zgodą.

### 6.2 Pytania do użytkownika (zadać na starcie jako A/B z rekomendacją — nie blokują pracy nad 6.1.1)
1. Podmiana zdjęcia głównego: stare zdjęcie główne **A** znika z galerii / **B** zostaje na końcu galerii
   (rekomendacja: A — BOK przysyła AKTUALNE zdjęcie, stare jest nieaktualne; w zakładce 08 było P-4 „oryginał zostaje”,
   ale tam chodziło o tło, nie o nieaktualny produkt).
2. Zdjęcie w OPISIE (osobne pole, np. oferta 14000639513 ma tam kopię zdjęcia): opcja „podmień też w opisie”
   **A** w etapie 4, domyślnie wyłączona / **B** pominąć (rekomendacja A; mechanizm `replaceDescriptionImage` istnieje).
3. Białe tło: **A** tylko na żądanie (przełącznik) / **B** automatycznie, gdy wykrywacz z zakładki 08 uzna tło za niebiałe
   (rekomendacja: A + podpowiedź „tło nie jest białe” z `lib/thumbnail-heuristics.ts`).

### 6.3 Ryzyka do pamiętania
- `trustedContent` czytamy z KARTY produktu (`GET /sale/products/{id}`), nie z oferty; uprawnienia katalogu mogą dać 403.
- Limit 16 liczy zdjęcia karty produktu doklejone do galerii (`catImgs`).
- Etap 4: `patchOfferImages` potwierdza ZBIÓR, nie kolejność (`orderMatches`) — przy zmianie kolejności trzeba sprawdzać
  kolejność wprost (`docs/THUMBNAIL_FIX.md` §7); upload osobno na każde konto (§2.4).

## 5. Instrukcja obsługi i wyniki testu
(uzupełniane w kolejnych etapach)
