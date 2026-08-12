# CLAUDE.md — Ofertator Primavera

Kontekst dla Claude Code. Przeczytaj w całości przed pracą nad tym repo.
Ostatnia aktualizacja: **2026-08-12**.

## Czym jest projekt
Wewnętrzne narzędzie webowe (**Next.js 14 App Router, TypeScript, Tailwind + shadcn/ui**) do zarządzania ofertami Allegro dla sklepu **beauty/perfumeria** (rynek PL; w asortymencie są też produkty erotyczne — Satisfyer, DORCEL). Działa na **produkcji (Vercel)**, za wspólnym hasłem.

Pięć zakładek (`components/main-tabs.tsx`):
1. **Optymalizacja tytułów** — tytuły SEO przez Anthropic API (`components/title-optimizer.tsx`, `/api/optimize`).
2. **Kopiowanie ofert** — duplikacja oferty między kontami z wyborem pól (`components/offer-copy.tsx`, `/api/allegro/copy`, `copyOffer` w `lib/allegro.ts`).
3. **Wyłączanie ofert** — masowe kończenie / przywracanie / trwałe wyłączenie (`components/offer-disable.tsx`, `/api/allegro/publication` + `/offers`).
4. **Analiza zaśmieconych ofert** — mimo nazwy to dziś **pełne zarządzanie zdjęciami oferty**: analiza modelem vision (płatna), a obok tego **darmowe** wczytanie galerii („Wczytaj zdjęcia (bez analizy)"), usuwanie checkboxami i **podmiana zdjęcia plikiem z dysku** — także zdjęcia z treści opisu (`components/offer-cleanup.tsx`, `/api/cleanup/*` + `/api/descriptions/replace-image`).
5. **Edycja opisów** — masowa edycja opisów: tryb bez API (znajdź-i-zamień, sekcje, szablon) albo tryb AI, z ochroną nazwy/linii/koloru (`components/offer-description-edit.tsx`, `/api/descriptions/*`).

## Architektura
- **Allegro = SERVER-ONLY** (`lib/allegro.ts`): OAuth2, wiele kont, tokeny NIGDY nie trafiają do przeglądarki.
- **Tokeny/konta**: `lib/token-store.ts` na `lib/storage.ts` → **Upstash Redis** (produkcja) lub `.data/` (lokalnie), wybór automatyczny.
- **Anthropic**: `lib/anthropic.ts` (tytuły) + `lib/image-analysis.ts` (vision) + `lib/description-ai.ts` (opisy). Klucz w env lub `.data` przez `settings-store.ts`; `resolveApiKey` jest eksportowane i wspólne.
- **Dostęp**: `APP_PASSWORD` (`middleware.ts` + `lib/auth.ts`), sesja w ciasteczku. Puste hasło = otwarte.
- **Współbieżność**: `lib/concurrency.ts`. **Parser ID**: `lib/parse-offer-ids.ts` — poza importem z pliku obsługuje też **wklejanie kolumny z Excela** (`extractIdsFromPastedText`, podpięte przez `onPaste` we WSZYSTKICH trzech polach ID: Wyłączanie, Analiza, Edycja opisów). Radzi sobie z nagłówkiem, wieloma kolumnami (tabulatory), separatorem tysięcy (w tym twardą spacją), cudzysłowami z CSV, kilkoma ID w linii i pełnymi adresami ofert (bierze OSTATNI ciąg ≥8 cyfr).
  > ⚠️ Skrócony zapis Excela (`1,23457E+10`) jest **rozpoznawany i ODRZUCANY z ostrzeżeniem**, nigdy odtwarzany — z takiego zapisu nie da się odzyskać pełnego numeru, a „prawie dobre" ID trafiłoby w CUDZĄ ofertę. Wykrywanie działa na poziomie całej linii, bo przecinek jest jednocześnie separatorem komórek (test: „zapis wykładniczy jest raportowany").
  > Gdy w schowku nie ma nic, co przypomina ID, `onPaste` **nie robi `preventDefault`** — zwykłe wklejanie tekstu działa normalnie. **Eksport CSV/XLSX**: `lib/export-cleanup.ts`.
- **Modele**: `config/models.ts` — `STATIC_MODELS` (tytuły), `VISION_MODELS` (analiza zdjęć) i `DESCRIPTION_MODELS` (edycja opisów, domyślnie Haiku 4.5). Każda lista ma własną białą listę walidowaną na serwerze.
- **Opisy ofert**: `lib/allegro-description-html.ts` (podzbiór HTML Allegro — normalizacja + walidacja), `lib/offer-description.ts` (GET/PATCH `description`), `lib/description-edit.ts` (tryb bez API + ochrona wariantów), `lib/description-ai.ts` (tryb AI), `lib/description-diff.ts` (diff), `lib/description-backup-store.ts` (kopie opisów).

---

## 💰 KOSZTY API — czytaj przed każdą zmianą w analizie zdjęć

Kredyty Anthropic **skończyły się raz** przez masową analizę. Co płatne:

