# DECISIONS.md — Duplikaty ofert

Ustalenia i decyzje projektowe. Każdy wpis ma status:
**[PRZYJĘTE]** (uzgodnione z użytkownikiem), **[PROPOZYCJA]** (moja, czeka na „tak/nie"),
**[OTWARTE]** (pytanie bez odpowiedzi — nie wolno na tym budować).

Ostatnia aktualizacja: **2026-10-29** (D-29).

---

## D-1. Osobna zakładka, zmiany wyłącznie addytywne — [PROPOZYCJA]
Funkcja trafia do **nowej, szóstej zakładki „Duplikaty ofert"** w `components/main-tabs.tsx`.
Cały nowy kod w nowych plikach; w istniejących plikach wyłącznie dopiski (lista w `CONTEXT.md`,
sekcja 2.5). Powód: `CLAUDE.md` i wymóg zadania — „nie ruszaj tego, co działa".

## D-2. EAN czytamy ze WSZYSTKICH znanych źródeł i raportujemy, skąd — [PRZYJĘTE, wymóg techniczny]
Dokumentacja Allegro pokazuje **cztery** możliwe lokalizacje kodu (parametr `225693`, stare pole
`ean`, `productSet[].product.id` przy `idType: "GTIN"`, `productSet[].product.parameters`),
a Allegro jest w trakcie migracji ze starego pola na parametr.
**Decyzja:** ekstraktor sprawdza je w ustalonej kolejności, zwraca kod **oraz** `eanSource`
(z którego pola pochodzi), a raport dry-run pokazuje rozkład źródeł.
**Powód:** wybranie jednego źródła „na wyczucie" dałoby ciche pominięcie części ofert —
a oferta bez rozpoznanego EAN-u jest niewidoczna dla dedupu (co jest bezpieczne, ale bezużyteczne).
Rozkład źródeł z pierwszego dry-runu **rozstrzyga** pytania ❓ z `CONTEXT.md` 2.2.

## D-3. Logika wykrywania = czyste funkcje, zero sieci, zero LLM — [PRZYJĘTE, twarde ograniczenie]
Moduł wykrywania nie importuje `lib/allegro.ts` ani niczego z `lib/anthropic.ts` /
`lib/description-ai.ts` / `lib/image-analysis.ts`. Wejście: tablica obiektów ofert. Wyjście:
raport (dane). Żadnych efektów ubocznych.
**Powód:** wymóg zadania (funkcja musi działać offline i bez kosztów) **oraz** warunek techniczny —
tylko taki moduł skompiluje się przez `tests/tsconfig.json` i uruchomi czystym Nodem.
Podział plików (planowany): `lib/dedup-detect.ts` (czysta logika) + `lib/dedup-fetch.ts`
(pobranie danych z Allegro) + `lib/dedup-apply.ts` (wygaszanie). Granica jest twarda.

## D-4. Grupowanie WYŁĄCZNIE w obrębie jednego konta — [PROPOZYCJA]
Ten sam EAN na dwóch różnych kontach sklepu to normalna praktyka handlowa, nie duplikat.
Dedup działa na jednym wybranym koncie naraz (jak wszystkie pozostałe zakładki).
**Do potwierdzenia:** pytanie Q2.

## D-5. Jedyna dopuszczona akcja: END (odwracalne) — [PROPOZYCJA]
Wygaszanie przez istniejące `changeOffersPublication(accountId, ids, "END")`.
**Wyłączone z zakresu:** `hardEndOffers` („trwałe wyłączenie" — zerowanie stanu) oraz
jakakolwiek próba trwałego usunięcia (📗 w API Allegro **nie istnieje** dla wystawionych ofert).
**Powód:** END jest w pełni odwracalny przez `ACTIVATE`, a zadanie każe wybierać operację
bezpieczniejszą. Zerowanie stanu niszczy informację o stanie magazynowym — przy błędnej
klasyfikacji duplikatu to szkoda trudna do naprawienia.

## D-6. Dry-run wymuszany PO STRONIE SERWERA — [PRZYJĘTE, konwencja projektu]
Wzorzec z `app/api/cleanup/remove` i `app/api/descriptions/apply`: `const dryRun = body.dryRun !== false`
— czyli brak pola, `null`, `undefined` czy literówka **zawsze** znaczą „tryb próbny".
Realne wygaszenie wymaga jawnego `dryRun: false`. UI nie jest zabezpieczeniem, tylko wygodą.

## D-7. BRAK automatycznego „keepera" — decyzja zawsze ręczna — [PRZYJĘTE 2026-08-12, ZASTĄPIONE przez D-28 21.10]
**Odpowiedź użytkownika (dosłownie):** „Zależy mi, żeby aplikacja pobierała sobie oferty
z Allegro a następnie dawała znać, które oferty mają ten sam EAN z Allegro, żeby można było to
sprawdzić i ewentualnie usunąć poszczególne oferty ręcznie z poziomu ofertatora."

Wnioski wiążące dla implementacji:
- **Nie ma reguły keepera i nie ma automatycznego wyboru ofert do wygaszenia.** Problem
  „`stock.sold` = 30 dni" przestaje blokować cokolwiek — dane pokazujemy, nie wnioskujemy z nich.
- Zadanie zakładki: **pobrać oferty, dopasować po EAN, pokazać grupy** z pełnym kontekstem
  (nazwa, cena, stan, sprzedaż 30 dni, wiek, status, zdjęcie) i pozwolić **ręcznie** wygasić
  wskazane pojedyncze oferty.
- Kolumna „rekomendacja" (`ZACHOWAĆ` / `KANDYDAT_DO_USUNIĘCIA` / `DO_WERYFIKACJI`) zostaje,
  ale **wyłącznie jako podpowiedź informacyjna** — patrz D-12.

## D-8. Ochrona zestawów: jeden ZESTAW skaża CAŁĄ grupę — [PRZYJĘTE, wymóg zadania]
Jeśli w grupie po EAN jest choć jedna oferta sklasyfikowana jako ZESTAW → cała grupa
dostaje `DO_WERYFIKACJI`, żadna oferta z tej grupy nie może być kandydatem do wygaszenia
w **żadnym** trybie. Zestaw nigdy nie jest kandydatem.
Klasyfikacja przez konfigurowalne listy słów i wzorców + sygnały z danych (cena wyraźnie
wyższa od pojedynczych w grupie, wiele EAN-ów w opisie, ilość/wielopak w tytule).
Zasada rozstrzygająca: **w razie wątpliwości ZAWSZE `DO_WERYFIKACJI`, nigdy usuwanie.**

## D-9. Kopia zapasowa przed każdym END — [PROPOZYCJA]
Przed wygaszeniem: pełny zrzut JSON oferty do nowego klucza magazynu (`dedup-backups`),
wzorowany na `lib/image-backup-store.ts` (`withLock`, najnowsze pierwsze, limit wpisów).
Zapisujemy też decyzję i uzasadnienie — to jednocześnie dziennik audytu.
**Uwaga:** END jest odwracalny (`ACTIVATE`), więc zrzut służy głównie audytowi i odtworzeniu
kontekstu decyzji, a nie odtwarzaniu oferty od zera.

## D-10. Limity i wyjątki — [PROPOZYCJA]
- Górny limit wygaszeń **na jedno uruchomienie: 20** (konfigurowalny w UI, wymuszany na serwerze).
- Allowlist ofert/EAN-ów, których nigdy nie wolno tknąć — trwała, w magazynie (`dedup-allowlist`).
- Pobieranie danych stronicowane z przeglądarki, z `AbortController` (limit `maxDuration` tras).

## D-11. Progi podobieństwa tytułów — [PROPOZYCJA]
Domyślnie **≥ 0,90** (token-set + Jaccard, po normalizacji: małe litery, usunięcie znaków
specjalnych, sortowanie tokenów), próg konfigurowalny w UI. Tytuły poniżej progu przy tym samym
EAN → `DO_WERYFIKACJI`, nigdy `KANDYDAT_DO_USUNIĘCIA`. Kalibracja na realnych danych po
pierwszym dry-runie — dopiero wtedy próg da się uczciwie dostroić.

## D-12. NIC nie jest zaznaczone domyślnie — [PRZYJĘTE 2026-08-12, ZASTĄPIONE przez D-28 21.10]
W raporcie **żaden checkbox nie jest wstępnie zaznaczony**, także przy ofertach z podpowiedzią
`KANDYDAT_DO_USUNIĘCIA`. Użytkownik musi zaznaczyć każdą ofertę świadomie.
**Powód:** wstępne zaznaczenie zamienia „ręczną decyzję" w „kliknięcie Zatwierdź" — dokładnie
to, czego użytkownik nie chce, i najprostsza droga do wygaszenia niewłaściwej oferty.

## D-13. Oferta-ZESTAW: ostrzeżenie + osobne potwierdzenie, nie twarda blokada — [PRZYJĘTE 2026-08-12]
Skoro wybór jest ręczny (D-7), zakaz „nigdy automatycznie" jest spełniony z definicji.
Zestaw dostaje w UI wyraźny badge i **osobne potwierdzenie** przed wygaszeniem — wzorem
`allowThumbnailRemoval` przy usuwaniu zdjęć (`removeOfferImages`, `lib/allegro.ts:1124`).
Serwer odrzuca wygaszenie oferty sklasyfikowanej jako ZESTAW, dopóki żądanie nie nosi jawnej
flagi `allowSetRemoval: true`. Grupa z zestawem nadal dostaje `DO_WERYFIKACJI`.
**Powód:** blokada absolutna uniemożliwiłaby uprawnioną, świadomą decyzję człowieka; brak
blokady dopuszczałby przypadek. Osobna flaga wymusza świadomość.

## D-14. Sygnały ZESTAWU raportujemy z podaniem źródła — [PRZYJĘTE 2026-08-12]
Każdy sygnał zestawu nosi informację, **skąd** pochodzi („słowo »zestaw« w TYTULE",
„wzorzec »2x« w TYTULE", „słowo »gratis« w OPISIE", „cena 2,1× wyższa od mediany grupy",
„3 różne EAN-y w opisie"). Listy słów i wzorców są konfigurowalne.
**Powód:** skanowanie opisów daje fałszywe alarmy (np. „idealny do zestawu prezentowego"),
a przy ręcznej decyzji przejrzystość sygnału rozwiązuje problem lepiej niż jego usunięcie.

## D-15. Cena odstająca NIE czyni z oferty zestawu — [PRZYJĘTE 2026-08-12]
Sygnały TEKSTOWE (słowa, wielopaki, gratis, wiele EAN-ów w opisie) przestawiają
ofertę na `ZESTAW`. Cena odstająca **tylko podnosi status grupy** do `DO_WERYFIKACJI`
i pokazuje się jako sygnał, ale nie zmienia rodzaju oferty.
**Powód:** `kind === "ZESTAW"` ma twardą konsekwencję na serwerze (wymaga flagi
`allowSetRemoval`), a wysoka cena ma wiele niewinnych wytłumaczeń — inna marża,
większe opakowanie, inna wersja zapachu. Opieranie twardej bramki na stosunku cen
zalałoby raport ostrzeżeniami i nauczyłoby użytkownika je klikać na ślepo.
Pokryte testem: „F: droższa oferta NIE jest zestawem".

## D-16. Raport liczy się w PRZEGLĄDARCE — [PRZYJĘTE 2026-08-12]
`lib/dedup-detect.ts` nie ma zależności serwerowych, więc grupowanie i klasyfikacja
wykonują się po stronie klienta. Serwer dostarcza tylko dane (`/api/dedup/offers`).
**Zysk:** zmiana progu podobieństwa albo dopisanie słowa do słownika przelicza
raport **natychmiast**, bez ponownego pobierania — a pobranie EAN-ów całego konta
to kilka minut. Kalibracja progów (której to zadanie wymaga) staje się wykonalna.
**Granica bezpieczeństwa nie przesuwa się:** `/api/dedup/end` klasyfikuje ofertę
PONOWNIE na serwerze i nie ufa niczemu, co przyszło z przeglądarki.

## D-17. Brak kolumny „rekomendacja" per oferta — ODSTĘPSTWO od zadania — [PRZYJĘTE 2026-08-12]
Sekcja 3 pkt 7 zadania przewidywała rekomendację `ZACHOWAĆ` / `KANDYDAT_DO_USUNIĘCIA`
/ `DO_WERYFIKACJI` dla KAŻDEJ oferty. Zrezygnowano z tego świadomie, bo D-7
(późniejsza, wyraźna decyzja użytkownika) usuwa regułę keepera — bez niej nie ma na
czym oprzeć wskazania „ZACHOWAĆ", a wystawienie takiej kolumny „na czuja" byłoby
cichym wprowadzeniem reguły, której użytkownik nie chciał.
**Co jest zamiast:** status na poziomie GRUPY (`DUPLIKAT` / `DO_WERYFIKACJI`),
lista `reasons` po polsku oraz per oferta: rodzaj, sygnały zestawu z podaniem
źródła, podobieństwo tytułu i pełny kontekst handlowy. Wymóg „uzasadnienie każdej
decyzji" jest spełniony — brakuje wyłącznie automatycznego typowania.

## D-18. Akceptujemy GTIN-8/12/13/14, klucz kanoniczny to 14 cyfr — [PRZYJĘTE 2026-08-12]
Zadanie mówiło o EAN-13 i EAN-8. Przyjmujemy dodatkowo UPC-12 (produkty z USA —
w perfumerii występują) i GTIN-14, bo wszystkie używają tej samej cyfry kontrolnej
mod 10, a więc walidacja jest równie ostra. Do grupowania kod jest **dopełniany
zerami do 14 znaków** — tak porównuje się GTIN-y zgodnie ze standardem, dzięki czemu
UPC-12 „036000291452" i EAN-13 „0036000291452" trafiają do JEDNEJ grupy (to fizycznie
ten sam produkt). Pokryte testem: „UPC-12 i jego odpowiednik EAN-13 mają ten sam klucz".

## D-19. Rdzeń z gwiazdką w słownikach; „set" celowo BEZ gwiazdki — [PRZYJĘTE 2026-08-12]
Wpis kończący się gwiazdką dopasowuje słowo o dowolnej końcówce (`komplet*`).
Wymusiła to polska odmiana: „w KOMPLECIE", „z ZESTAWEM", „dwa PAKIETY" — wypisywanie
wszystkich form byłoby nie do utrzymania, a przeoczona forma to zestaw wpuszczony
do grupy „czystych duplikatów", czyli najgroźniejsza pomyłka w tej funkcji.
Osobny wpis `komplec*` obsługuje zmianę rdzenia (t → c) w celowniku.
⚠️ **„set" nie ma gwiazdki** — jako rdzeń zapalałby się w „SETting spray", „SETka",
„SETer". Pokryte testami fałszywych alarmów.

## D-20. Zrzuty ofert pod osobnymi kluczami, dziennik kompaktowy — [PRZYJĘTE 2026-08-12]
Pełny JSON oferty idzie do `dedup-snapshot:{konto}:{oferta}` (jeden klucz na ofertę),
a dziennik `dedup-audit` trzyma tylko metadane (maks. 500 wpisów).
**Powód:** opisy ofert bywają duże; upchnięcie kilkuset pełnych zrzutów w JEDNEJ
wartości Redisa przekroczyłoby limit rozmiaru i wywróciłoby cały dziennik.
Niepowodzenie zapisu kopii NIE blokuje operacji, ale jest widoczne w wyniku
i w dzienniku (`hasSnapshot: false`) — awaria nie może udawać sukcesu.

## D-21. Czyste duplikaty NA GÓRZE + wybór sortowania — [PRZYJĘTE 2026-08-12]
**Prośba użytkownika:** „na samej górze były czyste duplikaty, tzn. bez żadnych warunków.
Daj też możliwość sortowania."

- **Domyślny porządek zmieniony na `cleanFirst`**: najpierw grupy `DUPLIKAT` (zgodne tytuły,
  żadnej oferty-zestawu, żadnej odstającej ceny), potem `DO_WERYFIKACJI`.
  Wcześniej dominowała liczba ofert w grupie, więc czysty duplikat 2-ofertowy spadał pod
  grupę 3-ofertową wymagającą oglądania. Pokryte testem „S: czysty duplikat NA GÓRZE,
  mimo że jest mniejszy".
- **Sortowanie to OSOBNA czysta funkcja** `sortDuplicateGroups(groups, order)`, nie część
  `buildDedupReport`. Przestawienie kolejności nie przelicza raportu — przy setkach grup
  zmiana jest natychmiastowa.
- Porządki: `cleanFirst` (domyślny), `verifyFirst`, `mostOffers`, `priceSpread`, `name`, `ean`.
- **Każdy porządek kończy się tym samym rozstrzygnięciem remisów** (liczba ofert malejąco,
  potem EAN). Bez tego lista przeskakiwałaby przy każdej zmianie progów, a użytkownik
  czytający ją z góry na dół gubiłby miejsce.
- Nieznana wartość porządku (np. stara z pamięci przeglądarki) → cichy powrót do domyślnego,
  nie wyjątek. Sortowanie nie modyfikuje tablicy wejściowej (oba przypadki pokryte testami).
- W podsumowaniu doszły liczniki **„Czyste duplikaty"** i **„Do weryfikacji"**.

## D-22. Model 8 stanów zamiast „ok / nie ok" — [PRZYJĘTE 2026-09-16]
Binarne „zamknięte / niezamknięte" nie miało jak wyrazić przypadku, który był źródłem
całego problemu: **„Allegro zgłosiło sukces, a oferta nadal jest aktywna"**. Zlewał się on
z „polecenie jeszcze się przetwarza" w jedno `pending`.
Stany: `DETECTED`, `SKIPPED_UNCERTAIN`, `SKIPPED_BLOCKED`, `CLOSE_REQUESTED`,
`CLOSE_CONFIRMED`, `CLOSE_FAILED`, `VERIFICATION_PENDING`, `INCONSISTENT`
(`lib/publication-outcome.ts`).
**Zasada wiążąca:** `CLOSE_CONFIRMED` wymaga ponownego ODCZYTU oferty. Żaden inny stan nie
może być pokazany, policzony ani zapisany jako zamknięcie.

## D-23. Ponowna weryfikacja to WYŁĄCZNIE odczyt — [PRZYJĘTE 2026-09-16]
`POST /api/dedup/verify` nie wysyła polecenia END i nie ma prawa go wysłać.
**Powód:** domknięcie statusu „niepotwierdzone" nie może wymagać drugiego ZAPISU — powtórka
to powtórzone ryzyko, a użytkownik potrzebuje odpowiedzi na pytanie „co się właściwie stało",
nie kolejnej próby. Bez tej trasy stan `CLOSE_REQUESTED` byłby ślepą uliczką.

## D-24. Ochrona wariantów działa NIEZALEŻNIE od progu podobieństwa — [PRZYJĘTE 2026-09-16]
Token obecny w jednym tytule i nieobecny w drugim, wyglądający na znacznik wariantu (liczba
albo nazwa koloru), kieruje CAŁĄ grupę do `DO_WERYFIKACJI` bez względu na `titleSimilarity`.
**Powód:** `titleSimilarity` bierze `Math.max` z dwóch miar, więc może wynik tylko podnieść,
a Levenshtein na sklejonych tokenach jest zależny od długości tytułu — przy 75-znakowych
tytułach Allegro różnica wariantu ginie. Zmierzone: 0,9310 / 0,9726 / 0,9655 przy progu 0,90.
**Świadomie NIE zmieniono** miary ani progu: zmiana miary przesunęłaby do weryfikacji także
realne duplikaty, a podniesienie progu problemu nie rozwiązuje.
⚠️ Angielskie nazwy kolorów dopasowywane DOKŁADNIE (rdzeń zapalałby „red" w „REDukcja"),
polskie rdzeniem (odmiana). To ta sama zasada co zakaz gwiazdki przy „set" (D-19).

## D-25. Serwer sprawdza PRZESŁANKĘ duplikatu, nie tylko bezpieczeństwo — [PRZYJĘTE 2026-09-16]
Przeglądarka przysyła `expectedEans` (do której grupy przypisała ofertę), a serwer odczytuje
EAN **z Allegro** i porównuje. Niezgodność albo brak poprawnego EAN-u → `SKIPPED_UNCERTAIN`.
**Powód:** dotąd trasa duplikatów zamykała oferty, o których nie mogła wiedzieć, czy w ogóle
są duplikatami. To nie jest zaufanie do przeglądarki — to sprawdzenie, czy raport, na podstawie
którego użytkownik kliknął, jest jeszcze aktualny.

## D-26. Próg udziału w koncie od 50 ofert, nie od 5 — [PRZYJĘTE 2026-09-16]
Bariera przed AWARIĄ ALGORYTMU (20 % przeskanowanych ofert) włącza się dopiero przy skanie
na skalę konta. **Powód:** normalnym sposobem pracy jest skan kilkunastu wklejonych ID
i zamknięcie kilku z nich — przy niskim progu taki przebieg ZAWSZE go przekraczał.
Ostrzeżenie, które zapala się za każdym razem, przestaje być ostrzeżeniem: użytkownik uczy się
klikać je odruchowo. Poniżej 50 ofert chroni flat limit `DEDUP_MAX_PER_RUN`.

## D-27. Stare wpisy dziennika NIE są awansowane na „potwierdzone" — [PRZYJĘTE 2026-09-16]
Wpisy `result: "ok"` sprzed audytu mapują się przy odczycie na `CLOSE_REQUESTED`
+ pieczątka „sprzed weryfikacji". **Powód:** znaczyły dokładnie tyle, że polecenie zostało
wysłane — stanu oferty nikt nie sprawdzał. Przepisanie ich na `CLOSE_CONFIRMED` utrwaliłoby
to samo kłamstwo pod nową nazwą. Rzeczywisty stan ustala `scripts/dedup-audit-recheck.mjs`
(odczyt z Allegro, uruchamiany ręcznie, domyślnie podgląd).

## D-28. Podpowiedź i wstępne zaznaczenie słabszych ofert; zamykanie paczkami — [PRZYJĘTE 2026-10-21, ZASTĘPUJE D-7 i D-12]
**Prośba użytkownika (dosłownie):** „niech ofertator od razu zaznacza ofertę mniej atrakcyjną
checkboxem, żebym mógł jednym kliknięciem to usunąć. […] jak coś ma 1 wyświetlenie a coś 0, to
niech zaznacza tą ofertę z 0”. Odpowiedzi na pytania (21.10): kryterium **sprzedane → wizyty →
obserwujący**; limit 20 → **paczki po 20 pod jednym potwierdzeniem**.
- `lib/dedup-suggest.ts` (czysty, test `dedup-suggest`): w grupie `DUPLIKAT` zostaje oferta
  z najlepszymi wynikami, reszta jest zaznaczana po skanie (raz na skan; „Zaznacz podpowiedzi”
  ponawia). **Bez podpowiedzi**: grupa `DO_WERYFIKACJI`, zestaw, brak którejkolwiek z trzech
  liczb u którejkolwiek oferty, remis najlepszych. Nigdy cała grupa.
- Zamykanie: `planEndBatches` dzieli zaznaczenie na paczki ≤ 20 BEZ rozcinania grup (blokada
  „cała grupa” działa w obrębie żądania); żądanie niesie `runOfferCount`, a serwer liczy próg
  udziału (D-26) od całego przebiegu. Pułap jednego kliknięcia 500; od 25 ofert wpisanie liczby;
  „Przerwij” zatrzymuje kolejne paczki. Wszystkie bramki serwera (D-25, zestawy, aukcje, odczyt
  kontrolny) bez zmian.
**Powód zmiany:** użytkownik ocenił, że ręczne zaznaczanie przy setkach grup to strata czasu,
a dane handlowe wystarczają do jednoznacznego wyboru. Ryzyko D-12 („kliknięcie Zatwierdź”)
ograniczają: brak podpowiedzi przy niepewności, pieczątka z uzasadnieniem przy każdej ofercie,
tryb próbny, wpisanie liczby, odwracalność END.

## D-29. Inny tytuł = czysty duplikat; zamykanie jednym żądaniem; dopilnowanie zamknięcia — [PRZYJĘTE 2026-10-29, ZMIENIA D-11, D-24 i część D-28]
**Prośba użytkownika (dosłownie):** „jeżeli NIE MA żadnych dodatkowych informacji typu »+ krem«
»gratis« itd., tylko po prostu jest tytuł trochę inny, to flaguj to tak samo jak zapisane jest w MD.
Dodatkowo, wyłącz paczkowanie zamknięcia ofert ORAZ dopilnuj tego, żeby te oferty FAKTYCZNIE się
wyłączały”. Odpowiedzi na pytania (29.10): reguła **„zestaw + sprzeczny wariant”**, **jedno żądanie
do 200**, **dłuższe sprawdzanie + przycisk „Zakończ ponownie”** (bez automatycznego ponawiania END).
- **Status grupy** (`buildDedupReport`): `DO_WERYFIKACJI` wyłącznie przy zestawie/gratisie/„+”
  (`hasSet`), sprzecznym wariancie i ofercie z kilkoma EAN-ami. Rozjazd tytułów (D-11) i cena
  odstająca (D-15) zostają jako INFORMACJA w `reasons` i sygnale przy ofercie — statusu nie zmieniają;
  suwaki w ustawieniach opisane jako „tylko informacja”.
- **Wariant (D-24) tylko przy sprzeczności:** oba tytuły mają własny znacznik tego samego rodzaju
  (liczba / kolor) i znaczniki się różnią (50 vs 100 ml, red vs pink). Znacznik tylko po jednej
  stronie („50 ml” vs brak, „2026” w jednym tytule) to inaczej napisany tytuł.
- **Nowy sygnał zestawu „+ słowo” w TYTULE** (`PLUS_EXTRA_WORD_RE`): „… 100 ml + krem” bez gramatury
  dotąd nie był rozpoznawany — chronił go tylko próg tytułów. Wymaga odstępu przed „+” i ≥ 3 liter
  po nim („Anti-Age+ krem”, „Vitamin C + E” nie zapalają). W opisie nie działa (składniki).
- Zmierzone na syntetycznym koncie testu regresji (1000 ofert): DUPLIKAT 24 → 203 z 225 grup,
  179 grup z weryfikacji do czystych, 0 w drugą stronę. Migawka `dedup-regression` odświeżona
  `--update` za tą decyzją.
- **Zamykanie bez paczek:** `DEDUP_MAX_PER_RUN` 20 → 200 (także przywracanie i `DEDUP_VERIFY_MAX`);
  przeglądarka wysyła jedno żądanie. Powyżej 200 odmowa całego żądania (zasada domu nr 4), a w UI
  świadomy klik „zostaw zaznaczone pierwsze 200” (`planEndBatches(…)[0]`, bez rozcinania grup).
  Serwer: budżet oceny ofert 90 s (reszta = „nie podjęto próby”), kopie zapisywane równolegle (10),
  sufit 250 s pod `maxDuration = 300`; trasa przywracania 120 → 300 s.
- **Dopilnowanie zamknięcia:** odczyt kontrolny po END 5 prób (0/2/3/5/8 s, ~18 s) zamiast 3 × 2 s;
  potem przeglądarka sama dosprawdza SAMYM ODCZYTEM (`/api/dedup/verify`) po 10/20/30/60 s
  (~2 min, „Przestań sprawdzać”). 5xx / brak odpowiedzi na `/end` = oferty jako
  `VERIFICATION_PENDING` + to samo dosprawdzanie (zasada domu nr 3). Przycisk „Zakończ ponownie”
  (stany niepotwierdzone i `CLOSE_FAILED`) wysyła END jeszcze raz tylko na klik — serwer i tak czyta
  stan przed poleceniem, więc oferta zakończona w międzyczasie zostaje pominięta. Wynik ponowienia
  scalany z poprzednim raportem.
- **Logi:** jedna linia na żądanie — `[dedup] END konto …: wskazano, wysłano; potwierdzone, w toku,
  nieodczytane, rozbieżne, błędy, pominięte; czas` i `[dedup] SPRAWDZENIE …`.
- Bramki serwera (D-13, D-25, D-26, cała grupa, aukcje, lista wyjątków) bez zmian.

---

## D-30. Kryteria „która oferta zostaje”, poprawki wykrywania, sprzątanie z panelu wszystkich kont — [PRZYJĘTE 2026-11-04, ZMIENIA D-28]
**Kontekst:** Etap 4 audytu duplikatów (`docs/DUPLICATES_AUDIT.md`). Odpowiedzi użytkownika (04.11): kolejność
„sprzedane → obserwujący → promowanie → wizyty → starsza”, najpierw naprawić wszystkie potwierdzone błędy wykrywania,
bez pola „kto” (aplikacja ma jedno hasło).
- **Kryteria** w `config/dedup-keeper.ts` (`KEEPER_CRITERIA`), porównywane kolejno; pierwsze rozróżniające rozstrzyga.
  Promowanie = aktywny pakiet z `GET /sale/offers/promo-options` (raz na konto po skanie, `/api/dedup/promo`,
  best-effort; Allegro Ads niewidoczne). Starsza = `createdAt` pełnej oferty.
- **Brak danych** blokuje podpowiedź tylko, gdy porównanie do danego kryterium dochodzi (D-28: każdy brak blokował).
  Pełny remis — bez podpowiedzi. Zwycięzca musi mieć status ACTIVE (audyt 30.10).
- **Poprawki wykrywania** (osobne commity z testami): wariant z licznościami słów; EAN z zer odrzucany; słownik zestawów
  („100ml+krem”, „2-pack”, „duo”, „coffret”, „giftset”, „kpl”, „z kosmetyczką”; bez fałszywych „opakowanie 50 ml”,
  „paleta”, „X 50”; „& balsam” pominięte — „Dolce & Gabbana”); kilka kodów / produktów = niejednoznaczna; własny EAN
  w opisie jako GTIN-14; sygnał EAN-ów w opisie tylko przy skanie opisu; skan konta bez powtórzeń; zgoda na całą grupę
  na jeden przebieg. Migawka `dedup-regression` bez zmian (dane syntetyczne nie mają tych przypadków).
- **Sprzątanie:** w panelu „Duble na wszystkich kontach” przycisk „Sprzątaj (N)” przy koncie — przełącza konto i skanuje
  w 06 oferty z grup twardych; dalej zwykła ścieżka 06 (podpowiedzi, tryb próbny, wpisanie liczby od 25, kopia,
  odczyt kontrolny, dziennik, przywracanie). Nigdy automatycznego kończenia.

## D-31. Checker dubli na żywo — [PRZYJĘTE 2026-11-05]
**Kontekst:** Etap 3 audytu (`docs/DUPLICATES_AUDIT.md`). Odpowiedzi użytkownika (05.11): harmonogram „cron + otwarta
karta”, obecne duble = punkt startu, dziennik kopii z zakładki 02 jako źródło „ofertator”.
- **Źródło zmian:** przyrost indeksu 09 (`GET /sale/offer-events`, 24 h, tylko ACTIVE/ACTIVATING; nowa oferta =
  `OFFER_ACTIVATED`; kursor > 23 h → tani przegląd listy). Pełny skan ofert odrzucony (1 odczyt na ofertę).
- **Krok** (`lib/dup-watch-server.ts`): przyrost na kontach z gotowym indeksem (poza pełną przebudową) → grupy
  z indeksu tylko przy zmianie wersji kubełków (pamięć kubełków w ciepłej funkcji) → porównanie ze stanem
  (`lib/dup-watch.ts`) → świeży odczyt nowych ofert (data, sygnatura). Jeden krok naraz (`tryLock`).
- **Konto niegotowe** (błąd odczytu, budowa indeksu) — stan przenoszony, bez „zniknięć” i „nowych”; konto gotowe po
  raz pierwszy dostaje punkt startu.
- **Harmonogram** (`config/dup-watch.ts`): otwarta karta co 10 min (pierwszy krok 15 s po starcie), cron raz na dobę
  po synchronizacji indeksu. W nocy bez otwartej karty — opóźnienie do rana.
- **Źródło:** `lib/copy-journal.ts` (trasa `/api/allegro/copy`, pomocniczo, wynik w `journal`; `copyOffer` bez zmian).

## Odpowiedzi użytkownika (2026-08-12)

| Pytanie | Odpowiedź |
|---|---|
| **Q1** keeper | **Brak automatu** — grupy po EAN do wglądu, wygaszanie ręczne z ofertatora (→ D-7, D-12) |
| **Q2** zakres kont | **Jedno konto naraz** (→ D-4 potwierdzone) |
| **Q3** statusy | **Tylko `ACTIVE`** |
| **Q4** źródło ofert | **Całe konto** (skan z paskiem postępu) **+ lista ID** (import z pliku, wklejanie z Excela) |
