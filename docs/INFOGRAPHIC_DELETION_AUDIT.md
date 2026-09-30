# Audyt: czy „Analiza zaśmieconych ofert” realnie usuwa infografiki z Allegro

Data: 2026-09-30 · Zakres: Etap 1 — **wyłącznie odczyt kodu**, nic nie zmieniono.
Stan kodu: `main` @ `9f538cf` (kod = `46f3ae1`, identyczny z produkcją `dpl_GsViRcd65qhALmoQMLKKehbBzHa9`).

---

## 0. Streszczenie

**Wniosek: USUWA WARUNKOWO — ale nigdy nie melduje fałszywego sukcesu.**

- Kliknięcie „Usuń zdjęcia” wysyła do Allegro **prawdziwy zapis**:
  `PATCH /sale/product-offers/{id}` z polem `images` = pełna lista zdjęć, które mają **zostać**.
  Nie ma flagi w bazie, soft delete ani ukrywania w UI. UI po usunięciu **niczego nie chowa**
  (kafelki zostają na ekranie do ponownego wczytania).
- Po zapisie serwer **odczytuje ofertę z Allegro** i porównuje listę zdjęć z listą docelową.
  Status „ok” (zielony) pojawia się **tylko** wtedy, gdy odczyt potwierdził zmianę. Brak
  potwierdzenia → „niepotwierdzone” (żółte); błąd Allegro → „błąd” (czerwone).
- „Warunkowo”, bo:
  1. usuwane są wyłącznie zdjęcia z **galerii oferty** (`images`). Infografika w **karcie
     produktu** (`productSet[].product.images`) albo w **opisie** nie jest ani analizowana,
     ani usuwana — a na stronie Allegro wygląda tak samo jak zdjęcie galerii;
  2. pierwszego realnego usunięcia na wersji z odczytem potwierdzającym (od 14.09) **nikt
     jeszcze nie wykonał** — mechanizm sprawdzony tylko na atrapie (i to pośrednio);
  3. zachowanie Allegro nieustalone: czy PATCH bywa asynchroniczny (202), czy przyjmuje
     adres zdjęcia odpięty od oferty (od tego zależy przywracanie).
- Największe ryzyka nie dotyczą samego usuwania, tylko **przywracania** (sekcja 5) i **długich
  przebiegów masowych** (sekcja 4.8).

---

## 1. Ścieżka wywołań

```
UI: components/offer-cleanup.tsx
  ├─ analiza (osobny krok, płatny) → setSelectedImages(...)
  │     auto-zaznaczane są WYŁĄCZNIE zdjęcia z werdyktem VIOLATION (linie ~605–619);
  │     UNCERTAIN i „bez oceny” nigdy; checkbox zablokowany dla zdjęć bez oceny
  │     i dla ofert na samych zdjęciach katalogowych (~1883)
  ├─ requestRemoval()  (~1009)  → dialog potwierdzenia (~2276)
  │     + checkbox „Potwierdzam usunięcie miniatury”, gdy zaznaczenie obejmuje poz. 1
  └─ runRemoval()      (~1018)
        POST /api/cleanup/remove
        body: { accountId, targets:[{offerId, removeUrls[]}], dryRun, allowThumbnailRemoval }
        ⚠ WSZYSTKIE oferty w JEDNYM żądaniu (brak paczkowania po stronie klienta)

Trasa: app/api/cleanup/remove/route.ts  POST
  ├─ dryRun = body.dryRun !== false  (domyślnie próba; UI startuje z dryRun=true)
  ├─ pętla po ofertach, sekwencyjnie, budżet TIME_BUDGET_MS = 250 s (maxDuration 300)
  ├─ dryRun → getOfferImages() i wyliczenie listy, BEZ zapisu
  └─ realnie → removeOfferImages()                          lib/allegro.ts:1791
        ├─ getOfferImages()  GET /sale/product-offers/{id}   lib/allegro.ts:1654
        │     (świeży odczyt z Allegro, nie z cache ani z wyników analizy)
        ├─ bramki: catalog_images, no_images, thumbnail_protected, would_remove_all
        ├─ keptUrls = images.filter(u => !removeUrls.has(u))  (kolejność zachowana)
        ├─ removed == 0 → return (bez kopii, bez zapisu)
        ├─ saveImageBackup()  lib/image-backup-store.ts:26    (Redis `ofertator:image-backups`)
        └─ patchOfferImages(keptUrls)                         lib/allegro.ts:1879
              pętla max 2 próby:
                PATCH /sale/product-offers/{id}  body: {"images":[...]}
                  ≠200/202 → AllegroError patch_images_failed (throw)
                odczyt getOfferImages → porównanie (wielozbiór) z keptUrls
                  zgodne → confirmed
                  odczyt nieudany → przerwij (niepotwierdzone)
                  niezgodne → czekaj 2,5 s → odczyt → zgodne? → inaczej druga próba PATCH
              brak potwierdzenia → console.error("[cleanup] PATCH images bez potwierdzenia")

HTTP: allegroFetchByToken  lib/allegro.ts:660
  ├─ 429 → ponowienie (Retry-After albo 2/4 s), max 2 razy — także dla PATCH
  ├─ 5xx → ponowienie TYLKO dla GET (PATCH nigdy)
  └─ brak timeoutu żądania (fetch bez AbortSignal)
```