| Funkcja | Wywołania | Koszt |
|---|---|---|
| **Analiza zaśmieconych ofert** | 1 **na każde ZDJĘCIE** | ~$9/1000 zdjęć (Sonnet 5), ~$4/1000 (Haiku 4.5), ~$13/1000 (Sonnet 4.6) |
| **Edycja opisów — tryb AI** | 1 **na OFERTĘ** (tylko podgląd) | ~$0,80/100 ofert (Haiku 4.5), ~$1,60/100 (Sonnet 5), ~$4/100 (Opus 4.8) |
| **Edycja opisów — tryb bez API** | — | **0** (czysta logika lokalna) |
| **Optymalizacja tytułów** | 1 na tytuł | ~$0,002/tytuł |
| Kopiowanie / Wyłączanie ofert | — | **0** (tylko Allegro API, darmowe) |
| `/api/models` (`GET /v1/models`) | przy każdym otwarciu apki | **0** (nie zużywa tokenów) |

Skala: analiza **jednej oferty** (~6 zdjęć) ≈ koszt **40 tytułów**. Jedno zdjęcie to ~1400 tokenów obrazu + ~1800 tokenów promptu.

> ⚠️ **NIEROZWIĄZANE RYZYKO**: przycisk „Analizuj wszystkie oferty z konta" (`handleAnalyzeWholeAccount`) wczytuje wszystkie aktywne oferty i **NATYCHMIAST startuje analizę** — bez potwierdzenia, bez pokazania kosztu, bez limitu. 500 ofert = ~$39, 2000 ofert = ~$155. **To pierwszy punkt do naprawy.**

---

## Kluczowe decyzje i wdrożenia (są NA PRODUKCJI)

