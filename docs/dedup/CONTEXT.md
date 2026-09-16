# CONTEXT.md — Duplikaty ofert (Faza 1: Rekonesans)

Utrwalona wiedza o projekcie na potrzeby funkcji **wykrywania zduplikowanych ofert**.
Czytaj w całości po każdym `/clear`. Ostatnia aktualizacja: **2026-08-12**.

Legenda pewności:
- ✅ **SPRAWDZONE W KODZIE** — przeczytane w tym repo, z numerem linii.
- 📗 **SPRAWDZONE W DOKUMENTACJI ALLEGRO** — potwierdzone w oficjalnych źródłach (linki na końcu).
- ❓ **NIEZWERYFIKOWANE** — wymaga sprawdzenia na realnych danych. Nie opieraj na tym decyzji.

---

## 2.1. Struktura projektu i sposób uruchomienia

| Element | Ustalenie |
|---|---|
| Framework | ✅ Next.js **14.2.23**, App Router (`app/`) |
| Język | ✅ TypeScript, `strict: true` (`tsconfig.json`) |
| UI | ✅ Tailwind + shadcn/ui (`components/ui/`), `lucide-react`, `sonner` (toasty) |
| Menedżer pakietów | ✅ npm (`package-lock.json`) |
| Punkt wejścia UI | ✅ `app/page.tsx` → `components/main-tabs.tsx` (5 zakładek) |
| Punkty wejścia API | ✅ `app/api/**/route.ts` (Route Handlers). Konwencja: `export const dynamic = "force-dynamic"` + `export const maxDuration = 60…300` |
| Jedyna zewn. zależność „ciężka" | ✅ `xlsx` (SheetJS) — import ID z arkuszy, ładowany dynamicznie |

### Komendy
```bash
npm run dev                 # serwer developerski
npm run build               # build produkcyjny (wymagany przed wdrożeniem)
npx tsc --noEmit            # kontrola typów
npx next lint               # łapie osierocone importy
npx tsc -p tests/tsconfig.json && node tests/description-logic.test.js   # 111 testów logiki
```

**Testy: BEZ frameworka** — czysty Node + `assert`. ✅ `tests/tsconfig.json` ma **jawną listę `files:`**
(`lib/allegro-description-html.ts`, `lib/description-edit.ts`, `lib/description-diff.ts`,
`lib/description-template.ts`, `lib/parse-offer-ids.ts`) i kompiluje do `tests/out/` (w `.gitignore`).
→ **Nowy czysty moduł logiki MUSI zostać dopisany do `files:`**, inaczej testy go nie zobaczą.
Wzorzec testów: `tests/description-logic.test.js` — funkcja `test(name, fn)` + licznik, wywoływana Nodem.

