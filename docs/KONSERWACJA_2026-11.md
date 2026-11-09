# Pełna konserwacja kodu — 2026-11 (PRZERWANA 09.11, do wznowienia)

Prośba użytkownika (09.11): „sprawdź poprawność kodu w ofertatorze, żadnych błędów, żadnych fałszywych wyników — PEŁNA
konserwacja”. Stan: przegląd tylko do odczytu, **w kodzie nic nie zmieniono**. Wznowienie: „wznów konserwację z
`docs/KONSERWACJA_2026-11.md`”.

## 1. Zrobione 09.11
- Bazowo (HEAD `3dfd5ec`): `npm test` — wszystkie zielone; `npx tsc --noEmit` — 0; `npm run lint` — 0. Build nie uruchamiany.
- `npm audit --omit=dev` — 0 podatności. Dev: 8 × moderate (minimatch w `typescript-eslint`, tylko linter); `npm audit fix
  --force` cofnąłby `eslint-config-next` do 15 — NIE stosować. `npm outdated`: Next 16.4.2 → 16.4.5 (łatka, do decyzji).
- Przekrojowo bez uwag: każda trasa zapisująca ma `dryRun !== false`; każdy serwerowy GET ma `cache: "no-store"`
  (wyjątek bez znaczenia: `HEAD` w `lib/content-blocks-apply.ts:97`, trasa POST).
- Przeglądy (8 recenzentów, po obszarze). SKOŃCZONE 4: rdzeń, 04, 05, 07 (§3). PRZERWANE 4 (do powtórzenia, §2):
  01/02/03/10, 06, 08, 09.

## 2. Plan wznowienia
1. Uruchomić 4 brakujące przeglądy (brief w §4 — ten sam dla wszystkich, zmienia się zakres).
2. KAŻDE znalezisko z §3 i nowych przeglądów zweryfikować samemu w kodzie (znaleziska recenzentów NIE są sprawdzone).
3. Lista potwierdzonych od najpoważniejszych → decyzje A/B/C u użytkownika. Funkcje chronione z `lib/allegro.ts`
   (CLAUDE.md §4 pkt 7) — tylko za zgodą.
4. Poprawki etapami (kod → testy → `tsc`, lint, build → izolacja → „Co nowego” → commit → wdrożenie za zgodą → logi).

## 3. Znaleziska (NIEZWERYFIKOWANE; P = recenzent oznaczył jako prawdopodobne)

### Rdzeń (allegro, storage, auth, ustawienia) — 14
1. średnia/wysoka — `lib/allegro.ts:563-606` + `app/api/allegro/save/route.ts:194-201`: `getOperationStatus` nie zna 202
   (operacja w toku → `FAILED`) i czyta `data.status` zamiast `operation.status` → tytuł 01 „błąd” mimo zapisu. Atrapa
   `tests/helpers/allegro-mock.js:352` zwraca 200 — test tego nie złapie.
2. średnia — `lib/allegro.ts:2910-2914, 2964-2972, 3079-3089` (→ `publication/route.ts:149-159`): odpytywanie po
   przyjętym PUT bez try/catch → wyjątek sieci = 500 dla całej operacji (stan nieznany jak porażka); HARD_END: END nie
   idzie; RESTORE_STOCK `:3442-3468`: wyjątek jednej grupy kasuje raport wszystkich.
3. średnia — `lib/allegro.ts:3268`, `lib/publication-outcome.ts:440`, `lib/allegro.ts:1807-1809`: 03 i aktywacja w 02
   „ok” tylko z zadania SUCCESS, bez odczytu oferty (§4 pkt 1).
4. średnia — `lib/login-guard.ts:38-54` + `app/api/login/route.ts:48-58`: blokada sprawdzana przed zliczeniem → równoległe
   żądania omijają limit 10 prób.
5. średnia P — `lib/storage.ts:172-183` + `lib/allegro.ts:343-387` + `lib/token-store.ts:102`: `withLock` po 8 s wykonuje
   `fn` bez blokady; fetch tokenu bez limitu czasu → możliwy podwójny refresh / nadpisanie tokenu.