Przywracanie (osobny przycisk „Przywróć poprzednie zdjęcia”):
`restorePrevious()` (~1102) → `POST /api/cleanup/backups` → `restoreOfferImages()`
(`lib/allegro.ts:2173`) → `patchOfferImages(backup.images)` z tą samą weryfikacją.

## 2. Co dokładnie się dzieje

| Pytanie | Odpowiedź |
|---|---|
| Czy idzie request do API platformy? | **Tak.** `PATCH /sale/product-offers/{id}` z `{"images":[...]}` — tylko to pole, reszta oferty nie jest wysyłana. |
| Czy coś zmienia się tylko lokalnie? | Nie. Jedyny zapis lokalny to **kopia listy URL-i** przed zmianą. UI nie usuwa kafelków po sukcesie — pokazuje raport. |
| Kolejka / job w tle? | **Nie ma.** Całość jest synchroniczna w jednym żądaniu HTTP (do 300 s). Brak retry po stronie serwera poza 429 i jedną powtórką PATCH przy braku potwierdzenia. |
| Skąd bierzemy stan „przed”? | Ze **świeżego GET** w chwili usuwania — nie z wyników analizy. Zdjęcia dodane do oferty po analizie zostają. |
| Skąd bierzemy adresy do usunięcia? | Z wyników analizy — **oryginalny** adres zdjęcia (tryb infografik analizuje wariant `/s512/`, ale wynik trzyma oryginał, `lib/image-analysis.ts:740`). |

## 3. Obsługa odpowiedzi

- Status HTTP PATCH-a jest sprawdzany: tylko 200/202 przechodzi dalej. **Treść odpowiedzi
  PATCH-a nie jest czytana** — zamiast niej jest odczyt oferty, co jest mocniejszym dowodem.
- Sukces = `sameImageSet(odczyt, keptUrls)`: równość list jako **wielozbiorów**
  (`lib/allegro.ts:1772`). Kolejność NIE jest sprawdzana.
- Czy błąd może być pokazany jako „usunięto”? **Nie znalazłem takiej ścieżki:**
  - 4xx/5xx na PATCH → wyjątek → „błąd” (czerwone),
  - 200/202 bez zmiany → „niepotwierdzone” + które zdjęcia nadal są (`stillPresent`),
  - nieudany odczyt po zapisie → „niepotwierdzone”, `removed = 0`,
  - toast sukcesu tylko gdy wszystkie oferty `ok` (`offer-cleanup.tsx:1065`).
- Odwrotny przypadek JEST możliwy (zaniżenie, nie fałszywy sukces): **5xx albo zerwane
  połączenie na PATCH-u** → „błąd”, choć Allegro mogło zapis wykonać. Po tej ścieżce nie ma
  odczytu kontrolnego. Ponowienie jest bezpieczne (świeży odczyt → „nie znaleziono”).

## 4. Przypadki brzegowe