### Konfiguracja i zmienne środowiskowe (nazwy, bez wartości)
✅ `.env.local` (w `.gitignore`), na produkcji zmienne w Vercelu.
Nazwy: `ANTHROPIC_API_KEY`, `APP_PASSWORD`, `ALLEGRO_CLIENT_ID`, `ALLEGRO_CLIENT_SECRET`,
`ALLEGRO_REDIRECT_URI`, `ALLEGRO_ENV`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`.

> 🔴 **PUŁAPKA ŚRODOWISKA — najważniejsza dla bezpieczeństwa tej funkcji.**
> ✅ Lokalny `.env.local` ma wypełnione `UPSTASH_REDIS_REST_URL`/`TOKEN`, a `lib/storage.ts:16`
> wybiera Redis, gdy tylko te dwie zmienne istnieją. Oznacza to, że **serwer developerski
> na tym komputerze pracuje na TYM SAMYM magazynie tokenów co produkcja** — czyli na prawdziwych
> kontach Allegro i prawdziwych ofertach. Uruchomienie czegokolwiek „na próbę" lokalnie
> **działa na realnym sklepie**. Lokalnie wolno wyłącznie odczyt i dry-run.
> (`.data/` ma dziś tylko `settings.json` — żadnych lokalnych tokenów.)

---

## 2.2. Warstwa danych (model oferty)

### 🔴 Kluczowe ustalenie: **NIE MA LOKALNEJ BAZY OFERT**
✅ Aplikacja nie przechowuje ofert. Każdy ekran pobiera je na żywo z Allegro i trzyma w stanie
Reacta. Trwały magazyn (`lib/storage.ts` → Upstash Redis na produkcji / pliki `.data/` lokalnie)
zawiera **wyłącznie**:

| Klucz | Zawartość | Plik |
|---|---|---|
| `allegro-accounts` | konta + tokeny OAuth | `lib/token-store.ts` |
| `settings` | klucz Anthropic itp. | `lib/settings-store.ts` |
| `image-backups` | kopie list zdjęć (maks. 500) | `lib/image-backup-store.ts` |
| `description-backups` | kopie opisów | `lib/description-backup-store.ts` |
| cache analizy zdjęć | werdykty vision per URL | `lib/image-analysis.ts` |

**Konsekwencja dla dedupu:** nie ma tabeli ofert do odpytania. Raport duplikatów trzeba
zbudować z danych pobranych z Allegro w trakcie działania, a jeśli ma przetrwać odświeżenie
strony — dopisać własny klucz w `storage.ts` (wzorzec: `image-backup-store.ts`).

### Model oferty, jaki dziś zna aplikacja
✅ `OfferListItem` (`types/index.ts:116`) — to **wszystko**, co aplikacja mapuje z listy ofert:

```ts
{ id, name, status, price?, currency?, stockAvailable? }
```

✅ Mapowanie: `listOffersForAccount` (`lib/allegro.ts:1394`) z `GET /sale/offers`.
Pełne dane oferty pobierają dopiero `getOfferImages` (`lib/allegro.ts:1003`) i
`lib/offer-description.ts` — pojedynczo, przez `GET /sale/product-offers/{id}`.

### 🔴 EAN: **W CAŁYM KODZIE NIE ISTNIEJE**
✅ `grep -i "ean\|gtin"` po `.ts`/`.tsx` daje **jedno** trafienie — słowo „EAN" w prompcie
analizy zdjęć (`lib/image-analysis.ts:91`). Żadnego pola, typu ani mapowania.
→ **Cała ścieżka pozyskania EAN-u jest do napisania od zera.**

### Gdzie EAN żyje w API Allegro (📗 sprawdzone w dokumentacji, NIE zgadywane)

| Źródło | Postać | Uwagi |
|---|---|---|
| **Parametr oferty** ⭐ | `parameters[]`, wpis `id: "225693"` (`name: "EAN"`), `values: [...]`, `valuesLabels: [...]`, `options.isGTIN: true`, `options.identifiesProduct: true` | Dziś **właściwe** miejsce. ISBN = `245669`, ISSN = `245673` |
| Stare pole oferty | `ean` | **Tylko do odczytu**, docelowo **usuwane**: „Pole ean jest tylko do odczytu. Wartość z pola ean podaj w parametrze o id: {id}." |
| Produkt z katalogu | `productSet[].product.id` przy `productSet[].product.idType: "GTIN"` | Gdy ofertę powiązano z produktem po GTIN — wtedy `id` **jest** kodem |
| Parametry produktu | `productSet[].product.parameters[]` | Może nieść ten sam parametr EAN |
| ❌ NIE EAN | `external.id` | Własna sygnatura sprzedawcy. Allegro **zaleca** ją do rozpoznawania ofert — przydatna jako sygnał pomocniczy, ale to nie kod produktu |

> 📗 **`GET /sale/offers` (lista) NIE zwraca EAN-u** — ani `parameters`, ani `productSet`.
> Zwraca: `id, name, category, primaryImage, sellingMode, saleInfo, stock, stats, publication,
> afterSalesServices, additionalServices, external, delivery, b2b, fundraisingCampaign,
> isFulfillment, additionalMarketplaces`.
> → **EAN wymaga jednego `GET /sale/product-offers/{offerId}` NA KAŻDĄ OFERTĘ.** Nie ma zbiorczego
> odpowiednika (`GET /sale/product-offers` w wersji listowej **nie istnieje**).
>
> 📗 `GET /sale/product-offers/{offerId}/parts?include=…` obsługuje dziś **tylko `stock` i `price`**
> (ma za to ≥2× wyższy limit zapytań). Dla EAN-u dziś bezużyteczny — warto obserwować, bo Allegro
> zapowiada kolejne części.

❓ **DO WERYFIKACJI NA REALNYCH DANYCH** (pierwszy dry-run to rozstrzygnie):
1. Czy w ofertach tego sklepu EAN faktycznie siedzi w `parameters[225693]`, czy jeszcze w starym polu `ean`?
   → Rozstrzygnie **rozkład `eanSources`** pokazany w podsumowaniu raportu.
2. Czy oferty powiązane z katalogiem mają własne `parameters`, czy EAN jest tylko w `productSet[].product`?
3. Czy parametr bywa wielowartościowy (`values` > 1 element) i czy trafiają się odstępy/myślniki w kodzie.
4. ✅ **ROZSTRZYGNIĘTE 2026-09-16: NIE ZWRACA.** Pełna oferta oddaje `stock.available`,
   `publication.status` i `external.id`, ale **nie** `stock.sold`, **nie** `stats.*` i **nie**
   `publication.startedAt`. Widać to było w raporcie duplikatów na realnym koncie: „stan: 71"
   i „sygn.: 1005974" miały wartości, a „sprzedaż 30 dni" i „od" pokazywały „—".
   **Naprawa:** `fetchOfferCommerceStats` w `lib/allegro.ts` dociąga te dane z `GET /sale/offers`
   (paczkami po `offer.id`), a `fetchDedupOffers` scala je z ofertą. Krok jest best-effort —
   nieudane pobranie NIE blokuje raportu, tylko zapala ostrzeżenie w UI.
   ~~Czy `GET /sale/product-offers/{id}` zwraca `stats` (obserwujący, wizyty) i `stock.sold`.~~
   Dokumentacja potwierdza je dla `GET /sale/offers` (lista), ale nie dla pełnej oferty.
   Kod czyta je defensywnie (`numberOrNull`), więc brak pola nie psuje niczego — po prostu
   kolumny „obserw.", „wizyty" i „sprzedaż 30 dni" będą puste. Jeśli tak wyjdzie, dane trzeba
   będzie dołożyć z listy ofert (mapowanie `listOffersForAccount` jest już rozszerzone i je zwraca).
> Dlatego ekstrakcja EAN-u ma czytać **wszystkie** znane źródła i **raportować, z którego wzięła** —
> zamiast zakładać jedno (decyzja D-2 w `DECISIONS.md`).

### Dane przydatne do wyboru „keepera" — dostępne TANIO z listy ofert
📗 `GET /sale/offers` zwraca per oferta m.in.:

| Pole | Znaczenie | Czy aplikacja to dziś mapuje? |
|---|---|---|
| `stock.available` | dostępna ilość | ✅ tak (`stockAvailable`) |
| `stock.sold` | 🔴 sprzedaż **z ostatnich 30 dni** (NIE z całego życia oferty) | ❌ nie |
| `stats.watchersCount` | obserwujący | ❌ nie |
| `stats.visitsCount` | wizyty | ❌ nie |
| `publication.startedAt` | faktyczna data publikacji → **wiek oferty** | ❌ nie |
| `publication.status` | ACTIVE / INACTIVE / ACTIVATING / ENDED | ✅ tak |
| `publication.endingAt` / `endedAt` | koniec | ❌ nie |
| `sellingMode.price.amount` | cena | ✅ tak |
| `external.id` | sygnatura sprzedawcy | ❌ nie |
| `saleInfo.biddersCount` | licytujący (tylko aukcje) | ❌ nie |

→ Rozszerzenie mapowania jest **czysto addytywne** (nowe pola opcjonalne w `OfferListItem`),
więc nie rusza istniejących zakładek. To jedyna zmiana w istniejącym pliku, jakiej wymaga
warstwa danych.

> 🔴 **`stock.sold` = 30 dni.** Reguła keepera z zadania („najwięcej sprzedaży") nie ma
> w API Allegro pokrycia w postaci sprzedaży całkowitej. To otwarte pytanie do użytkownika (Q1).

---

## 2.3. Integracja z Allegro

✅ **Oficjalne REST API Allegro**, OAuth 2.0 Authorization Code Flow, wiele kont,
**wyłącznie po stronie serwera** — `lib/allegro.ts` (1762 linie). Tokeny nigdy nie trafiają
do przeglądarki. Media type: `application/vnd.allegro.public.v1+json`.

### Klient HTTP
✅ `allegroFetchByToken(token, path, init, retries = 2)` (`lib/allegro.ts:597`) — **prywatny**:
dokłada `Authorization`/`Accept`, a przy **429** czeka wg `Retry-After` (maks. 30 s) i ponawia.
✅ Publiczna, cienka warstwa dla nowych modułów (`lib/allegro.ts:1734`, :1752):
```ts
allegroFetchForAccount(accountId, pathOrUrl, init)   // token wskazanego konta
readAllegroError(res)                                 // czytelny błąd + `path` pola
```
> Komentarz w kodzie mówi wprost: nowe moduły korzystają z **JEDNEJ** integracji Allegro.
> **Nie buduj drugiego klienta** — dedup używa tych dwóch funkcji.

### Autoryzacja i trwałość tokenów — strefa wysokiego ryzyka
✅ Refresh tokeny Allegro są **jednorazowe** (rotacja). Zapis całego store'a bez blokady gubił
świeżo zrotowany token → trwały `invalid_grant`. Naprawione przez `withLock`
(`lib/storage.ts:106`) + blokadę per konto w `refreshActiveTokens`.
> 🔴 **NIGDY nie odświeżaj tokenów spoza aplikacji** (np. samodzielnym skryptem diagnostycznym) —
> utrata zrotowanego tokenu to nieodwracalne wylogowanie konta.
> ✅ Konto **28945267 (TagoMago)** ma martwy token w Redisie — **nie używaj go do testów.**

### Pobieranie ofert
✅ `listOffersForAccount(accountId, {phrase, statuses, limit, offset})` → `GET /sale/offers`;
`limit` przycinane do 1…1000, filtr `publication.status` (wielokrotny), `name` jako fraza.
✅ Paginacja całego konta robiona **po stronie klienta** — wzorzec `loadAllActiveIds`
(`components/offer-cleanup.tsx:335`): pętla do 100 stron × `limit=1000`, `status=ACTIVE`,
warunek stopu `offers.length === 0 || off >= totalCount`.

### Kończenie / usuwanie oferty — co jest naprawdę możliwe
| Operacja | Endpoint | Odwracalna? | Funkcja w kodzie |
|---|---|---|---|
| **Zakończenie (END)** | `PUT /sale/offer-publication-commands/{uuid}`, `publication.action: "END"`, `offerCriteria: [{type:"CONTAINS_OFFERS", offers}]` | ✅ **TAK** — `ACTIVATE` przywraca | ✅ `changeOffersPublication` (`:1675`) |
| Przywrócenie | to samo, `action: "ACTIVATE"` | — | ✅ ta sama funkcja |
| „Trwałe wyłączenie" | zerowanie stanu (`PUT /sale/offer-quantity-change-commands`, `FIXED 0`) **+** END | trudno odwracalne (trzeba uzupełnić stan) | ✅ `hardEndOffers` (`:1701`) |
| **Trwałe USUNIĘCIE** | — | — | 📗 **NIE ISTNIEJE w API.** Allegro pozwala kasować wyłącznie **szkice** |

✅ Silnik zbiorczy `runOfferCommand` (`:1567`): paczki po **1000** ID, `commandId` = UUID,
polling `taskCount` + `/tasks` (budżet **90 s**, pojedyncze czekanie do 30 s), błędy zbierane
**per oferta** (`fetchCommandTaskErrors`). Nadwyżka raportowana jako „w toku", nie jako sukces.
✅ `prepareOfferIds` (`:1624`) odsiewa duplikaty i nie-cyfry, rzuca gdy pusto.

> ✅ **Dla dedupu operacja bezpieczna i ODWRACALNA już istnieje: `changeOffersPublication(…, "END")`.**
> Nie wolno wymyślać nowej ścieżki usuwania ani sięgać po `hardEndOffers` bez osobnej zgody.

### Limity zapytań
✅ Obsługa **reaktywna**: tylko 429 + `Retry-After` (maks. 30 s, 2 ponowienia) w
`allegroFetchByToken`. Brak proaktywnego throttlingu i brak wykładniczego backoffu.
✅ Współbieżność: `runWithConcurrency(items, limit, worker)` (`lib/concurrency.ts`) —
zachowuje kolejność, wymaga, by worker sam łapał błędy.
✅ `maxDuration` tras: 60 s (`offers`, `cleanup/images`, `optimize`), 120 s (`copy`,
`publication`, `save`), 300 s (`cleanup/*`, `descriptions/*`).
> 🔴 **Skala:** EAN = 1 żądanie na ofertę. Konto z 2000 ofertami = 2000 żądań `GET /sale/product-offers`
> — nie zmieści się w jednym wywołaniu trasy. Pobieranie musi być **stronicowane z przeglądarki**
> (jak `runAnalysis` w `offer-cleanup.tsx` i podgląd w `offer-description-edit.tsx`),
> z paskiem postępu i możliwością przerwania (`AbortController`).
> Koszt finansowy: **zero** — Allegro API jest darmowe.

---

## 2.4. Interfejs / „strona"

✅ Dostęp: wspólne hasło `APP_PASSWORD` (`middleware.ts` + `lib/auth.ts`), sesja w ciasteczku.
✅ Nawigacja: `components/main-tabs.tsx` — pasek 5 zakładek; typ `Tab` (unia stringów) + tablica
`TABS` (`id`, `label`, ikona lucide) + render warunkowy. **Dodanie szóstej zakładki
„Duplikaty ofert" = import + 1 wpis w unii + 1 wpis w `TABS` + 1 linia renderu.**
To naturalne miejsce dla nowej funkcji.

✅ Konwencje zakładki (najbliższy wzorzec: `components/offer-disable.tsx`, 24 KB):
- `"use client"`, `useSettings()` → `allegro.accounts` / `activeId` / `selectAccount`;
- `Card` + `CardHeader/Title/Description/Content`, `Button`, `Input`, `Label`, `Textarea`,
  `Checkbox`, `Badge`, `Separator`, `Select`, `Dialog` z `components/ui/`;
- komunikaty przez `toast` (sonner), **wszystkie teksty po polsku**, odmiana przez `plOffers(n)`;
- pole „ID ofert": import z pliku (`extractIdsFromFile`), `onPaste` z Excela
  (`extractIdsFromPastedText` — obsługuje nagłówek, kolumny, separator tysięcy, adresy ofert;
  zapis wykładniczy `1,23457E+10` **odrzuca z ostrzeżeniem**), licznik + `appendIds`;
- modal „Wybierz z listy" → `GET /api/allegro/offers` (paginacja `PAGE_SIZE = 100`, filtr statusu, fraza);
- `statusBadge(status)` — mapowanie ACTIVE/ENDED/INACTIVE/ACTIVATING na `Badge`;
- akcja groźna → `Dialog` potwierdzenia (stan `confirmAction`), potem raport per oferta.
✅ Wzorce raportu z dry-runem i „Ponów tylko nieudane": `offer-cleanup.tsx`, `offer-description-edit.tsx`.

---

## 2.5. Czego NIE wolno dotykać

| Obszar | Pliki | Dlaczego |
|---|---|---|
| **Dostęp / hasło** | `middleware.ts`, `lib/auth.ts`, `app/api/login`, `app/api/logout`, `app/login` | Jedyna bramka bezpieczeństwa aplikacji |
| **OAuth i tokeny** | `lib/token-store.ts`, `lib/storage.ts` (`withLock`), `app/api/allegro/{auth,callback,accounts,disconnect,status}`, `refreshActiveTokens`/`getValidTokenForAccount` w `lib/allegro.ts` | Tu naprawiono `invalid_grant`; błąd = trwałe wylogowanie kont |
| **Istniejące funkcje `lib/allegro.ts`** | `copyOffer`, `getOfferImages`, `removeOfferImages`, `patchOfferImages`, `uploadOfferImageBinary`, `replaceOfferImage`, `restoreOfferImages`, `changeOffersPublication`, `hardEndOffers`, `runOfferCommand`, `allegroFetchByToken` | Działają na produkcji. **Wolno tylko DODAWAĆ nowe eksporty**, nie zmieniać istniejących |
| **Wystawianie / kopiowanie** | `copyOffer`, `app/api/allegro/copy`, `components/offer-copy.tsx` | Tworzy oferty; 422 kosztowało już jedną diagnozę |
| **Zdjęcia** | `app/api/cleanup/*`, `lib/image-analysis.ts`, `lib/image-backup-store.ts`, `lib/export-cleanup.ts`, `components/offer-cleanup.tsx` | Podmiana zdjęć potwierdzona na realnej ofercie |
| **Opisy** | `lib/allegro-description-html.ts`, `lib/offer-description.ts`, `lib/description-*.ts`, `app/api/descriptions/*`, `components/offer-description-edit.tsx`, `components/description-visual-editor.tsx` | Bramka „obrazy w opisie muszą zostać identyczne" i wierność round-trip HTML |
| **Ścieżki AI** | `lib/anthropic.ts`, `lib/image-analysis.ts`, `lib/description-ai.ts`, `config/models.ts`, `app/api/optimize`, `app/api/cleanup/analyze`, `app/api/descriptions/preview` | Kosztują pieniądze. **Dedup nie dotyka ich w ogóle — zero LLM** |
| **Istniejące testy** | `tests/description-logic.test.js` (111 testów) | Wolno tylko dopisywać |

Zmiany w istniejących plikach dopuszczone dla tej funkcji (absolutne minimum):
1. `components/main-tabs.tsx` — dodanie zakładki (4 linie).
2. `types/index.ts` — nowe typy + **opcjonalne** pola w `OfferListItem`.
3. `lib/allegro.ts` — **tylko nowe** eksporty (pobranie EAN + rozszerzone mapowanie listy).
4. `tests/tsconfig.json` — dopisanie nowego czystego modułu do `files:`.
5. `CLAUDE.md` — sekcja „Duplikaty ofert — zasady stałe".

---

## Źródła (dokumentacja Allegro)
- [Allegro Developer Portal — dokumentacja](https://developer.allegro.pl/documentation)
- [Parametr GTIN w ofertach oraz produktach](https://developer.allegro.pl/news/parametr-gtin-w-ofertach-oraz-produktach-PgPzK2z78Hj) — id EAN **225693**, `options.isGTIN`, pole `ean` tylko do odczytu
- [allegro/allegro-api#3373 — GTIN parameter in offers and products](https://github.com/allegro/allegro-api/issues/3373)
- [GET /sale/product-offers/{offerId}/parts](https://developer.allegro.pl/news/get-sale-product-offers-offerid-parts-pobierz-wybrane-elementy-oferty-aMoB3nZk3Iv) — dziś tylko `stock` i `price`
- [Zarządzanie ofertami](https://developer.allegro.pl/tutorials/jak-zarzadzac-ofertami-7GzB2L37ase) — `stock.sold` = **30 dni**, `stats`, `publication`