6. niska — `lib/allegro.ts:2279-2290`: po 2× 5xx komunikat „zdjęcia bez zmian”, choć odczyt pokazuje zmianę.
7. niska — `components/settings-provider.tsx:142-152`: `clearAnthropicKey` nie sprawdza `res.ok` (fałszywe „Usunięto”).
8. niska — `lib/allegro.ts:64, 709-714`: margines ważności tokenu 60 s przy operacjach do 265 s.
9. niska — `app/api/cron/ean-index/route.ts:28`: `CRON_SECRET` przez `!==` (nie w stałym czasie).
10. niska — `proxy.ts:28`: `startsWith("/api/login")` zamiast równości.
11. niska — `lib/token-store.ts:86`: ponowne logowanie konta kasuje nadaną nazwę.
12. niska — `components/settings-dialog.tsx:364-372`: usunięcie konta (i indeksu EAN) jednym kliknięciem, bez potwierdzenia.
13. niska P — `app/api/settings/anthropic-key/verify/route.ts:19`: „Sprawdź klucz” z pamięci instancji (60 s).
14. niska P — `lib/allegro.ts:2557-2593`: `replaceOfferImage` gubi notę przy `orderMatches === false`.

### 04 Analiza zaśmieconych — 16 (recenzent: fałszywego „czysto” brak; NIVEA sprawdzana przed modelem; cache z modelem)
1. wysoka — `components/offer-cleanup.tsx:372-377`, `app/api/cleanup/remove/route.ts:151-160`: zdjęcie galerii obecne też
   w opisie da się zaznaczyć do usunięcia; Allegro je odkłada na koniec → zmiana miniatury, błędna przyczyna „karta”.
2. średnia — `offer-cleanup.tsx:1470-1478`, `lib/image-restore-plan.ts:51-83`: „Przywróć” z pierwszej kopii (remove) nie
   cofa późniejszej podmiany → [A′,A,B,C] „potwierdzone”.
3. średnia — `lib/image-restore-plan.ts:77-83`: `noop` ignoruje kolejność → „galeria jak w kopii” nieprawda.
4. średnia — `offer-cleanup.tsx:3206-3291`, `:3129-3203`: brak potwierdzenia liczbą od 25 (usuwanie, przywracanie).
5. średnia P — `offer-cleanup.tsx:901-961`, `lib/image-analysis.ts:760/911`: równoległe oferty ze wspólnymi zdjęciami
   płacą 2× (brak fal).
6. średnia/niska P — `app/api/cleanup/analyze/route.ts:135`, `lib/image-analysis.ts:1006/855`: brak terminu wewnątrz
   analizy, cache zapisywany na końcu → przy 300 s opłacone oceny przepadają.
7. niska/średnia — `app/api/cleanup/replace/route.ts:184-205`, `offer-cleanup.tsx:1346`: `patch_unconfirmed` jako `error`
   bez kopii; gałąź `pending` martwa.
8. niska P — `lib/image-analysis.ts:422, 651`: `looksLikeRefusal` przed parsowaniem → dodatkowe płatne wywołania.
9. niska — `offer-cleanup.tsx:980-983, 962-967, 2164-2176`: „Przerwij” + szybki restart → stary `finally` psuje nowy
   przebieg; analiza nie blokowana przy `loadingImages`.
10. niska — `offer-cleanup.tsx:873-883, 1680-1687`: ponowienie nadpisuje/kasuje zaznaczenia (§4 pkt 6).
11. niska — `analyze/route.ts:232-252`, `offer-cleanup.tsx:353-377, 1398, 2226`: liczniki liczą zdjęcia z karty i usunięte.
12. niska — `offer-cleanup.tsx:753-790`: „Analizuj wszystkie” bez deduplikacji ID; `setText` nadpisuje pole ID.
13. niska — `offer-cleanup.tsx:2495-2497`: tryb infografik pokazuje „Pewność 100%”.
14. niska — `offer-cleanup.tsx:1173-1210`: wyciek `URL.createObjectURL`.
15. niska — `offer-cleanup.tsx:619`: bramka kosztu od 6 ofert, dokument mówi od 5; teksty 6 vs 8 zdjęć.
16. niska P — `lib/analysis-exclusions.ts:41-43`: pusty tytuł omija zakaz NIVEA.