| # | Przypadek | Zachowanie | Ocena |
|---|---|---|---|
| 4.1 | Zdjęcie główne (poz. 1) | Serwer odmawia (`thumbnail_protected`), chyba że `allowThumbnailRemoval`. Sprawdzane na **świeżej** liście, więc nieaktualne wyniki analizy nie obejdą bramki. Zgoda jest **jedna na całe żądanie** — jeden ptaszek zatwierdza miniatury we wszystkich ofertach. Po usunięciu poz. 1 miniaturą zostaje dotychczasowa poz. 2. | ✅ / ⚠ zgoda zbiorcza |
| 4.2 | Wszystkie zdjęcia / poniżej minimum | `would_remove_all` → pominięte. Minimum = 1 (tyle wymaga Allegro). Nie ma bramki „nie schodź poniżej N”. | ✅ |
| 4.3 | Kolejność pozostałych | Wysyłana lista zachowuje kolejność (`filter`). **Nie jest weryfikowana** po zapisie — przestawienie przez Allegro przeszłoby jako „ok”. | ⚠ niskie ryzyko |
| 4.4 | Wiele zdjęć naraz | Jeden PATCH z listą docelową — atomowo („wszystko albo nic” dla tablic). | ✅ |
| 4.5 | Ponowne kliknięcie | Idempotentne: świeży odczyt, zdjęć już nie ma → `removed = 0` → „pominięte: nie znaleziono”, **bez nowej kopii** (kopia nie zostaje nadpisana stanem po usunięciu). UI nie odznacza usuniętych zdjęć, więc drugie kliknięcie jest łatwe — ale nieszkodliwe. Częściowo nieaktualne zaznaczenie (część URL-i już zniknęła) daje „ok” bez wzmianki, że części nie znaleziono. | ✅ / ⚠ komunikat |
| 4.6 | Wygasły token | `getValidTokenForAccount` odświeża po zegarze. Martwy refresh token albo token cofnięty przed terminem → GET/PATCH 401 → „błąd”. Brak ponowienia 401. Fałszywego sukcesu nie ma. | ✅ |
| 4.7 | Oferta zakończona / zablokowana | **Status oferty nie jest sprawdzany.** Wynik zależy od Allegro: przyjmie → „ok” potwierdzone odczytem; odrzuci → „błąd” z komunikatem Allegro. Nieustalone, czy PATCH `images` na ENDED działa. | ⚠ nieznane |
| 4.8 | Rate limiting | 429 ponawiane 2× z odczekaniem do 30 s — na każdym z ~5 wywołań na ofertę. Budżet 250 s sprawdzany tylko **między** ofertami, żądanie nie ma timeoutu. Przy 429 albo zawieszonym połączeniu jedna oferta może przekroczyć pozostałe 50 s → Vercel zabija funkcję po 300 s → klient dostaje nie-JSON → toast „Błąd połączenia”, **raport ginie**, choć część ofert została już zmieniona. | 🔴 |
| 4.9 | Duży przebieg | Wszystkie oferty w jednym żądaniu. Powyżej ~100 ofert reszta wraca jako „nie podjęto próby” (jawnie) — ale patrz 4.8. | ⚠ |
| 4.10 | Zmiana oferty między GET a PATCH | Okno milisekundowe; zdjęcie dodane w tym czasie by zniknęło. Pomijalne. | ✅ |
| 4.11 | Infografika w karcie produktu / w opisie | Nie jest analizowana (`analyze` bierze tylko `info.images`) i nie da się jej usunąć tą funkcją. Oferta może zostać z infografiką na Allegro mimo „czystego” raportu. | 🔴 luka zakresu |

## 5. Możliwość przywrócenia

**Co jest przechowywane:** przed każdym usunięciem zapisujemy `{offerId, accountId, name,
images: [URL-e w kolejności], timestamp}` w jednym kluczu Redis `ofertator:image-backups`.
Pozycja wynika z kolejności na liście. **Pliku zdjęcia nie przechowujemy** — tylko adres.

Ryzyka:

| # | Ryzyko | Waga |
|---|---|---|
| R1 | Przywrócenie opiera się na **ponownym użyciu adresu** `allegroimg.com`. Nie wiemy, czy Allegro przyjmie adres, który został odpięty od oferty — zwłaszcza po dniach/tygodniach (pliki z `POST /sale/images` mają `expiresAt`, „usuwamy, jeśli nie użyjesz w ofercie”). Tablica jest „wszystko albo nic”: jeden martwy adres = odrzucenie całego przywrócenia. Kopii pliku nie ma. | 🔴 |
| R2 | Magazyn trzyma **500 wpisów łącznie** dla wszystkich kont i ofert (a także podmian i sprzątania galerii w blokach). Przebieg na >500 ofertach wypycha kopie z **tego samego** przebiegu. | 🔴 przy masowym użyciu |
| R3 | Przywracana jest tylko **najnowsza** kopia oferty. Usunięcie A, potem B → przywrócenie wraca do stanu „bez A”. Starszej kopii nie da się wybrać z UI. | 🟠 |
| R4 | Przycisk przywracania **nie ma trybu próbnego ani dialogu**, a gdy w bieżącym raporcie nie ma ofert „ok”, obejmuje **wszystkie wczytane oferty** (`offer-cleanup.tsx:1107`) — także nigdy nie zmieniane w tej sesji, z kopii sprzed tygodni. Nie robi kopii stanu przed przywróceniem → nieodwracalne. Nadpisuje zdjęcia dodane po kopii. (Znany błąd nr 1 w CLAUDE.md.) | 🔴 |
| R5 | Przywrócenie pomija oferty „niepotwierdzone” (bierze tylko `ok`), chyba że nie ma żadnej `ok`. | 🟠 |

## 6. Pokrycie testami

- Brak testu trasy `/api/cleanup/remove` i brak bezpośredniego testu `removeOfferImages`.
- Pośrednio: `tests/blocks-gallery.test.js` (9 scenariuszy) woła `removeOfferImages` przez
  sprzątanie galerii bloku, na atrapie. Atrapa zmienia stan **synchronicznie**, więc ścieżka
  202 → odczekanie → druga próba nie jest ćwiczona.
- Produkcja: od wdrożenia odczytu potwierdzającego (14.09) nie było zapisu realnego usunięcia.

## 7. Wniosek i lista błędów

**USUWA WARUNKOWO.** Kod wysyła prawdziwy zapis do Allegro i uznaje sukces wyłącznie po
odczycie potwierdzającym, więc „usunięto” w raporcie znaczy „Allegro zwraca ofertę bez tego
zdjęcia”. Warunki: zdjęcie musi być w galerii oferty (nie w karcie produktu ani w opisie),
przebieg musi zmieścić się w limicie funkcji, a skuteczność na żywym koncie nie została jeszcze
zmierzona.

Błędy i ryzyka według priorytetu (propozycje poprawek — **nic nie wdrożone**):

| P | Błąd | Propozycja |
|---|---|---|
| 1 | R4: przywracanie bez dry-runu i dialogu, fallback na wszystkie wczytane oferty, bez kopii stanu przed | dry-run domyślny + dialog z listą ofert i datą kopii; zakres = tylko oferty z bieżącego raportu; kopia stanu przed przywróceniem |
| 2 | R1: kopia to tylko adres; brak pliku | zapisywać plik (lub przynajmniej potwierdzić testem, jak długo Allegro przyjmuje odpięty adres); przy odrzuceniu — ponowny upload z kopii pliku |
| 3 | 4.8: brak timeoutu żądań i paczkowania klienta → możliwa utrata raportu po zmianach | paczki po 5–10 ofert po stronie klienta (jak w Kopiowaniu), `AbortSignal.timeout` na fetch do Allegro, sprawdzanie budżetu przed każdym krokiem |
| 4 | R2: limit 500 kopii wspólny dla wszystkiego | kopie pod kluczem per oferta (`image-backup:{account}:{offer}`) z retencją czasową, jak w blokach |
| 5 | 4.11: infografiki w karcie produktu i w opisie poza zakresem | w raporcie oznaczać oferty, które mają zdjęcia katalogowe lub w opisie jako „nie sprawdzono w całości” |
| 6 | 3: 5xx/zerwane połączenie na PATCH → „błąd” bez odczytu kontrolnego | po błędzie sieci/5xx wykonać odczyt i rozstrzygnąć stan |
| 7 | R3: przywracana tylko najnowsza kopia | wybór kopii (lista z datami) albo przywracanie „pierwszej kopii z danego przebiegu” |
| 8 | 4.3: kolejność nieweryfikowana | porównanie z kolejnością, osobny komunikat „kolejność zmieniona” |
| 9 | 4.1: jedna zgoda na miniatury dla wszystkich ofert | lista ofert z miniaturą w dialogu; zgoda per oferta |
| 10 | 4.5: UI nie odświeża galerii po usunięciu; częściowo nieaktualne zaznaczenie bez komunikatu | po „ok” zdejmować usunięte zdjęcia z widoku/zaznaczenia; w wyniku zwracać `notFound` |
| 11 | 6: brak testów trasy i ścieżki asynchronicznej | test trasy na atrapie + tryb atrapy z opóźnionym zastosowaniem PATCH |

