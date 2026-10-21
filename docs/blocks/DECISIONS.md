# DECISIONS.md — Dodatkowe akapity

Ustalenia projektowe. Status: **[PRZYJĘTE]** (uzgodnione z użytkownikiem),
**[PROPOZYCJA]** (moja, czeka na „tak/nie"), **[OTWARTE]** (bez odpowiedzi — nie buduj na tym).

Ostatnia aktualizacja: **2026-09-15** (koniec Etapu 1).

---

## D-1. Osobna zakładka 07, zmiany wyłącznie addytywne — [PRZYJĘTE]
Nowa, siódma zakładka „Dodatkowe akapity". Cały nowy kod w nowych plikach; w istniejących
tylko dopiski (`main-tabs.tsx`, `types/index.ts`, `tests/tsconfig.json`, dokumentacja).
Moduł musi dać się wyłączyć bez skutków ubocznych — usunięcie wpisu z `main-tabs.tsx`
wystarczy, bo nic poza nim nie woła tras `/api/blocks/*`.

## D-2. Brak bazy → klucze Redisa zamiast migracji — [PRZYJĘTE, wymóg techniczny]
Zadanie mówiło „zaproponuj migracje". W tym projekcie nie ma czego migrować (CONTEXT 2.1).
Model danych z sekcji 3 zadania jest odwzorowany 1:1 na klucze magazynu, z jedną zmianą:
`description_before` / `description_after` **wyprowadzone z ewidencji** do osobnych kluczy
`block-snapshot:{blockId}:{offerId}`, bo inaczej ewidencja 500 ofert nie zmieściłaby się
w jednej wartości. `id` rekordu ewidencji też zniknął — klucz naturalny `(blockId, offerId)`
w zupełności wystarcza i jest odporniejszy na duplikaty.

## D-3. Fingerprint zamiast identyfikatora sekcji — [PRZYJĘTE, wymóg techniczny]
Sekcje opisu Allegro nie mają ID, a dozwolony podzbiór HTML nie przepuszcza komentarzy ani
atrybutów (CONTEXT 2.4) — nie ma gdzie zapisać znacznika „to nasz blok".
`section_fingerprint` = SHA-256 kanonicznej postaci sekcji (posortowane klucze JSON, ciągi
białych znaków zwinięte, encje zdekodowane, cudzysłowy typograficzne ujednolicone, adres
zdjęcia bez query i kotwicy). **Wielkości liter w treści NIE zmieniamy** — „Pakujemy"
i „PAKUJEMY" to dwie różne treści, nie ta sama inaczej sformatowana.

## D-4. Własna implementacja SHA-256, bez `node:crypto` i bez nowej zależności — [PRZYJĘTE]
Moduł `lib/content-blocks.ts` jest importowany także przez warstwę przeglądarki (podgląd
bloku), a `node:crypto` wywróciłby build kliencki. Implementacja ma ~70 linii i jest
sprawdzona **wektorami NIST** oraz porównaniem z `node:crypto` na 12 próbkach, w tym na
granicach bloku 55/56/57 i 63/64/65 bajtów oraz na 100 kB. Nowa zależność zewnętrzna byłaby
tu nieproporcjonalna — i jest ryzykiem dla builda produkcyjnego (wdrożenie z katalogu).

## D-5. WŁASNA bramka zapisu, bez rozluźniania istniejącej — [PRZYJĘTE, krytyczne]
`applyOfferDescription` zabrania zmiany obrazów i **ma tak zostać** (CONTEXT 2.3).
Moduł ma własną: `verifyOnlyChange` — „dokładnie jedna sekcja różnicy, na wskazanej pozycji,
o oczekiwanym fingerprincie; pozostałe sekcje identyczne co do fingerprintu i kolejności".
Pokryte 11 testami, w tym przypadkami: wstawienie + podmiana cudzej sekcji, wstawienie dwóch
sekcji naraz, przestawienie kolejności, usunięcie nie tej sekcji, indeks poza opisem.

## D-6. Dry-run domyślny i wymuszany PO STRONIE SERWERA — [PRZYJĘTE, konwencja projektu]
`const dryRun = body.dryRun !== false` na obu trasach zapisujących. Brak pola, `null`
czy literówka zawsze znaczą „nic nie zmieniaj". UI nie jest zabezpieczeniem, tylko wygodą.

## D-7. Odczyt potwierdzający po każdym PATCH-u — [PRZYJĘTE, zasada domu]
Po zapisie czytamy ofertę i porównujemy fingerprinty. Gdy się nie zgadza → status
**`pending` / „niepotwierdzone"**, nigdy `ok`. Ta sama pułapka („awaria udaje wynik")
wystąpiła w tym projekcie **trzy razy**: analiza zdjęć, Duplikaty, usuwanie zdjęć
(CLAUDE.md sekcje 6, 9, 11). Wzorce: `patchOfferImages`, `verifyEnded`.