### 05 Opisy — 17 (pozycje 7, 8, 9, 13, 14, 16 recenzent potwierdził uruchomieniem na `tests/out`)
1. wysoka — `components/offer-description-edit.tsx:610-645`: zwykły `useState`; zmiana zakładki → pętle biegną dalej
   (płatny model), wyniki i `savedThisSession` giną, łatwo puścić 2×.
2. wysoka — `offer-description-edit.tsx:862-877, 996`: wyniki przywracania w `applyResults` → „Ponów nieudane” zapisuje
   ponownie EDYCJĘ i cofa przywrócenie.
3. średnia — `lib/offer-description.ts:258-271, 309`: 5xx/brak odpowiedzi na PATCH opisu = „odrzuciło”, bez odczytu
   (§4 pkt 1, 3); oferta poza `savedThisSession`.
4. średnia — `offer-description-edit.tsx:2063-2112`: zapis bez potwierdzenia liczbą od 25.
5. średnia — `app/api/descriptions/preview/route.ts:381`: AI zmienia nagłówki mimo „Nie zmieniaj nagłówków”, weryfikacja
   tego nie widzi.
6. średnia P — `lib/offer-description.ts:446-536`, `descriptions/replace-image/route.ts:143-151`: podmiana zdjęcia w opisie
   bez galerii → stare zostaje w galerii, nowe na koniec (reguła 09.11).
7. średnia — `lib/description-edit.ts:402, 652, 416-421`: znacznik frazy chronionej zawiera cyfrę → zamiana cyfr podmienia
   jedną frazę chronioną inną.
8. niska/średnia — `lib/description-edit.ts:646-658`: zamiana na surowym HTML psuje encje (`&amp;` → `iamp;`).
9. niska/średnia — `preview/route.ts:377-378`, `lib/description-diff.ts:22`: zmiana tylko układu sekcji = „bez zmian”.
10. średnia P — `lib/description-ai.ts:327-334`: odmowa modelu w poprawnym JSON = „bez zmian”.
11. średnia P — `offer-description-edit.tsx:568-574, 731-733`: brak blokady podwójnego uruchomienia podglądu/zapisu.
12. niska — `lib/offer-description.ts:599-656`: przywracanie nie sprawdza zmiany opisu od trybu próbnego.
13. niska — `lib/description-diff.ts:73-101`: wstawienie na początku = wszystkie „zmienione”.
14. niska — `lib/description-edit.ts:558-562`: `{{kolor}}` = pierwszy wyraz kolorowy w opisie („zielonej”).
15. niska — `lib/allegro-description-html.ts:328-330`: `<li><p>` gubi listę.
16. niska — `lib/allegro-description-html.ts:585-591`: `&#99999999;` → `RangeError`, oferta trwale „nie udało się”.
17. niska — `lib/content-blocks.ts:210-217`: odcisk zrównuje cudzysłowy → potwierdza niezapisaną zmianę cudzysłowów.

### 07 Dodatkowe akapity — 16
1. wysoka — `app/api/blocks/verify/route.ts:101-112`: verify szuka tylko `sectionFingerprint` → REMOVED mimo bloku w ofercie
   (stary odcisk po aktualizacji / wariant) → druga kopia bloku przy ponownym dodaniu.
2. wysoka — `lib/content-blocks-apply.ts:203, 299-305` (+ `blocks/apply/route.ts:188-198`): 5xx na PATCH = błąd bez
   odczytu i bez wpisu → blok w ofercie, którego nie da się wycofać.
3. wysoka P — `lib/content-blocks.ts:191-200`: porównanie po pełnym adresie, nie `imageId` (Allegro zmienia adres) —
   nie sprawdzone, czy dotyczy opisu; przed zmianą sprawdzić ewidencję na produkcji.
4. średnia — `components/offer-blocks.tsx:1647-1816, 1520`, `lib/export-blocks.ts:34-43`: ostrzeżenia nie wyświetlane ani
   eksportowane.