**Rekomendacja przed testem na żywej ofercie:** kod usuwania jest wystarczająco bezpieczny,
żeby usunąć JEDNO zdjęcie w JEDNEJ ofercie. Masowo — dopiero po teście i po poprawkach 1–4.

---

## 8. Test na żywej ofercie — POMINIĘTY

Decyzja użytkownika z 2026-09-30: Etapy 2–4 (test na prawdziwej aukcji) pominięte. Zamiast
tego błędy z sekcji 7 naprawiono i sprawdzono na atrapie API Allegro oraz w przeglądarce
(sekcja 9). **Na żywym Allegro nic nie było sprawdzane** — pierwszy realny przebieg nadal jest
testem (patrz 9.4).

## 9. Poprawki z 2026-09-30 (niewdrożone — tylko w repo)

### 9.1 Co zmieniono

| P | Błąd (sekcja 7) | Stan | Jak |
|---|---|---|---|
| 1 | R4 przywracanie bez podglądu | ✅ | `POST /api/cleanup/backups`: `dryRun !== false`, pułap 10 ofert (`too_many_offers`), wskazana kopia (`backupTimestamp`); UI: najpierw podgląd w dialogu (co wróci, co zniknie), zapis dopiero po „Przywróć w Allegro (N)”; zakres = **tylko oferty zmienione w tej sesji** (bez fallbacku na wszystkie wczytane); kopia stanu `before-restore` przed zapisem |
| 2 | R1 kopia to tylko adres | 🟡 częściowo | pliku nadal nie przechowujemy (limit Upstash); gdy Allegro odrzuci stary adres (4xx), zdjęcie jest **wgrywane ponownie spod adresu z kopii** i zapisywane na tej samej pozycji. Jeśli pliku nie da się już pobrać — błąd, galeria nietknięta |
| 3 | 4.8 brak timeoutu / paczkowania | ✅ | limit 25 s na każde wywołanie odczytu/zapisu zdjęć (`IMAGE_IO_TIMEOUT_MS`), klient wysyła paczki po 5, trasa odmawia >10 ofert, budżet 200 s; brak odpowiedzi serwera dotyczy najwyżej paczki i jest opisany jako „stan NIEZNANY” |
| 4 | R2 limit 500 kopii | ✅ | klucz na ofertę `image-backup.{konto}.{oferta}` (10 kopii, 180 dni); stary `image-backups` czytany dalej, już nie zapisywany |
| 5 | 4.11 karta produktu / opis | ✅ informacja | w podsumowaniu wyników: „Poza zakresem: N ofert ma też zdjęcia z karty produktu albo w opisie” |
| 6 | 5xx / zerwane połączenie na PATCH | ✅ | o wyniku decyduje odczyt: zapisało → „ok” z uwagą; nie zapisało → druga (idempotentna) próba, potem „błąd … odczyt potwierdza, że zdjęcia są bez zmian”; odczyt niemożliwy → „niepotwierdzone” |
| 7 | R3 tylko najnowsza kopia | ✅ | UI przywraca kopię sprzed PIERWSZEJ zmiany oferty w sesji; trasa przyjmuje dowolny `backupTimestamp`; `GET /api/cleanup/backups?offerId=` listuje kopie jednej oferty |
| 8 | 4.3 kolejność | ✅ | sprawdzana; inna kolejność = „ok” z uwagą i wpis w logu |
| 9 | 4.1 zgoda na miniaturę zbiorcza | ✅ | zgoda per oferta; dialog wymienia oferty, których dotyczy |
| 10 | 4.5 UI po usunięciu | ✅ | galeria przenumerowana wg stanu potwierdzonego, usunięte kafelki „USUNIĘTE Z OFERTY” bez zaznaczania i podmiany; `notFound` w raporcie |
| 11 | brak testów | ✅ | `tests/cleanup-remove.test.js` (36, prawdziwe trasy na atrapie) + `tests/image-restore-plan.test.js` (30) |