## D-8. Kaskada wycofywania — cztery ścieżki, dwa odstępstwa od zadania — [PRZYJĘTE]
Ścieżki 1, 2 i 4 dokładnie jak w zadaniu. Dwa świadome odstępstwa, oba **zwiększające**
bezpieczeństwo albo trafność:

1. **Ścieżka 3 (kotwica zdjęcia) szuka w CAŁYM opisie, nie tylko pod `section_index`.**
   Zadanie mówiło „sekcja pod `section_index` zawiera ten sam `image_url`". Adres zdjęcia
   jest jednak MOCNIEJSZYM identyfikatorem niż pozycja (to nasz wgrany plik), a ograniczenie
   do jednej pozycji wypychałoby do `ORPHANED` każdy przypadek, w którym ktoś dodał sekcję
   wyżej. Wieloznaczność nadal kończy się ręczną decyzją: gdy zdjęcie jest w kilku sekcjach
   i żadna nie stoi na zapisanej pozycji — **nie ruszamy opisu**.
2. **Dodatkowa bramka kształtu:** sekcja z trafionym zdjęciem, która ma więcej niż 2 elementy,
   NIE jest wycinana — mogła wchłonąć treść dopisaną ręcznie. Idzie do ręcznej decyzji.

## D-9. Piąty szczebel dla bloków tekstowych, ŚCIŚLE pod zapisaną pozycją — [PRZYJĘTE]
Blok `TEXT_ONLY` nie ma zdjęcia, więc bez tego każda korekta literówki wypychałaby go do
`ORPHANED`. Dopasowanie po podobieństwie ≥ **0,9** (znormalizowany Levenshtein), ale
**wyłącznie na sekcji stojącej pod zapisanym `section_index`** i wyłącznie gdy sekcja składa
się z samego tekstu. Przesunięty blok tekstowy NIE jest łapany — to była wyraźna decyzja
użytkownika i nie wolno jej po cichu rozszerzyć.
> Świadomie NIE używamy `titleSimilarity` z `lib/dedup-detect.ts` — tamta miara sortuje słowa,
> bo w tytułach kolejność jest przypadkowa. W akapicie kolejność słów JEST treścią.
> Reużywamy natomiast `levenshtein` z tego modułu, zamiast pisać drugą implementację.

## D-10. Blok jako JEDYNA sekcja opisu → ręczna decyzja — [PRZYJĘTE]
Allegro nie przyjmuje opisu bez sekcji. Wycięcie bloku z oferty, która ma wyłącznie ten blok,
skończyłoby się odmową Allegro w połowie joba. Łapiemy to PRZED wysyłką, czytelnym
komunikatem.