### 1. Fix `invalid_grant` (trwałość tokenów Allegro)
Refresh tokeny Allegro są JEDNORAZOWE (rotacja). Zapis całego store'a (read-modify-write) gubił świeżo zrotowany token przy równoległych zapisach → trwały `invalid_grant`. Naprawa: `withLock` w `lib/storage.ts` (blokada Upstash / mutex lokalnie) serializuje zapisy; `refreshActiveTokens` w `lib/allegro.ts` ma blokadę per-konto + double-check.
> ⚠️ **PENDING**: konto `user_name` **28945267** (TagoMago) ma martwy token w Redisie — trzeba je RAZ przelogować w UI („Zaloguj kolejne konto"). Nie używaj go do testów.

### 2. Sekcja „Wyłączanie ofert"
- `listOffersForAccount` → `GET /sale/offers` (filtr statusu/nazwy, paginacja) — modal „Wybierz z listy".
- `changeOffersPublication(END|ACTIVATE)` → `PUT /sale/offer-publication-commands/{uuid}`.
- `hardEndOffers` („Trwałe wyłączenie") → zeruje stan (`PUT /sale/offer-quantity-change-commands`, `FIXED 0`) **+** END.
- Wspólny silnik `runOfferCommand` (paczki po 1000, polling `taskCount` + `/tasks`, budżet czasu 90 s pod `maxDuration`); `allegroFetchByToken` ponawia przy 429 (Retry-After).
- Import ID: `.csv/.txt` własny parser (detekcja separatora/nagłówka), `.xlsx/.xls` przez **SheetJS**. Polska odmiana `plOffers`.

### ⚠️ WAŻNE ograniczenie Allegro (potwierdzone w dokumentacji)
Allegro **NIE pozwala trwale usunąć wystawionej oferty przez API** — kasować można tylko szkice. `END` jest **ODWRACALNE**. Dlatego „Trwałe wyłączenie" = zero stanu + END.

### 3. Redesign UI „perfumeria editorial"
Tokeny w `app/globals.css`: porcelana + bakłażan + akcent **orchidea/śliwka** + sygnaturowy **szampan** (light i dark). Fonty (`app/layout.tsx`, next/font, `latin-ext`): **Fraunces** (nagłówki), **Manrope** (UI), **JetBrains Mono** (ID/dane). `tailwind.config.ts`: fontFamily, kolor `champagne`, cienie `soft/card/lift`. `Button` ma wariant `success`.

### 4. ✅ NAPRAWA „Kopiowanie ofert" (działa, potwierdzone na produkcji)
**Objaw**: `Request contains invalid data. Contact the application author.` — HTTP **422**, `JsonMappingException`.
Mechanizm `copyOffer` to „GET oferty → okrój → POST": odsyłał surowe dane z GET, których POST nie przyjmuje. Dwie przyczyny, obie naprawione:

1. **`productSet`** — GET zwraca PEŁNY obiekt produktu (nazwa, kategoria, parametry, obrazy z katalogu), a `POST /sale/product-offers` oczekuje **tylko referencji `product: { id }`**. Naprawa: `sanitizeProductSetForCreate`.
2. **`images`** — wysyłane jako obiekty `{ url }`, a Allegro wymaga **tablicy URL-i (STRINGÓW)**. Objaw: `path: images[0]`, „Message is not readable". To ta sama zasada co w analizie zdjęć.

Dodatkowo: `COPY_STRIP_FIELDS` rozszerzone o `warnings`, `aiCoCreatedContent`, `additionalMarketplaces`, `sizeTable`, `compatibilityList`, `promotion`, `external`, `b2b`; `sellingMode`/`stock` okrojone do pól wejściowych (bez read-only jak `stock.sold`); `extractAllegroErrors`/`formatAllegroErrors` zachowują `path` do pola + `console.error` z pełnym kontekstem (to dało diagnozę).

**Zdiagnozowane, ale NIENAPRAWIONE niedociągnięcia kopiowania:**
- `editUrl` = `allegro.pl/oferta/{id}` → **404 dla szkicu** (szkic nie ma strony publicznej).
- Przy „Opublikuj od razu" Allegro zwraca często `INACTIVE`/`ACTIVATING` (aktywacja jest asynchroniczna) → UI kłamie „Utworzono jako szkic". Ta ścieżka jest **nieprzetestowana**.
- Gdy WSZYSTKIE uploady obrazów padną, leci `images: []` → Allegro odrzuci (min. 1 zdjęcie). Brak zabezpieczenia.
- `delivery` ginie całkowicie bez `shippingRates.id` (razem z czasem wysyłki).
- `fetchNamedCollection` **nie stronicuje** → dopasowanie po nazwie może chybić przy długiej liście cenników/polityk.
- Obrazki w opisie: gdy przeładowanie padnie, zostaje **stary URL** z konta źródłowego, bez ostrzeżenia.
- Wszystko sekwencyjnie (GET + N uploadów + do 8 pobrań kolekcji + POST), mimo dostępnego `lib/concurrency.ts`.
- **Brak masowości** — jedno ID na raz (w odróżnieniu od „Wyłączania").

### 5. ✅ NOWA zakładka „Analiza zaśmieconych ofert" (na produkcji)
Pliki: `lib/image-analysis.ts`, `lib/image-backup-store.ts`, `lib/export-cleanup.ts`, `components/offer-cleanup.tsx`, `app/api/cleanup/{analyze,images,remove,replace,backups}/route.ts` + sekcje „ZDJĘCIA OFERT" i „PODMIANA ZDJĘCIA" w `lib/allegro.ts`.

**Jak działa**: ID ofert (textarea / plik / „Wybierz z listy" / całe konto) → `GET /sale/product-offers/{id}` → dla KAŻDEGO zdjęcia jedno wywołanie modelu vision (obraz przez **URL**, allegroimg.com jest publiczny) → JSON z werdyktem → agregacja per oferta → usuwanie przez PATCH.

**Weryfikacja API Allegro (potwierdzona w dokumentacji, NIE zgadywana):**
- `PATCH /sale/product-offers/{offerId}` obsługuje `images`.
- `images` = **tablica URL-i-stringów** (nie obiektów).
- Istniejące URL-e `allegroimg.com` można **reużyć bez `POST /sale/images`**.
- Usunięcie = przesłanie **krótszej tablicy**; dla tablic obowiązuje zasada **„wszystko albo nic"** (trzeba przesłać wszystkie zachowywane).
- **TRZY NIEZALEŻNE ŹRÓDŁA ZDJĘĆ W OFERCIE** (mylenie ich to najczęstsze nieporozumienie z użytkownikiem — Allegro pokazuje je RAZEM w jednej galerii):
  1. `images` — zdjęcia OFERTY. **Edytowalne** (PATCH), to nimi zarządza ta zakładka.
  2. `productSet[].product.images` — zdjęcia z **KARTY PRODUKTU** Allegro. Widoczne w ofercie obok naszych, ale **NIE do edycji z poziomu oferty**. Gdy oferta nie ma własnych zdjęć → `usesCatalogImages`, oferta pomijana. Gdy MA własne → od 2026-08-05 pokazujemy katalogowe osobno, tylko do wglądu (badge „Z KATALOGU — TYLKO PODGLĄD"), bo inaczej użytkownik widzi na Allegro zdjęcie, którego nie ma na naszej liście, i zgłasza to jako błąd podmiany.
  3. `description.sections[].items[].url` — zdjęcia w **OPISIE**. To zupełnie inne miejsce niż galeria; podmiana zdjęcia galerii ich NIE dotyka. Od 2026-08-05 pokazywane w tej samej rozwijce (sekcja „W OPISIE") i **podmienialne plikiem** przez `POST /api/descriptions/replace-image` + `replaceDescriptionImage` w `lib/offer-description.ts`.
     > Reszta zakładki „Edycja opisów" nadal ma twardą bramkę „obrazy w opisie muszą zostać identyczne" — po to, żeby edycja TEKSTU nigdy ich nie ruszyła. `replaceDescriptionImage` uchyla ją **wyłącznie dla jawnie wskazanej pozycji** i weryfikuje, że różnica wystąpiła dokładnie tam i nigdzie więcej (`changedAt.length !== 1` → odmowa). Nie rozszerzaj tego wyjątku na zwykłą edycję opisu.
     > Wspólne okno podmiany w `components/offer-cleanup.tsx` rozróżnia źródła polem `replaceTarget.kind` („gallery" / „description") — inny endpoint, inne pole pozycji (`position` vs `index`), potwierdzenie miniatury tylko dla galerii.

**Definicja zaśmiecenia — wersja 2 (`PROMPT_VERSION = 2`).** Wersja 1 była błędna (flagowała normalne zdjęcia) — poprawiona po uwagach użytkownika:
- **REGUŁA 1: TŁO NIE JEST KRYTERIUM.** Profesjonalne zdjęcie produktowe jest OK na DOWOLNYM tle (białe, kolorowe, gradient, marmur, tkanina, aranżacja, model). W wersji 1 było odwrotnie („tło inne niż białe") — to była główna przyczyna fałszywych alarmów.
- **REGUŁA 2**: nadruk NA produkcie/opakowaniu (etykieta, skład, gramatura) = **OK**, choćby po polsku.
- **Śmieci** (kryteria w `DetectionCriteria`): `infographic` (plansza/infografika z opisami cech i liniami prowadzącymi — **W DOWOLNYM JĘZYKU**; wersja 1 szukała tylko polskiego i przepuszczała niemieckie/hiszpańskie plansze), `marketingOverlay` (ceny, promocje, hasła), `logo` (sam logotyp firmy/vendora bez produktu), `phonePhoto` (amatorska fotka telefonem), `collage`, `watermark`.

**Zabezpieczenia — wymuszane PO STRONIE SERWERA, nie tylko w UI:**
1. **Dry-run jest domyślny** (`dryRun !== false`) — pokazuje dokładny payload bez wysyłki.
2. Oferta musi zachować **min. 1 zdjęcie** (inaczej pomijana).
3. **Miniatura** (pierwsze zdjęcie) wymaga osobnego potwierdzenia w dialogu.
4. **Backup listy URL-i przed każdą zmianą** (`lib/image-backup-store.ts`) + „Przywróć poprzednie zdjęcia" (`restoreOfferImages`).
5. Raport per oferta + „Ponów tylko nieudane".

**✅ PODMIANA ZDJĘCIA (plik z dysku) — NA PRODUKCJI i POTWIERDZONA NA REALNEJ OFERCIE**
> Użytkownik podmienił zdjęcie w prawdziwej ofercie („widzę, że podmienia"). Cała ścieżka plik → `POST /sale/images` (domena upload) → `PATCH images` **działa**.
Pliki: `app/api/cleanup/images/route.ts` (wczytanie galerii **bez modelu — koszt 0**), `app/api/cleanup/replace/route.ts` (multipart), w `lib/allegro.ts`: `uploadOfferImageBinary`, `replaceOfferImage`, `ALLEGRO_IMAGE_TYPES`, `cfg.uploadBase`.

Ustalenia z **specyfikacji OpenAPI Allegro** (nie z domysłów — `POST /sale/images`):
- upload **musi iść na OSOBNĄ domenę**: `https://upload.allegro.pl` (prod) / `https://upload.allegro.pl.allegrosandbox.pl` (sandbox) — „Remember to use dedicated domain for upload";
- wariant binarny przyjmuje `Content-Type: image/jpeg | image/png | image/webp`, ciało = surowe bajty;
- odpowiedź 201 = `{ location, expiresAt }`, a `expiresAt` znaczy: **plik zostanie usunięty, jeśli nie użyjesz go w ofercie** → dlatego upload i PATCH robimy w JEDNYM przebiegu, bez pauzy na potwierdzenie;
- kody błędów: 413 za duży plik, 415 zły format, 422 problem serwera zdjęć;
- `isAiCoCreated` jest opcjonalne (domyślnie „nie AI") — nie wysyłamy go;
- zasady galerii (help Allegro): dłuższy bok min. 500 px, maks. 2560×2560 (większe Allegro przeskaluje), maks. 26 Mpx, galeria 10 zdjęć (konto zwykłe) / 16 (firmowe). Format i wymiary sprawdzamy w przeglądarce PRZED wysyłką.

**PODZIAŁ ODPOWIEDZIALNOŚCI (ustalony z użytkownikiem — nie zmieniaj bez pytania):**
- **podmiana = per zdjęcie** (przycisk „Podmień to zdjęcie" na kafelku),
- **usuwanie = checkboxy** dla wielu zdjęć naraz + pasek akcji na dole.
> Był etap, w którym dodałem przycisk „Usuń" na kafelku — użytkownik to odrzucił („usuwanie może być checkboxem paru różnych zdjęć"). Przycisk został usunięty; dwie drogi usuwania w jednym kafelku były zbędne.
> ⚠️ Po udanej podmianie z zaznaczenia usuwamy TYLKO podmieniony adres. Pierwsza wersja czyściła całą ofertę (`next.delete(offerId)`), co kasowało ptaszki postawione przy innych zdjęciach — i TO był prawdziwy powód zgłoszenia „w międzyczasie nie mogę ręcznie usunąć zdjęć". Jeśli kiedyś wróci potrzeba czyszczenia zaznaczenia, rób to punktowo.

Podmiana zmienia **jeden adres na liście** — liczba i kolejność zdjęć zostają. Zabezpieczenia jak przy usuwaniu: dry-run domyślny, miniatura (poz. 1) wymaga osobnego potwierdzenia, oferty na zdjęciach katalogowych pomijane, kopia starej listy przed PATCH-em (więc „Przywróć poprzednie zdjęcia" cofa też podmianę).
> ⚠️ ZAOBSERWOWANE, NIEZMIENIONE: istniejące `uploadImageByToken` (używane przez „Kopiowanie ofert") wysyła na `api.allegro.pl/sale/images`, czyli NIE na dedykowaną domenę uploadu. Kopiowanie działa na produkcji, więc api host to najwyraźniej toleruje — ale jeśli kiedyś zaczną ginąć zdjęcia przy kopiowaniu, to jest pierwsze miejsce do sprawdzenia.

**Cache**: klucz = `PROMPT_VERSION + URL + czułość + kryteria + model` (Upstash). Powtórki darmowe. **Zmiana czułości / modelu / definicji unieważnia cache** → ponowna analiza kosztuje ponownie.

**Czułość ≠ model!** „Czułość wykrywania" (niska/średnia/wysoka) to tylko fragment tekstu w prompcie (`SENSITIVITY_GUIDANCE`) przesuwający progi decyzyjne — nie zmienia modelu ani kosztu. Model wybiera się osobnym selektorem.

**Modele analizy** (`VISION_MODELS` w `config/models.ts`; tylko aktywne Sonnet/Haiku, bez Opus/Fable i bez wycofanych Sonnet 4 / Haiku 3.5):
| Model | ~$/1000 zdjęć |
|---|---|
| `claude-sonnet-5` ⭐ **domyślny** | ~$9 (cena wprowadzająca do 31.08.2026) |
| `claude-haiku-4-5-20251001` | ~$4 |
| `claude-sonnet-4-6` | ~$13 |
| `claude-sonnet-4-5` | ~$13 |

Model z przeglądarki jest **walidowany białą listą** na serwerze (`isAllowedVisionModel`) — inaczej dałoby się podstawić dowolny, drogi model. W UI jest kalkulator kosztu (zakłada ~6 zdjęć/ofertę).

### 6. ✅ Diagnostyka „wszystko oznaczone jako PODEJRZANE"
**Prawdziwa przyczyna: BRAK ŚRODKÓW na koncie API.** (Moja pierwsza hipoteza — odmowa modelu dla treści erotycznych — była BŁĘDNA; URL obrazów i model ID też były poprawne.)

Objaw wynikał z **błędu projektowego**: fallback w `catch` ustawiał `verdict: "PODEJRZANE"`, więc **awaria techniczna udawała ocenę zdjęcia** i maskowała prawdziwy problem. Naprawione:
- **Nowy werdykt `BLAD`** — nie liczy się do „oznaczonych", **nie da się go zaznaczyć do usunięcia** (checkbox zablokowany), badge „BŁĄD ANALIZY".
- Rozpoznawanie **odmowy modelu** (`looksLikeRefusal`, `stop_reason: refusal`) i **obcięcia** (`max_tokens`) — osobne, czytelne komunikaty.
- `console.error` ze `stop_reason`, typami bloków i fragmentem odpowiedzi.
- Zbiorcze ostrzeżenie w UI („Nie udało się ocenić N zdjęć") + `errorCount`/`failedImages` w API.
- `max_tokens` 1024 → 2048.

> **Zasada na przyszłość: awaria NIGDY nie może udawać wyniku.** Błąd musi być widoczny jako błąd.

### 7. ✅ Zakładka „Edycja opisów" (NA PRODUKCJI; podgląd sprawdzony na realnej ofercie, zapis jeszcze NIE)
Pliki: `lib/allegro-description-html.ts`, `lib/offer-description.ts`, `lib/description-edit.ts`, `lib/description-ai.ts`, `lib/description-diff.ts`, `lib/description-backup-store.ts`, `components/offer-description-edit.tsx`, `app/api/descriptions/{preview,apply,restore}/route.ts`. W `lib/allegro.ts` doszły DWA eksporty (`allegroFetchForAccount`, `readAllegroError`) — nowy moduł korzysta z ISTNIEJĄCEJ integracji, nie ma drugiego klienta.

**Przepływ**: ID ofert (textarea / plik / „Wybierz z listy") → `GET /sale/product-offers/{id}` → zmiana → **podgląd „przed → po"** → zatwierdzenie → `PATCH /sale/product-offers/{id}` z **wyłącznie polem `description`**.

**Format opisu (kalka Allegro)** — `description.sections[].items[]`, item to `TEXT` (`content`) albo `IMAGE` (`url`). Dozwolony HTML: **tylko** `<h1> <h2> <p> <b> <ul> <ol> <li> <br>`, bez atrybutów, bez `<strong>`/`<em>`/`<div>`/`<a>`/`<img>`. `normalizeDescriptionHtml` kanonizuje (strong→b, div→p, h3→h2, rozpakowanie span/a, zawijanie gołego tekstu w `<p>`), `validateDescriptionHtml` tylko sprawdza. **Wierność round-trip**: elementy, których zmiana nie dotyczy, wracają do Allegro BAJT W BAJT (normalizacja tylko dla treści zmienianych; naprawa pozostałych to opt-in `normalizeUntouched`).
> Świadomie NIE użyto `@allegro/convert-description` — nowa zależność to ryzyko dla builda produkcyjnego (wdrożenie z katalogu przez Vercel CLI), a konwersja jest odizolowana w jednym module, więc podmiana implementacji jest łatwa.

**Nieznany typ elementu w opisie = ODMOWA edycji tej oferty** (lepiej pominąć niż zgubić treść).

**Edytor wizualny „jak na Allegro"** (`components/description-visual-editor.tsx`, `lib/description-template.ts`) — to GŁÓWNY sposób pracy w tej zakładce (domyślna opcja „Ułóż CAŁY opis według szablonu"):
- sekcje z wyborem układu: sam tekst / samo zdjęcie / zdjęcie+tekst / tekst+zdjęcie / dwa zdjęcia; akcje sekcji (usuń, duplikuj, przenieś), pasek formatowania pod polem (cofnij, ponów, „Podstawowy tekst"/Nagłówek 1/2, **B**, listy) — układ 1:1 jak w edytorze opisu Allegro;
- pole tekstowe to `contentEditable` + `document.execCommand`, **bez nowych zależności**; każda zmiana przechodzi natychmiast przez `normalizeDescriptionHtml`, więc z edytora NIE MA JAK wyjść HTML poza podzbiorem Allegro (sprawdzone: `<h1><h1><ul>…</ul></h1></h1>` → `<ul><li>…</li></ul>`);
- **szablon NIE zawiera adresów zdjęć** — w miejscach na zdjęcia są slots, które wypełniają się WŁASNYMI zdjęciami każdej oferty, po kolei. Zestaw i kolejność zdjęć zostają identyczne (nadwyżka ląduje na końcu opisu, nic nie ginie; brakujące slots są pomijane). Dzięki temu bramka „obrazy muszą być identyczne" w `lib/offer-description.ts` przechodzi z definicji;
- znaczniki `{{nazwa}}`, `{{naglowek}}`, `{{kolor}}` wstawiają dane konkretnej oferty — bez nich masowy szablon skasowałby cechę wariantu i weryfikacja ochrony (słusznie) wstrzymałaby zapis;
- podgląd wyniku ma dwa tryby: **układ jak na Allegro** (`components/description-preview.tsx`, domyślny) i różnice słowo po słowie.

> ⚠️ Dwie pułapki wykryte podczas testów w przeglądarce i już naprawione — nie wprowadzaj ich ponownie:
> 1. `exec()` NIE MOŻE wołać `focus()`, gdy zaznaczenie jest już w polu — `focus()` zwija zaznaczenie do karetki i wtedy polecenia działające na zakresie (**pogrubienie**) po cichu nic nie robią, a te działające na bloku (listy, nagłówki) działają dalej. Objaw jest mylący: „B nie działa, ale listy tak".
> 2. `resizeTexts` tylko DOPINA pola tekstowe, nigdy nie ucina — inaczej przełączenie układu na „Dwa zdjęcia" i powrót bezpowrotnie kasuje wpisany tekst. Konsekwencja: `templateHasText` musi patrzeć wyłącznie na pola należące do slotów danego układu, żeby „zaparkowany" tekst nie udawał treści szablonu.
> 3. Stan paska formatowania (**B**, listy, „Podstawowy tekst / Nagłówek 1 / 2") jest ODCZYTYWANY z DOM w miejscu kursora (`syncMarks` idzie od zaznaczenia w górę drzewa, na `selectionchange`/`keyup`/`mouseup`). Trzymanie go w stanie „ostatnio kliknięte" sprawiało, że pasek kłamał: pokazywał jeden styl niezależnie od linii, w której stoi kursor. Świadomie NIE używamy `queryCommandState` — jego wynik zależy od tego, czy dokument ma focus, więc wskazania gasły przy kliknięciu obok.
> 4. `defaultParagraphSeparator = "p"` ustawiamy przy każdym wejściu w pole. Bez tego Enter potrafi zostawić dwie linie w JEDNYM bloku (`<p>A<br>B</p>`), a wtedy zmiana stylu na jednej linii przestawia obie — w HTML to jeden akapit. Objaw zgłoszony przez użytkownika: „program uogólnia format do wszystkich".

**Ochrona wariantów (nazwa / linia / kolor)** — `lib/description-edit.ts`:
- tryb bez API: chronione fragmenty są **maskowane** znacznikami U+E000/U+E001 przed zamianą i przywracane po niej; zamiany działają **tylko w segmentach tekstowych**, nigdy w znacznikach (`splitHtmlSegments`);
- źródła ochrony: nagłówki `<h1>/<h2>`, nazwa oferty + jej wyróżniki (wyrazy z wielkiej litery / z cyfrą), wbudowany słownik kolorów PL/EN (`COLOR_STEMS`), własne frazy i wzorce użytkownika;
- tryb AI: model dostaje listę fraz chronionych, a **po** edycji `findLostPhrases` sprawdza, czy przetrwały — brak frazy blokuje zapis oferty (`verifyAfterEdit`);
- gdy szukany tekst pokrywa się z chronionym, UI mówi to wprost (zamiast milczącego „nie znaleziono").

> 🔴 **ZNANY FAŁSZYWY ALARM — pierwsza rzecz, na którą użytkownik się natknął na realnej ofercie.**
> Oferta `1818481194` („MYLOVE Taste Slide Sensitive żel intymny Banana 100ml"): szablon ułożył opis na nowo i **weryfikacja ochrony zablokowała zapis**, bo z tekstu zniknęło słowo **„kremowy"**. To NIE był wariant kolorystyczny — „kremowy" opisywało konsystencję żelu, a rdzeń `kremow` siedzi w `COLOR_STEMS`. Warianty tego produktu różnią się SMAKIEM (Banana), nie kolorem.
> Objaw w UI: „1 ze zmianami, **0 gotowych do zapisu**, 1 z problemami", badge „wstrzymane", przycisk „Zapisz w Allegro (0)" wyszarzony.
> Obejścia (od najlepszego): odznaczyć **„Zamroź nazwy kolorów"** (ochrona nazwy i nagłówków zostaje) → wstawić `{{kolor}}` w szablon → odznaczyć „Nie zapisuj oferty, jeśli chroniona fraza zniknęła" (tego unikać przy produktach z realnymi wariantami koloru).
> ⏳ **CZEKA NA DECYZJĘ UŻYTKOWNIKA**: zaproponowałem checkbox **„zapisz mimo utraty frazy"** przy każdej wstrzymanej ofercie — odblokowywałby POJEDYNCZĄ ofertę, zostawiając ochronę włączoną dla pozostałych. Wymagałoby rozdzielenia w `DescriptionPreviewItem`, co blokuje ofertę: utrata frazy (miękkie, do nadpisania) vs błąd formatu / zmiana obrazów (twarde, nigdy do nadpisania). Twarde bramki i tak są sprawdzane osobno w `/api/descriptions/apply`, więc nadpisanie miękkiej jest bezpieczne. **Nie buduj tego bez potwierdzenia.**

**Tryb AI — bariery strukturalne** (nie tylko prompt): model widzi WYŁĄCZNIE ponumerowane elementy `TEXT` i zwraca nowy HTML dla wybranych numerów, więc **nie ma technicznej możliwości** usunięcia obrazu, przestawienia sekcji ani zmiany kolejności. Każdy zwrot przechodzi normalizację + walidację. Odmowa / obcięcie / brak JSON-a = **błąd oferty**, nigdy „brak zmian".

**Zabezpieczenia zapisu (po stronie serwera)**: `dryRun` domyślny (`dryRun !== false`), walidacja podzbioru HTML, obrazy muszą być identyczne (liczba i kolejność), kopia opisu przed PATCH-em + „Przywróć poprzednie opisy", raport per oferta + „Ponów tylko nieudane". Koszt trybu AI potwierdzany dialogiem przed startem.

---

## Deploy (WAŻNE)
- **Vercel CLI** z katalogu: `vercel deploy --yes` (preview), `vercel deploy --prod --yes` (produkcja). **BRAK remote git.**
- Projekt podlinkowany (`.vercel`), user `oskarpiwowar-9951`, alias produkcyjny **ofertator-primavera.vercel.app**.
- `vercel` w PowerShellu **wypisuje szum na stderr i zwraca exit 255, mimo udanego wdrożenia** — weryfikuj po `readyState: READY` / `Aliased`, nie po exit code.
- Logi produkcyjne: `vercel logs https://ofertator-primavera.vercel.app --json` (krótkie okno czasowe — sprawdzaj ZARAZ po zdarzeniu).
- Preview chronione Vercel Deployment Protection (agent go nie otworzy).
- Sekrety w Vercel env vars, NIE w repo (`.env.local` w `.gitignore`; lokalnie `ANTHROPIC_API_KEY` jest PUSTY).
- Git: gałąź `main`; commity kończ `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`.
- **NIE wdrażaj na produkcję bez wyraźnej zgody użytkownika.**

## Weryfikacja i pułapki środowiska
- Zawsze przed wdrożeniem: `npx tsc --noEmit` **i** `npm run build`.
- **111 testów logiki** (bez frameworka, czysty Node) — najtańszy sposób sprawdzenia rdzenia:
  ```bash
  npx tsc -p tests/tsconfig.json && node tests/description-logic.test.js
  ```
  Pokrywają: normalizację i walidację podzbioru HTML Allegro, maskowanie ochrony wariantów, szablon układu (**gwarancja „zdjęcia bez zmian — ta sama lista i kolejność"**), diff oraz wklejanie ID z Excela. Uruchamiaj po KAŻDEJ zmianie w `lib/allegro-description-html.ts`, `lib/description-*.ts`, `lib/parse-offer-ids.ts`.
- `npx next lint` łapie osierocone importy po usuwaniu kodu — tańsze niż szukanie ich ręcznie.
- ⚠️ **Nie ufaj kolumnie „Age" w `vercel ls`** — dzisiejsze wdrożenia pokazywały się jako „6d", a `vercel inspect` podawał datę sprzed tygodnia (rozjazd zegarów). Wdrożenie potwierdzaj **obecnością nowej trasy** na produkcji: `fetch('/api/…')` powinien zwrócić **401** (istnieje, chroniony hasłem), a nie 404.
- **Panel podglądu NIE kompozytuje klatek** → `computer{screenshot}` i klik po współrzędnych ZAWODZĄ. Używaj `read_page`, `get_page_text`, `javascript_tool`. Klik po tekście: `[...document.querySelectorAll('button')].find(b=>b.textContent.includes('…')).click()`. W `javascript_tool` **owijaj kod w IIFE** — inaczej `Identifier 'x' has already been declared` między wywołaniami.
- **Podgląd UI lokalnie** (apka za `APP_PASSWORD`): utwórz TYMCZASOWY `.env.development.local` (`APP_PASSWORD=` puste + atrapa `ALLEGRO_CLIENT_ID/SECRET/REDIRECT` + `ALLEGRO_ENV=sandbox`), sprawdź, **potem USUŃ**. Bez atrapy Allegro sekcje zależne od konta się chowają (to normalne). Analizy zdjęć ani kopiowania **nie przetestujesz lokalnie** (brak kont i klucza) — tylko render UI.
- Dev server: `preview_start {name:"Next.js dev server"}`; **pierwszy `navigate` zwykle zawodzi** (kompilacja) — ponów.

## Stan i następne kroki

**Wszystko poniżej JEST NA PRODUKCJI** (`ofertator-primavera.vercel.app`): fix tokenów, „Wyłączanie ofert", redesign, „Trwałe wyłączenie", naprawa Kopiowania, „Analiza zaśmieconych ofert" (definicja v2 + selektor modelu + diagnostyka `BLAD`), **zarządzanie zdjęciami** (darmowe wczytanie galerii, podmiana plikiem — galeria i opis, widok zdjęć katalogowych), **„Edycja opisów"** z edytorem wizualnym oraz **wklejanie ID z Excela** we wszystkich trzech polach.

**Co jest potwierdzone NA REALNYCH danych, a co nie:**
| Funkcja | Stan |
|---|---|
| Podmiana zdjęcia w galerii (plik z dysku) | ✅ **działa** — potwierdzone przez użytkownika na prawdziwej ofercie |
| Wczytanie galerii bez analizy (koszt 0) | ✅ używane |
| Wklejanie kolumny z Excela | ✅ sprawdzone na realnym bloku w przeglądarce |
| „Edycja opisów" — PODGLĄD | ✅ przeliczony na realnej ofercie (`1818481194`), diff i podgląd „jak na Allegro" poprawne |
| „Edycja opisów" — ZAPIS do Allegro | ⏳ **jeszcze NIE wykonany** — zablokowała go ochrona wariantów (patrz fałszywy alarm „kremowy" w sekcji 7) |
| Podmiana zdjęcia **w opisie** | ⏳ wdrożona, walidacje sprawdzone, ale realny upload+PATCH jeszcze nie przeszedł |
| Usuwanie zdjęć poza dry-runem, „Opublikuj od razu" w Kopiowaniu | ⏳ nietestowane na produkcji |

**Kolejność zadań ustalona z użytkownikiem:**
1. 🔵 **DOKOŃCZYĆ pierwszy zapis opisu** — odznaczyć „Zamroź nazwy kolorów" na ofercie `1818481194` i zapisać (tryb próbny → zapis). To domknie ostatnią nieprzetestowaną ścieżkę zapisu.
2. ⏳ **Decyzja: checkbox „zapisz mimo utraty frazy"** przy wstrzymanej ofercie (szczegóły w sekcji 7). Zaproponowany, czeka na „tak/nie".
3. 🔴 **Dialog potwierdzenia kosztu przed „Analizuj wszystkie oferty z konta"** + opcja limitu N ofert. Chroni budżet — patrz sekcja KOSZTY. **Wciąż nierozwiązane.**
4. 🟠 **Prompt caching** dla analizy zdjęć — prompt systemowy (~1800 tokenów) jest identyczny przy każdym zdjęciu, a płacimy za niego od nowa. **~40% oszczędności, zero wpływu na jakość.** Zaproponowane, czeka na zgodę.
5. 🟡 **Test Haiku 4.5** na realnych zdjęciach (3× taniej) — selektor już jest.
6. 🟡 **Kalibracja definicji v2** na realnych zdjęciach: czy plansze (DE/ES/EN) i logotypy wychodzą `ZAŚMIECONE`, a produktowe zdjęcia na kolorowych tłach `OK`.
7. ⚪ Niedociągnięcia Kopiowania z sekcji 4 (najpierw `editUrl` dla szkicu i status `ACTIVATING`; potem masowość).
8. ⚪ Przelogować konto **28945267 (TagoMago)**.
9. ⚪ Zdjęcie z **karty produktu** (np. stara fotka Maybelline widoczna obok naszej): nie da się zmienić przez API oferty. Do sprawdzenia, czy Allegro ma na to endpoint (propozycja zmiany danych produktu) — na razie robota w panelu Allegro.

**Uwagi:**
- Kod **NIE jest zacommitowany w gicie** (wdrożenia idą z katalogu przez Vercel CLI, nie z repo) — jedyne kopie to ten katalog i wdrożenia na Vercelu. Nietrackowane: `CLAUDE.md`, `tests/`, `app/api/cleanup/`, `app/api/descriptions/`, `components/offer-cleanup.tsx`, `components/offer-description-edit.tsx`, `components/description-visual-editor.tsx`, `components/description-preview.tsx`, `lib/export-cleanup.ts`, `lib/image-analysis.ts`, `lib/image-backup-store.ts`, `lib/allegro-description-html.ts`, `lib/offer-description.ts`, `lib/description-*.ts`. Zmodyfikowane: `lib/allegro.ts`, `lib/parse-offer-ids.ts`, `config/models.ts`, `types/index.ts`, `components/main-tabs.tsx`, `components/offer-disable.tsx`, `.gitignore`. **Warto zaproponować commit na `main`.**
- `README.md` jest nieaktualne (nie opisuje Kopiowania, Wyłączania, Analizy ani Edycji opisów).
- `.env.development.local` (podgląd UI z wyłączonym hasłem) był używany wielokrotnie i **jest usunięty** — jeśli go zobaczysz, ktoś zapomniał posprzątać.