5. średnia — `lib/content-blocks-locate.ts:211`: IMAGE_ONLY + tekst sprzedawcy = wariant bloku → cudzy tekst wycięty.
6. średnia — `blocks/verify/route.ts:77-85` + `offer-blocks.tsx:1233`: > 50 PENDING → zawsze błąd, UI nie dzieli.
7. średnia/niska — `offer-blocks.tsx:584-589, 861-871`: > 500 ofert — kolejny przebieg znów bierze pierwsze 500.
8. niska/średnia — `lib/content-blocks-apply.ts:575-578, 832-834`: aktualizacja gubi stary adres zdjęcia → zostaje w
   galerii po „Wycofaj”.
9. niska — `content-blocks-apply.ts:284-293`: PENDING przy ponowieniu = „już zastosowany” bez potwierdzenia.
10. niska — `offer-blocks.tsx:1289-1301`: kafle liczników nieodświeżane.
11. niska — `offer-blocks.tsx:753-756`: po przerwaniu „Przetworzono 500 z 500”.
12. niska — `offer-blocks.tsx:942, 1513`: odmowa w paczce ≥ 2 = „nic nie zostało zmienione”.
13. niska — `offer-blocks.tsx:776, 1267, 1536`: potwierdzenie liczbą od `> 25` zamiast `>= 25`.
14. niska — `lib/content-blocks-store.ts:343, 367-383`: kopie opisu bez TTL, wiek od `appliedAt` → świeża kopia kasowana.
15. niska — `offer-blocks.tsx:659-748, 296-300`: przebieg nieprzerywany przy odmontowaniu.
16. niska — `app/api/blocks/image/route.ts:113-127`: oryginał zapisany przed udanym uploadem.

## 4. Brief recenzenta (do wznowienia)
Jeden wspólny brief, zmienia się tylko ZAKRES. Recenzent działa tylko do odczytu: nie edytuje, nie uruchamia
`next dev`, builda ani `npm test` (wolno pojedynczy plik testu), nie wywołuje Allegro ani Anthropic. Najpierw czyta
`CLAUDE.md` (§4, §6, §11) i punkt zakładki w `docs/ZAKLADKI.md`.

Szuka: fałszywego sukcesu (bez odczytu potwierdzającego, stan nieznany jako wynik, złe liczniki); utraty lub cichego
obcięcia danych; błędnego parsowania wejścia; naruszeń zasad domu (§4); wyścigów w UI; wyjątków wywracających
operację masową. Pomija styl, refaktory i znane słabości z §11.

Każde znalezisko weryfikuje u wywołujących i w testach. Raport po polsku, do ~20 pozycji, w formacie:
`plik:linia — waga — POTWIERDZONE/PRAWDOPODOBNE`, potem Błąd / Scenariusz / Poprawka.

Zakresy przerwanych przeglądów:
- **01/02/03/10:** `lib/{title,title-cost,prompt,parse,parse-offer-ids,parse-offer-titles,csv,copy-journal,
  stock-backup-store,republish-offers,republish-search,export-table,utils}.ts`; trasy `optimize`,
  `allegro/{copy,copy-settings,publication,save}`, `republish/search`; UI `title-optimizer`, `offer-copy`, `offer-disable`,
  `republish-offers`, `results-table`.
- **06:** `lib/{dedup-*,dup-audit*,dup-watch*,export-duplicates,offer-gtin}.ts`; trasy `dedup/**`, `dup-audit/**`,
  `dup-watch/**`; UI `offer-duplicates`, `dup-audit-panel`, `dup-watch`. Dodatkowo: stan listy z `docs/DZIENNIK.md`
  (30.10) po D-30 — co naprawione, co nadal otwarte.
- **08:** `lib/{thumbnail-*,allegro-thumbnail,image-phash,image-resample,export-thumbnails}.ts`; trasy `thumbnails/*`;
  UI `thumbnail-fix`, `thumbnail-fix-parts`, `thumbnail-publish`, `white-background-choice`, `multipack-restore`.
- **09:** `lib/{ean-*,offer-gtin}.ts`; trasy `ean-index/**`, `ean-photos/**`, `cron/ean-index`; UI `ean-photo-editor`,
  `ean-photos`, `ean-search-panel`, `ean-photo-history`. Szczególnie zmiana z 09.11 (`docs/EAN_PHOTO_UPDATE.md` §4i).