Przywracanie po usunięciu nie nadpisuje już galerii listą z kopii: `lib/image-restore-plan.ts`
wstawia brakujące zdjęcia **obok ich sąsiadów z kopii**, a zdjęcia dodane po kopii zostają.
Kopie po podmianie i stare kopie (bez `reason`) przywracają galerię dokładnie; zdjęcia, które
przy tym znikną, podgląd pokazuje przed zapisem.

### 9.2 Znalezione przy okazji i naprawione

- 🔴 **Podmiana po usunięciu trafiała w złe zdjęcie.** Podmiana działa po numerze pozycji,
  a UI po usunięciu zostawiał starą numerację: po usunięciu #2 „podmień #3” podmieniało
  w Allegro dawne #4. Teraz serwer dostaje `expectedUrl` i odmawia (`stale_position`) —
  przed wgraniem pliku — gdy pod pozycją jest inne zdjęcie; UI przenumerowuje galerię.
- `div` wewnątrz `p` w wyniku podmiany (błąd hydracji w konsoli).
- Odmiana: „w 3 oferty” → „w 3 ofertach”; „· 0%” przy zdjęciach bez oceny ukryte.
- Eksport: usunięte zdjęcia mają w uzasadnieniu `[USUNIĘTE Z OFERTY]`.

### 9.3 Jak sprawdzono

- Testy: 13 plików, **908** (842 + 30 + 36), `tsc`, lint, `npm run build` — zielone.
  Kontrola mutacyjna: wymuszenie „potwierdzone zawsze” w skompilowanym kodzie → 5 testów czerwonych.
- Atrapa obejmuje: zapis od razu, 200 bez zapisu, 202 widoczny po chwili, 503 z zapisem i bez,
  zerwane połączenie z zapisem i bez, 422, 429, martwy adres przy przywracaniu, nieudany upload.
- Przeglądarka (dev server, puste Upstash, pusty klucz Anthropic, atrapa na localhost; pliki
  tymczasowe usunięte): 3 oferty → podgląd → realne usunięcie → raport zgodny ze stanem atrapy
  co do zdjęcia (ok / niepotwierdzone / ok mimo 503) → przenumerowana galeria → podgląd
  przywracania → przywrócenie → galerie identyczne z wyjściowymi; podmiana wysyła `expectedUrl`.

### 9.4 Czego nadal nie wiadomo (wymaga żywego Allegro)

- czy PATCH `images` bywa asynchroniczny (202) i ile trwa;
- czy Allegro przyjmuje adres zdjęcia odpiętego od oferty (po minutach / tygodniach);
- czy `POST /sale/images {url}` na `api.allegro.pl` przyjmie adres `allegroimg.com` przy ponownym wgraniu;
- zachowanie PATCH na ofercie zakończonej / zablokowanej.

Przy pierwszym realnym przebiegu: `vercel logs … --json`, szukać `[cleanup] PATCH images`.

### 9.5 Rekomendacja po poprawkach

Kod usuwania i przywracania jest gotowy do użycia masowego **po wdrożeniu** — z zastrzeżeniem,
że pierwszy przebieg warto zrobić na kilku ofertach i przeczytać raport. Wdrożenie wymaga
osobnej zgody.