## D-11. `ORPHANED` blokuje ponowne zastosowanie — [PRZYJĘTE]
„Nie znaleźliśmy bloku" nie znaczy „bloku tam nie ma" — znaczy „nie umiemy go rozpoznać".
Ponowne wstawienie mogłoby podwoić treść. Wyjściem jest jawna decyzja człowieka
(`forgetApplication` — „Usuń wpis z ewidencji"), nie domyślne zachowanie automatu.

## D-12. Edycja opublikowanego bloku: ostrzeżenie + job aktualizujący — [PRZYJĘTE, ZBUDOWANE 21.10]
Zadanie kazało wybrać jedno z dwóch (sekcja 5.4). Wybrano ostrzeżenie zamiast blokady:
blokada z wymuszeniem duplikatu rozmnaża wpisy w bibliotece i przy poprawce literówki
w komunikacie zmusza do dwóch jobów, a i tak chroni tylko przed NIEŚWIADOMYM rozjazdem —
co robi już samo ostrzeżenie. **Do czasu wykonania joba aktualizującego blok jest oznaczony
„treść rozjechana z N ofertami" i nie wolno go stosować do NOWYCH ofert.**

> ✅ **ZBUDOWANE 21.10.2026** (decyzja użytkownika „Tak”; `87f70d4`): job aktualizujący = wsad z przeglądarki
> (jak dodawanie), `POST /api/blocks/update` → `updateBlockInOffer` (`lib/content-blocks-apply.ts`). Sekcję starej
> wersji odnajduje ta sama kaskada co wycofywanie; zapis przez bramkę `verifyOnlyChange` z rodzajem `replace`
> (ta sama liczba sekcji, zmieniona dokładnie jedna). Niejednoznaczne → opis nietknięty, „do ręcznej decyzji”,
> wpis w ewidencji bez zmian (blok dalej „rozjechany” — można wycofać albo usunąć wpis). Nowa wersja już w opisie →
> tylko korekta ewidencji. Brak potwierdzenia → `PENDING` ze STARYM odciskiem (ponowienie dokończy). Galerii
> (`images`) nie rusza. UI: „Zastosowania” → baner + „Sprawdź aktualizację bez zapisywania” / „Zaktualizuj w ofertach”.
> Testy: `content-blocks` (bramka `replace`), `blocks-apply` (próba, podmiana, ręczna decyzja, niepotwierdzone +
> ponowienie, korekta ewidencji, trasa). ⏳ Niesprawdzone na żywej ofercie.

## D-13. Pułapy: 500 ofert na przebieg, 10 na żądanie HTTP — [PRZYJĘTE]
Wyżej niż 30 w kopiowaniu ofert, bo tamta operacja tworzy NIEODWRACALNE oferty, a ta jest
odwracalna. Powyżej pułapu **odmawiamy CAŁEGO żądania** (`too_many_offers`) — ciche obcięcie
listy wygląda jak udany zapis wszystkiego.

## D-14. Limit sekcji: OSTRZEŻENIE, nie bramka — [PROPOZYCJA, do zamknięcia w Etapie 3]
Dokumentacja Allegro nie podaje w tym miejscu maksymalnej liczby sekcji, a `sanitizeTemplate`
tnie do 40 z komentarzem „rozsądny limit", nie „limit Allegro". Do czasu potwierdzenia:
ostrzegamy powyżej **20** sekcji, nie blokujemy, a odmowę Allegro raportujemy jako `failed`
z jego własnym komunikatem. **Po znalezieniu liczby w dokumentacji — zamienić na twardą
bramkę przed wysyłką** (wymóg sekcji 8 zadania: walidować, a nie łapać błąd z API).

## D-15. Oryginał zdjęcia w Redisie, limit 700 kB — [PRZYJĘTE przez użytkownika]
Wariant (a) z pytania Q3. Plik leży jako base64 pod `content-block-source:{blockId}`,
upload do Allegro następuje tuż przed PATCH-ami joba. Limit 700 kB wynika z ograniczenia
rozmiaru pojedynczego żądania REST w części planów Upstash (700 kB ≈ 935 kB base64);
realne zdjęcie do opisu waży 80–250 kB. To jedyna stała do podniesienia, gdyby zabrakło miejsca.
> Użytkownik: „uważam że wersja a będzie najlepsza. Po wdrożeniu, będziemy dokonywać
> ewentualnych zmian."
