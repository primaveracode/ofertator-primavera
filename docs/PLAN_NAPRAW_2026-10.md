# PLAN NAPRAW — październik 2026 (po audycie z 19.10)

> **Dla agenta po `/clear`.** Ten plik jest ZLECENIEM. Gdy użytkownik napisze **„wdrażaj”**, wykonujesz
> pakiety od P0 do P6 **po kolei, od góry do dołu**, bez dopytywania o każdy krok. Każdy pakiet kończy się
> testami, commitem i wdrożeniem na produkcję. Postęp odhaczasz w sekcji „Postęp” na dole i commitujesz,
> żeby po kompresji kontekstu albo kolejnym `/clear` dało się kontynuować od pierwszego nieodhaczonego punktu.
>
> Źródło znalezisk (z numerami linii na `222115b`): **`docs/AUDYT_2026-10-19.md`**. Numery linii mogły się
> przesunąć — **każde znalezisko najpierw potwierdź w kodzie**, dopiero potem poprawiaj. Jeśli okaże się
> nieaktualne albo fałszywe — odnotuj w „Postęp” jako „nieaktualne” i idź dalej.
> Kontekst projektu: `CLAUDE.md` (bloki na górze + „zasady domu” + przepis wdrożenia B).

---

## 0. Zgoda użytkownika i jej zakres

Użytkownik 19.10: „Chcę żeby po napisaniu »wdrażaj« robił wszystko to co zaplanowałeś, po kolei od góry do dołu”.
„Wdrażaj” = zgoda na:
- zmiany w plikach wymienionych w tym planie, **także w funkcjach chronionych** `lib/allegro.ts`
  (`patchOfferImages`, `removeOfferImages`, `restoreOfferImagesFromBackup`, `runOfferCommand`, `hardEndOffers`,
  `getOperationStatus`, `allegroFetch`…) i w `lib/dedup-*.ts` — w zakresie opisanym tutaj, nic ponad;
- commity i **wdrożenie produkcyjne po każdym pakiecie** (przepis B z `CLAUDE.md`: `.env.local` na bok w `trap`,
  potwierdzenie logami builda + alias + `/` 307, `/login` 200);
- wpisy w `config/changelog.ts` (zasada domu nr 12).

„Wdrażaj” **NIE** obejmuje (nie rób, nawet jeśli kusi):
- żadnych zapisów na prawdziwych ofertach Allegro i żadnych wywołań produkcji poza `curl /` i `/login`;
- płatnych wywołań Anthropic (nie są potrzebne — używaj atrap);
- zmiany domyślnego modelu pełnej analizy w 04 (Sonnet 5 zostaje — **pytanie otwarte do użytkownika**, zadaj je w raporcie końcowym);
- migracji na Next 15, wymuszającego CSP, `.vercelignore`, zmiany `uploadImageByToken` na domenę upload,
  „joba aktualizującego” bloki (D-12), etapu 3 w 08, Batch API, serwerowego limitu wydatków Anthropic;
- usuwania danych w Upstash (stare klucze najwyżej przestajemy czytać — nie kasujemy).

## 1. Zasady wykonania (obowiązują w każdym pakiecie)

1. **Kolejność w pakiecie:** potwierdź znalezisko → popraw → test (nowy albo rozszerzony) → następne zadanie.
   Po wszystkich zadaniach pakietu: pełne testy, `npx tsc --noEmit`, `npx next lint`, `rm -rf .next && npm run build`,
   przeglądarka w izolacji (gdy zmiana jest widoczna w UI), wpis changelog, commit, wdrożenie, potwierdzenie, odhaczenie.
2. **Testy:** polecenia w `README.md` → „Testy” (dwie kompilacje). Stan wyjściowy 19.10: wszystkie zielone
   (czysta logika 17 plików, serwerowe 14 plików + `dedup-regression`). **Nigdy nie wdrażaj na czerwono.**
   Każda zmiana w `lib/dedup-*.ts` musi przejść `dedup-regression` bez `--update`.
   Nowy czysty moduł → dopisz do `tests/tsconfig.json` (`files:`) i do polecenia w README.
3. **Gdy coś nie wychodzi:** po 2–3 rzetelnych próbach cofnij tylko to zadanie (`git checkout -- <pliki>`),
   odnotuj w „Postęp” jako „POMINIĘTE: powód” i idź dalej. Nie blokuj całego planu jednym zadaniem.
4. **Gdy zachowanie Allegro jest nieznane:** wybierz wariant zachowawczy (raczej „niepotwierdzone” niż „ok”,
   raczej odmowa niż zgadywanie) i zapisz to w raporcie.
5. **Izolacja lokalna** (zasada domu nr 9): `.env.development.local` z PUSTYM Upstash + atrapy wg `CLAUDE.md`
   („Pułapki tej sesji” 12.10, `scripts/thumbnails/ui-mock.js`, `tests/helpers/allegro-mock.js`). Po testach usuń
   `.env.development.local` i atrapy z `.data/` (ma zostać tylko `settings.json`). Dev server zatrzymaj PRZED buildem.
6. **Styl kodu:** komentarze po polsku, gęstość jak w otoczeniu, istniejące wzorce (`useSessionState`, `verifyGallery`,
   `dryRun !== false`, `too_many_offers`, `TIME_BUDGET_MS`, „nie podjęto próby”, pieczątka „niepotwierdzone”).
7. **Commit** na pakiet (albo kilka): `Aplikacja: <co> (pakiet Pn)`, zakończony
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Po wdrożeniu commit dokumentacji
   („Dokumentacja: wdrożenie pakietu Pn — dpl_…”) z aktualizacją nagłówka `CLAUDE.md` (produkcja = nowy `dpl_`,
   poprzedni na początek „Do wycofania”) i odhaczeniem w tym pliku.
8. **Changelog:** jeden wpis na pakiet, NA GÓRZE `config/changelog.ts`, język dla użytkownika, bez plików i commitów,
   `note` z „Przeładuj stronę (F5)”. Proponowane tytuły podane przy pakietach.
9. **Pułapki tej maszyny** (z `CLAUDE.md`): brak `python`; długie skrypty przez Write do scratchpada; pliki LF/CRLF;
   heredoc gubi `\`; regexy edytuj narzędziem Edit; `vercel logs` → `j.logs[].message`; w Bashu
   `export PATH="$PATH:$APPDATA/npm"`.

---

## P0 — Przygotowanie (bez wdrożenia)

- [ ] `git status` czyste (ten plan i audyt są już w commicie), `.data/` = `settings.json`, brak `.env.development.local`, port 3000 wolny.
- [ ] Pełne testy na HEAD — zapisz liczby w „Postęp” jako punkt odniesienia.
- [ ] `vercel inspect ofertator-primavera.vercel.app` = `dpl_AigkRvh2vjSeieWSGtzT3G4omUv5` (jeśli inny — zapisz, kontynuuj).

---

## P1 — Bezpieczeństwo danych (najpilniejsze)

### 1.1 Zakładka 04: stan przeżywa zmianę zakładki (audyt A2)
- `components/offer-cleanup.tsx`: cały stan przebiegu przenieś z `React.useState`/`useRef` na
  `useSessionState`/`useSessionRef` (`lib/session-state.ts`), klucze `cleanup:*` — wzór: `components/offer-duplicates.tsx`
  (`sk("…")`). Obejmuje co najmniej: pole ID, ustawienia, tryb, wyniki, statystyki, postęp, `analyzing`, filtr, liczbę
  pokazanych, zaznaczenia zdjęć, rozwinięcia, wyniki usuwania/podmiany, listę zmian sesji („Przywróć”), `AbortController`
  analizy i usuwania (→ `useSessionRef`), stan dialogów kosztu/przywracania.
- Pętle analizy i usuwania muszą pisać przez settery sesji (działają po odmontowaniu) — sprawdź, że bufor wyników
  (`RESULTS_FLUSH_MS`) nie trzyma referencji do odmontowanego komponentu.
- **Akceptacja (przeglądarka, atrapa fetch, 0 USD):** start analizy 30 ofert → zmiana zakładki → powrót: postęp rośnie,
  „Przerwij” działa, raport i lista „Przywróć” są. F5 czyści (tak ma być).

### 1.2 Zakładka 05: zapis nie nadpisuje zmian zrobionych po podglądzie (A3)
- Czysta funkcja `descriptionFingerprint(description)` (np. w `lib/allegro-description-html.ts` albo nowym czystym module;
  może użyć SHA-256 z `lib/content-blocks.ts`) — odcisk ZNORMALIZOWANEGO opisu (sekcje, typy, treść, adresy bez query).
- Podgląd (`app/api/descriptions/preview`) zwraca `baseFingerprint` oryginału; klient odsyła go w `apply`;
  `applyOfferDescription` porównuje ze świeżym odczytem → różnica = odmowa `description_stale`
  („Opis zmienił się po podglądzie (np. dodany blok) — odśwież podgląd”), status w raporcie „pominięte — zmieniony”.
- Brak `baseFingerprint` w żądaniu (stary klient) = odmowa z prośbą o F5 (nie zgadujemy).
- Test w `tests/description-logic.test.js` (odcisk) + serwerowy na atrapie (opis zmieniony między podglądem a zapisem → odmowa).

### 1.3 Odczyt potwierdzający po zapisie opisu (A4)
- `lib/offer-description.ts` `patchOfferDescription` (albo nowa `patchDescriptionConfirmed` używana przez wszystkie ścieżki):
  PATCH → GET → porównanie odcisków (po normalizacji obu stron, żeby kanonizacja HTML przez Allegro nie dawała fałszywych
  alarmów) → przy różnicy odczekaj 2,5 s i odczytaj ponownie → nadal różne = wynik „niepotwierdzone” (NIE drugi PATCH).
- Objęte: zapis (05), przywracanie opisów (05), `replaceDescriptionImage` (04 i 09), `undoDescription` w `lib/ean-photo-apply.ts`.
- `types/index.ts`: `DescriptionApplyResult.status` += `"pending"`; UI 05 i 04 — pieczątka „niepotwierdzone” (ton ostrzegawczy),
  toast warning, „Ponów nieudane i niepotwierdzone”. Log `[descriptions] PATCH opisu bez potwierdzenia`.
- Testy na atrapie (`tests/helpers/allegro-mock.js` obsługuje PATCH `description`; dodaj tryb „ignoruj zapis”): potwierdzone / niepotwierdzone.

### 1.4 „Przywróć poprzednie opisy” bezpiecznie (A5)
- `app/api/descriptions/restore`: `dryRun !== false` (podgląd: która kopia, z kiedy, przyczyna/źródło jeśli zapisane,
  różnica tekstu w skrócie), pułap 10 na żądanie z odmową `too_many_offers` (klient paczkuje), `TIME_BUDGET_MS`,
  **kopia bieżącego opisu przed przywróceniem** (reason `before-restore`), odmowa dla `unsupported`, zapis przez 1.3.
- UI (`components/offer-description-edit.tsx`): przycisk aktywny tylko dla ofert z wynikiem `ok` w tej sesji
  (**nigdy fallback „wszystkie zaznaczone”**), dialog z podglądem jak w 04 (`lib/image-restore-plan.ts` jako wzór), od 25 ofert
  wpisanie liczby.
- Test serwerowy: dryRun nic nie zapisuje; kopia `before-restore` powstaje; >10 → 400.

### 1.5 Duplikaty: bariera „duży udział” nie blokuje po cichu (A6)
- `components/offer-duplicates.tsx` `callEnd`: przy `large_share` NIE zamykaj dialogu (flaga omijająca `setConfirmOpen(false)`
  w `finally`) i pokaż ostrzeżenie + „Zakończ mimo to”; dodatkowo `toast.warning`.
- Akceptacja w przeglądarce: atrapa odpowiedzi `large_share` → dialog zostaje, ostrzeżenie widoczne, drugi klik wysyła `acknowledgeLargeShare: true`.

### 1.6 Duplikaty: nie da się po cichu wygasić CAŁEJ grupy (A7)
- Klient wysyła dla każdej grupy z zaznaczeniem listę ID jej aktywnych ofert (`groupMembers: Record<ean, string[]>`).
- `lib/dedup-apply.ts`: jeśli zbiór END obejmuje wszystkie aktywne oferty grupy → odmowa `whole_group` (z listą EAN-ów),
  chyba że `acknowledgeWholeGroup: true`. Brak `groupMembers` w żądaniu = odmowa (stary klient → F5).
- UI: w karcie grupy ostrzeżenie „zaznaczono wszystkie oferty tego EAN-u — produkt zniknie ze sprzedaży”; w dialogu
  checkbox „Rozumiem, kończę wszystkie oferty tych EAN-ów” wymagany do wysłania.
- Testy `tests/dedup-end.test.js` (odmowa / zgoda) + `dedup-regression` zielony.

### 1.7 Tytuły: brak fałszywego błędu przy 429 + potwierdzenie zapisu (A8)
- `lib/allegro.ts` `allegroFetch`: ponowienie 429 z `Retry-After` / backoffem (wzór z `allegroFetchByToken`), maks. 3.
- `getOperationStatus`: 429 i 5xx → `IN_PROGRESS` (dalsze odpytywanie), nie `FAILED`.
- `app/api/allegro/save`: `dryRun !== false` (próba = walidacja + odczyt bieżącego tytułu, bez PATCH); po zapisie
  GET `name` i porównanie → różny = „niepotwierdzone” (status w odpowiedzi, pieczątka w UI); stary tytuł zapisz w
  kopii `title-backup.{konto}.{oferta}` (TTL 180 dni przez `writeJsonMany(…, ttl)`) — do ręcznego ratunku, bez UI cofania.
- `components/title-optimizer.tsx`: wysyła `dryRun: false` po potwierdzeniu; `res.json()` z `.catch` → „stan nieznany —
  sprawdź ofertę” (nie błąd krytyczny zatrzymujący resztę).
- Test serwerowy na atrapie (nowy plik albo `optimize-route`): 429 na statusie → nie FAILED; brak `dryRun` → nic nie zapisane;
  odczyt ≠ wysłane → niepotwierdzone.

### 1.8 Wyłączanie: kopie stanów nie zerują się i nie giną (A9)
- `backupOffersStock`: nie zapisuj wpisu `available = 0`, jeśli dla oferty istnieje już kopia (zero nie nadpisuje realnego stanu).
- `lib/stock-backup-store.ts`: kopie per oferta `stock-backup.{konto}.{oferta}` (5 ostatnich, TTL 180 dni), stary wspólny klucz
  tylko do odczytu jako zapas (wzór: `lib/image-backup-store.ts`, `lib/description-backup-store.ts`).
  `getLatestStockBackups` = najnowsza kopia z `available > 0`.
- `restoreOfferQuantities`: wspólny budżet czasu (np. 240 s), grupy po ilości wysyłane równolegle (np. 4), grupy bez czasu →
  „nie podjęto próby”.
- Test serwerowy: HARD_END ×2 → RESTORE_STOCK przywraca pierwotny stan; 3×2000 ofert nie wypycha kopii.

### 1.9 Kopiowanie: bez przypadkowych duplikatów i zgubionych ofert (A10 + B 01–03)
- Pamięć sesji `copy:done:{źródło}->{cel}` z ID skopiowanych w tej sesji; przy kolejnym przebiegu takie ID są pomijane z
  widocznym komunikatem + checkbox „Kopiuj ponownie mimo to” (pole ID zostaje nietknięte — zasada 6).
- „Ponów tylko nieudane” NIE nadpisuje pola (uruchamia przebieg na liście nieudanych, pole zostaje).
- `copyOffers`: aktywacja w `try/catch` — wyjątek = oferty utworzone zostają w raporcie jako nieaktywne z numerem i ostrzeżeniem.
- Tryb próbny: bez uploadu zdjęć (tylko liczba zdjęć do wgrania).
- `fetchNamedCollection`: flaga błędu odczytu → komunikat „nie udało się pobrać listy … z konta docelowego”, nie „konto nie ma”.
- Status bez `publication.status` → nie „ACTIVE”, tylko „nieznany — sprawdź ofertę”.
- Testy na atrapie dla wyjątku aktywacji i trybu próbnego (brak POST `/sale/images`).

**Changelog P1:** „Bezpieczniejsze zapisy: opisy, tytuły, duplikaty, stany magazynowe i kopiowanie” (wymień w punktach to,
co widać: zakładka 04 pamięta raport po zmianie zakładki; opis nie nadpisze zmian zrobionych po podglądzie; „Przywróć opisy”
z podglądem; „niepotwierdzone” w opisach i tytułach; ostrzeżenie przy kończeniu całej grupy duplikatów; kopiowanie nie
skopiuje drugi raz tych samych ofert). `note`: F5.

---

## P2 — Fałszywe „niepotwierdzone”: Allegro zostawia stare zdjęcie na końcu galerii

Wzorzec do skopiowania: `replaceOfferImage` w `lib/allegro.ts` (ok. l. 2365–2393) + `verifyGallery` z `lib/ean-photo-publish.ts`.

### 2.1 Usuwanie zdjęć (04 i sprzątanie galerii w 07)
- `removeOfferImages`: ocena po odczycie przez `verifyGallery` względem listy docelowej i stanu sprzed; `exact`/`extra`
  (dołożone = zdjęcia z galerii sprzed zmiany, nie zaznaczone do usunięcia) = sukces z `warning`; `removed` liczone z odczytu
  (ile zaznaczonych faktycznie zniknęło), nie z różnicy długości.
- Gdy zaznaczone zdjęcie wróciło na koniec → status „niepotwierdzone” z treścią „Allegro przywraca to zdjęcie (zwykle z karty
  produktu) — ponawianie nic nie da” i bez zachęty do ponowienia.
- UI 04: pieczątka/tekst ostrzeżenia; siatka zawsze z odczytanej galerii.

### 2.2 Przywracanie zdjęć i „Cofnij” (04, 08, 09)
- `restoreOfferImagesFromBackup`: ocena `verifyGallery` (`exact`/`extra` = sukces z ostrzeżeniem), bez dosłownego porównania.
- Ponowienia nie dopisują identycznej kopii (pomijaj zapis kopii, gdy ostatnia jest identyczna) — właściwa kopia nie wypada z limitu 10.

### 2.3 Komunikat w 09/08
- `lib/ean-photo-apply.ts` (ok. l. 216) i `components/ean-photo-editor.tsx` (ok. l. 1256): ta sama logika co w podmianie —
  jeśli dołożone zdjęcie (po `imageId`) było w galerii sprzed zmiany → „Allegro zostawiło poprzednie zdjęcie na końcu galerii
  (zwykle zdjęcie z karty produktu, którego z oferty nie da się usunąć)”.

### 2.4 Zdjęcia karty produktu widoczne w kroku 3 (09)
- `lib/ean-photo-prepare.ts`: zwracaj adresy zdjęć karty (z `productSet` odczytanej oferty — bez dodatkowego żądania) w
  `PreparedOffer`; krok 3 oznacza je pieczątką „z karty produktu” w podglądzie przed → po.

### 2.5 Zakładka 04 po podmianie
- Zawsze przebuduj siatkę z `r.images` (nie tylko przy `warning`) — `components/offer-cleanup.tsx` ok. l. 1118.
- Zdjęcie zostawione przez Allegro: etykieta „zostawione przez Allegro (karta produktu)”, domyślnie nie zaznaczane do usunięcia.

**Testy:** `tests/cleanup-remove.test.js` i `tests/ean-photo-apply.test.js` — tryb atrapy `extra` (stare zdjęcie na końcu):
usuwanie → ok z ostrzeżeniem; zaznaczone wraca → niepotwierdzone z właściwym tekstem; przywracanie → ok z ostrzeżeniem.
**Changelog P2:** „Mniej fałszywych »niepotwierdzone« przy zdjęciach”. `note`: F5.

---

## P3 — Brakujące elementy i średnie błędy w zakładkach

Każdy punkt potwierdź w kodzie (`docs/AUDYT_2026-10-19.md` sekcja B). Kolejność dowolna w obrębie pakietu.

**04**
- [ ] Odmowa Anthropic dla całego konta (401, „credit balance”, `anthropic-workspace-id`, 403) → trasa `analyze` zwraca 4xx
      z kodem `anthropic_account`, klient przerywa przebieg z jednym czytelnym komunikatem.
- [ ] Przycisk „Ponów niesprawdzone i bez oceny” (oferty z `notChecked` albo `failedCount > 0`; cache nie płaci drugi raz) — przez `requestAnalysis` (bramka kosztu).
- [ ] Eksport: `notChecked` → „NIE SPRAWDZONO” przed „BRAK ZDJĘĆ” (`lib/export-cleanup.ts`); XLSX `!cols` = liczba kolumn. Test czysty dla `export-cleanup` (dopisz do `tests/tsconfig.json`).
- [ ] Podmiana zdjęcia w opisie: `expectedUrl` (klient wysyła adres z siatki) i sprawdzenie pozycji PRZED wgraniem pliku (`replace-image/route.ts`); niezgodność → `stale_position`.
- [ ] Podmiana w galerii: odczyt i kontrole (miniatura, katalog, pozycja) zawsze przed uploadem.
- [ ] Odpowiedź nie-JSON (504) przy podmianie → komunikat „stan nieznany — sprawdź ofertę” (`UNKNOWN_STATE_NOTE`).
- [ ] „Wczytaj zdjęcia (bez analizy)”: oferty z błędem jako wiersze `notChecked`, „Przerwij”, `.catch` na `json()`, trasa `cleanup/images` odmawia >20 (`too_many_offers`), klient paczkuje (równolegle jak dziś).
- [ ] Model spoza białej listy w `analyze` → 400 `model_not_allowed` (zamiast cichej zamiany).
- [ ] `fetch` do Anthropic w `lib/image-analysis.ts` z `AbortSignal.timeout` (np. 90 s) → błąd zdjęcia „bez oceny”, nie zawieszenie.
- [ ] Szacunek kosztu pełnego rulesetu: tokeny z `lib/image-cost.ts` (warstwa modelu, założenie 2000×2000) i realna liczba zdjęć, gdy galerie są wczytane; w przeciwnym razie 8 zdjęć/ofertę. Tekst: „szacunek, nie górna granica”.
- [ ] Typ pliku przy podmianie rozpoznawany z bajtów (`lib/image-dimensions.ts`), nie z nagłówka klienta (galeria i opis).

**05 i 07**
- [ ] Trasy `descriptions/apply` (>10) i `preview` (>5) → `too_many_offers` zamiast ucinania; `TIME_BUDGET_MS` z „nie podjęto próby”.
- [ ] Limit polecenia AI (`instruction`) 4000 znaków → 400.
- [ ] Zapis opisów: „Przerwij” (`AbortController`), niewysłane paczki w raporcie jako „nie podjęto próby” i w „Ponów”.
- [ ] Eksport raportu podglądu/zapisu w 05 (CSV/XLSX, wzór `lib/export-blocks.ts`).
- [ ] Ochrona kolorów (`lib/description-edit.ts` `COLOR_STEMS`/`COLOR_RE`): granica słowa na początku (`(?<!\p{L})` z flagą `u`), usuń rdzenie wieloznaczne w kosmetykach: `aqua`, `kremow`, a `biał` niech nie łapie „białk…”; angielskie kolory tylko pełne słowa (`rose`≠„rosemary”, `gold`≠„golden”). Testy w `description-logic` na: „Aqua (INCI)”, „białko”, „Rosemary”, „Golden”, „kremowa konsystencja” → brak alarmu; „odcień Rose”, „kolor biały” → alarm.
- [ ] ReDoS: wzorce użytkownika ≤ 200 znaków, odrzucenie zagnieżdżonych kwantyfikatorów (heurystyka `(…+)+`, `(…*)*`, `(…+)*`) z komunikatem.
- [ ] Tryb regex: obsługa `$1`…`$9` w zamianie (albo jasna informacja w UI — wybierz obsługę).
- [ ] Koszt AI przy błędnym JSON/odmowie: `usage` zwracane także z błędem i doliczane w UI.
- [ ] Bloki: zapisy (`apply`, `remove`) ponawiane w kliencie TYLKO przy 429; przy 5xx/sieci/504 → „stan nieznany” bez automatycznej powtórki (ryzyko podwójnego bloku).
- [ ] Bloki: trasa `POST /api/blocks/verify` (tylko odczyt) — sprawdza wpisy `PENDING` i aktualizuje ewidencję (`APPLIED` / zwolnienie wpisu); przycisk „Sprawdź ponownie” przy niepotwierdzonych; „Usuń wpis z ewidencji” także dla `PENDING`.
- [ ] Bloki: „Ponów nieudane” nie nadpisuje pola ID; oferty pominięte limitem czasu dostają „nie podjęto próby” i są w ponowieniu.
- [ ] Bloki: komunikat `block_stale` mówi prawdę: „Ten blok zmieniono po dodaniu do ofert. Wycofaj go z ofert i dodaj ponownie” (bez odsyłania do nieistniejącej aktualizacji) — w `apply`, `library`, `image`.
- [ ] `imageIsAlive` z `AbortSignal.timeout(5000)`.

**06**
- [ ] 5xx na PUT polecenia → brak zadania / `UNKNOWN` (rozstrzyga odczyt), nie sztuczne FAIL (`runOfferCommand`, `publication-outcome.ts`).
- [ ] Dziennik: oferta z błędem pobrania (nic nie wysłano) → `decision: "SKIPPED"`.
- [ ] Własne słowa zestawu (`extraSetWords`) wysyłane do `/api/dedup/end` i używane w `reviewOffer`.
- [ ] „Przywróć zakończone”: dialog, tryb próbny, odczyt potwierdzający `publication.status`, wpis w dzienniku, blokada ponownego wysłania, przywrócone oferty wracają do raportu.
- [ ] `verify`: >limit → `too_many_offers` + budżet czasu.
- [ ] Lista wyjątków: porównanie po kluczu GTIN (`normalizeEan(...).key`).
- [ ] „Skanuj całe konto”: `scanning` ustawiane przed pobraniem listy (brak dwóch skanów naraz).
- [ ] Odpowiedź nie-JSON przy zamykaniu → „stan nieznany — użyj Sprawdź stan”; dziennik dopisywany przed weryfikacją.
- [ ] Eksport wyniku zamykania (CSV/XLSX).
- [ ] `dedup-regression` zielony.

**01–03**
- [ ] Optymalizacja AI tytułów: powyżej 25 tytułów dialog z liczbą i szacunkiem kosztu; „Przerwij”; toast liczy gotowe i błędy osobno.
- [ ] Wyłączanie: od 25 ofert potwierdzenie wpisaniem liczby (END, HARD_END, RESTORE_STOCK); eksport CSV wyniku; „Ponów nieudane”; w raporcie HARD_END liczba ofert, których END nie potwierdzono (wynik END nie jest ignorowany).
- [ ] Kopiowanie: eksport CSV „źródłowa → nowa oferta”; pozostały budżet czasu przekazywany do aktywacji.

**08 i 09**
- [ ] Nowy skan w 08 czyści zaznaczenie i wyniki publikacji (`thumbnails:pub:*`).
- [ ] Stan publikacji 08 (`publishing`, `progress`, `abortRef`) w `useSessionState`/`useSessionRef`; oferty `running` wykluczone z ponownego wyboru.
- [ ] Przycisk skanu zablokowany w trakcie publikacji.
- [ ] Wspólne zmniejszanie pliku > 4 MB: wydziel `uploadBlob` z `ean-photo-editor.tsx` i użyj w 08; `publishBlock` sprawdza `processed.bytes`.
- [ ] Serwer (`validateApplyItem` w `lib/ean-photo-apply.ts`): odmowa, gdy `target.length > 16`; limit brany z jednej stałej (`MAX_OFFER_IMAGES` z konfiguracji).
- [ ] „Cofnij”: przycisk „Sprawdź bez zapisu” w oknie cofania (trasa ma już `dryRun`).
- [ ] Eksport 08: kolumna statusu publikacji.
- [ ] Baner kosztu 08: ile ofert doszło przez „Tryb dokładny”; kafelek i baner liczą to samo.
- [ ] „Wymaga zdjęcia” w 08 → link/przycisk „Wgraj zdjęcie w zakładce 09” (przejście do 09 z numerem oferty w wyszukiwarce, jeśli prosto; inaczej sam link z instrukcją).

**Changelog P3:** wpis zbiorczy „Drobne braki uzupełnione” z punktami per zakładka (tylko to, co widać). `note`: F5.

---

## P4 — Bezpieczeństwo aplikacji

- [ ] **Next.js 14.2.23 → 14.2.35** (i `eslint-config-next` 14.2.35): `npm install next@14.2.35 eslint-config-next@14.2.35`,
      `npm audit --omit=dev` przed/po (zapisz), pełne testy + build + przeglądarka (logowanie, każda zakładka renderuje się,
      Worker ORT w 08 ładuje się z `/ort/1.30.0/`). Migracja na 15.x — NIE (zapisz jako propozycję).
- [ ] **Limit prób logowania:** `app/api/login` — licznik per IP w magazynie (`login-fail.{ip}`, TTL 15 min, 10 prób → 429
      z komunikatem); porównanie hasła stałoczasowe.
- [ ] **Ciasteczko sesji:** podpisany token HMAC (Web Crypto — middleware działa w środowisku edge) z datą ważności 30 dni
      i losowym identyfikatorem; klucz = HMAC z `APP_PASSWORD` (zmiana hasła unieważnia sesje). Wylogowanie czyści ciasteczko.
      Jednorazowo wyloguje wszystkich — napisz to w changelogu (`note`).
- [ ] **Nagłówki** w `next.config.mjs` `headers()`: `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`
      (TYLKO ta dyrektywa — bez pełnego CSP), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
      Sprawdź w przeglądarce, że nic nie przestało działać (Worker, wasm, zdjęcia allegroimg).
- [ ] **Usuń martwe trasy:** `app/api/allegro/disconnect` (+ `clearAllAccounts` w `lib/token-store.ts`, jeśli nieużywane) i
      `app/api/allegro/offer/[offerId]` — wcześniej grep, że nikt nie woła (19.10: nikt).
- [ ] **Otwarte przekierowanie** `app/login/page.tsx` (`next`): akceptuj tylko ścieżki, dla których
      `new URL(next, location.origin).origin === location.origin`; odrzucaj `\`.
- [ ] **Middleware:** wyjątek tylko dla `=== "/api/cron/ean-index"` (nie cały prefiks).
- [ ] `identifyAccount` (`lib/allegro.ts`): bez `sub`/`user_name` → odmowa zapisu konta z komunikatem (zamiast `jti`/`Math.random()`).
- [ ] `lib/settings-store.ts`: zapis pod `withLock("settings")` po świeżym odczycie.
- [ ] `.env.example`: dopisz `CRON_SECRET=` z komentarzem.

**Changelog P4:** „Bezpieczeństwo logowania” — limit prób, nowa sesja. `note`: „Po aktualizacji trzeba raz zalogować się ponownie”.

---

## P5 — Upstash: mniej operacji i sprzątanie

- [ ] **Indeks EAN** (`lib/ean-index-store.ts`, `lib/ean-index-sync.ts`): nie zapisuj rekordu oferty ani wiersza kubełka, gdy treść
      (bez znacznika czasu) się nie zmieniła; znacznik `at` poza rekordem (w stanie konta albo pomijany); zapisuj tylko kubełki,
      które faktycznie się zmieniły. Testy `ean-index-sync` + `ean-index-search` zielone, dopisz test „drugi przebieg bez zmian = 0 zapisów rekordów”
      (atrapa magazynu licząca polecenia — wzór `tests/storage-cache.test.js`).
- [ ] **TTL** (przez `writeJsonMany(…, ttl)` albo nowy parametr `writeJson`): `image-backup.*`, `description-backup.*`,
      `stock-backup.*` 180 dni; `ean-photo-op.*` 180 dni; `dedup-snapshot:*` 90 dni. Klucze istniejące bez TTL zostawiamy (nie kasujemy).
- [ ] **Usunięcie konta** (`app/api/allegro/accounts` DELETE): sprząta klucze indeksu EAN tego konta (`deleteKeys`).
- [ ] **Blokady** (`lib/storage.ts` `withLock`): odstęp wykładniczy 120 → 1000 ms zamiast stałych 120 ms.
- [ ] **Stare wspólne klucze** `image-backups` / `description-backups`: czytaj je tylko, gdy kopii per oferta brak dla danej oferty
      (nie przy każdym podglądzie); nie kasuj.
- [ ] Martwy odczyt `getDedupSnapshot` — usuń funkcję albo zostaw z TTL (zapis zostaje dla ręcznej diagnozy).

**Changelog P5:** zwykle niewidoczne dla użytkownika — wpis tylko, jeśli coś widać (np. szybszy indeks); inaczej pomiń.

---

## P6 — Porządki: testy, dokumentacja, martwy kod

- [ ] Testy jednostkowe `lib/publication-outcome.ts` (tablica decyzji: zadanie × odczyt → stan; `normalizeTaskStatus`) — dopisz moduł do `tests/tsconfig.json`.
- [ ] `tests/dedup-end.test.js`: popraw nazwy 1D/1E zgodnie z tym, co sprawdzają; dodaj przypadek „zapis poszedł, odczyt po nim zawiódł → VERIFICATION_PENDING”.
- [ ] Test na atrapie dla `applyBlockToOffer` (dodanie bloku: potwierdzone, niepotwierdzone, idempotencja).
- [ ] `package.json`: skrypt `"test"` uruchamiający obie kompilacje i wszystkie pliki (+ regresję); poprawny `description`.
- [ ] `scripts/dedup-audit-recheck.mjs`: ładowanie `.env.local` (`process.loadEnvFile` z Node ≥ 20.12 albo parsowanie ręczne) i blokada przy `--apply` obejmująca odczyt.
- [ ] Martwy kod (każdy przed usunięciem grep po całym repo): raporty jobów bloków (`newJobId`, `saveJob`, `listJobs`, `getJobItems`, `appendJobItems`+`jobId` jeśli klient nie wysyła), `deleteBlockSource` (jeśli nieużywane), `getLatestImageBackup`, `IMAGES_PER_CALL`, `listStockBackups`, `isConfirmedClose`, `needsReverification`, `DEFAULT_ANALYSIS_MODE`, `sessionStateSize`, `TITLE_MOBILE_VISIBLE`, martwy status `FAILED` w ewidencji bloków.
- [ ] README: domyślne modele (Haiku 5.5), opis zakładki 08 (etap 4 publikuje), lista plików testów i liczby, `npm test`; komentarz w `app/login/page.tsx` („dziewięciu narzędzi”).
- [ ] `CLAUDE.md`: nowy blok na górze z podsumowaniem wykonania planu (co wdrożone jakimi `dpl_`, co pominięte i dlaczego, pytania do użytkownika); stare bloki zostają jako historia.

**Changelog P6:** pomiń, jeśli nic nie widać w aplikacji.

---

## Raport końcowy dla użytkownika (po P6)

Krótko, po polsku: które pakiety wdrożone (`dpl_` nie trzeba podawać), co pominięto i dlaczego, co użytkownik ma zrobić
(F5, jednorazowe ponowne logowanie po P4), oraz pytania otwarte:
1. Model pełnej analizy w 04: zostaje Sonnet 5 czy Haiku 5.5 (jak wszędzie)?
2. Czy planować migrację na Next 15.x?
3. Czy budować „aktualizację bloku” (D-12) i etap 3 w 08?
4. Czy limit budżetu jest ustawiony w panelu Upstash (Pay as You Go od 19.10)?

---

## Postęp (agent aktualizuje i commituje po każdym pakiecie)

| Pakiet | Stan | Commit / `dpl_` | Uwagi (pominięte, nieaktualne) |
|---|---|---|---|
| P0 | ✅ 19.10 | — | Stan wyjściowy: 1898 testów w 29 plikach + regresja zielone; produkcja = `dpl_AigkRvh2…` (zgodnie z planem). |
| P1 | ✅ 19.10 | `e26d4bb` = `dpl_5AvfH7zz65WbotPX4f8K2QAjNNQU` | Wszystkie 1.1–1.9 zrobione. Testy: 1940 w 33 plikach + regresja (nowe: descriptions-write 12, title-save 7, stock-restore 5, copy-offers 5; dedup-end +6, description-logic +7). Przeglądarka (atrapa fetch, 0 USD): 04 analiza 30 ofert → zmiana zakładki → postęp rośnie, „Przerwij” działa; 06 large_share → dialog zostaje, zgoda na całą grupę wymagana; 05 zapis z odciskiem + „niepotwierdzone” + przywracanie z dialogiem. Z P3 zrobione przy okazji: 05 „Przerwij” przy zapisie i „nie podjęto próby”, apply >10 → too_many_offers z budżetem czasu; 06 nie-JSON przy zamykaniu → komunikat „stan nieznany”. Zmiana zachowania: `/api/allegro/save` i `/api/descriptions/restore` domyślnie tryb próbny. |
| P2 | ✅ 20.10 | `f4be393` = `dpl_8dxUXgCQ73DB3SgjhTssfXh2NZLL` | 2.1–2.5 zrobione. Testy 1946 w 33 plikach + regresja (cleanup-remove +5, ean-photo-prepare: catalogImages, ean-photo-apply 17: nowy tekst). `retryUseless` tylko gdy zapis PRZETWORZONY (galeria ≠ przed) — przy „ignore” ponowienie nadal ma sens. `saveImageBackup` zwraca znacznik (identyczna kopia → znacznik istniejącej). Przeglądarka (atrapa fetch): usunięcie z dołożonym zdjęciem karty → raport „usunięto” + ostrzeżenie, pieczątka „zostawione przez Allegro”, konsola czysta. |
| P3 | ✅ 20.10 (w trzech etapach — prośba użytkownika „rozbij na etapy”) | `8ee401f`, `c9c573d`, `fc28e5b` | Etapy niżej — każdy osobno: testy, build, commit, wdrożenie. |
| P3a — 04, 05, 06, 07 | ✅ 20.10 | `8ee401f` = `dpl_Evwoz9YgpDWfWrFB3pk4oqLS1v3n` | 04: analiza 401/403/kredyty = koniec przebiegu, `model_not_allowed`, limit 90 s na Anthropic, typ pliku z bajtów i wszystkie sprawdzenia PRZED wgraniem (galeria i opis), `expectedUrl` w opisie, eksport „NIE SPRAWDZONO”, `images` >20 → odmowa, „Przerwij” przy wczytywaniu, koszt z `estimateImageCost`. 05: AI >5 → odmowa, polecenie ≤ 4000 zn., budżet 250 s, opłacone tokeny liczone także przy błędzie, kolory bez fałszywych trafień w środku słów, ochrona przed złośliwym regexem, `$1–$9`, eksport raportu CSV/XLSX. 06: `extraSetWords` w ocenie, wyjątek EAN po kluczu GTIN, dziennik zapisany przed weryfikacją, verify z limitem i budżetem, przywracanie przez `/api/dedup/restore` (podgląd → dialog → ACTIVATE → odczyt → dziennik, oferta wraca do raportu, bez drugiego ACTIVATE), skan konta blokuje przycisk od początku, eksport wyniku zamykania. 07: `/api/blocks/verify` (PENDING → odczyt), brak odpowiedzi = stan nieznany, „Ponów nieudane”, poprawione komunikaty `block_stale`. Silnik poleceń: 5xx/brak odpowiedzi na PUT = stan nieznany (decyduje odczyt), nie „odrzucone”. Testy: export-cleanup 9 (nowy), dedup-end +5 (grupa 7, 35 łącznie), 1F i copy-offers dostosowane do stanu nieznanego; atrapa: ACTIVATE ustawia ACTIVE. Łącznie **2012 testów w 35 plikach + regresja**. Przeglądarka (atrapa fetch): 06 zamknięcie → „Przywróć zakończone” → podgląd (dryRun) → dialog → zapis → przycisk znika, oferta wraca do raportu, toast „Przywrócono 1 ofertę”; render 04/05/07, konsola czysta. |
| P3b — 01, 02, 03 | ✅ 20.10 | `c9c573d` = `dpl_5soAH6cEcmMfcLFa1YCohpVrVLjy` | 01: powyżej 25 tytułów AI dialog z liczbą i szacunkiem (`lib/title-cost.ts`: ~3 zn./token, 2 zapytania na tytuł, modele „zawsze myślące” 800 tok. wyjścia), „Przerwij” (`AbortController`; niewysłane = bez kosztu, w locie = „przerwano w trakcie”), toast: gotowe / z błędem / przerwane osobno. 03: od 25 ofert END/HARD_END/RESTORE_STOCK = wpisanie liczby (ACTIVATE bez), wynik per oferta `PublicationResult.offers` (`offerResultsFromTasks` w `lib/publication-outcome.ts`; brak zadania = bez potwierdzenia, odmowy lokalne RESTORE_STOCK = błąd), eksport CSV/XLSX, „Ponów nieudane i niepotwierdzone” (pole ID nietknięte), HARD_END `endUnconfirmed` + kolumna „Zakończenie (END)”, odpowiedź nie-JSON = „stan nieznany”. 02: eksport CSV źródło → nowa; `runOfferCommand(..., { pollBudgetMs })`, aktywacja po kopiowaniu czeka `activationPollBudgetMs` (reszta budżetu + 25 s, 5–90 s), status ACTIVE tylko przy zadaniu SUCCESS tej oferty. Testy: `write-reports` 14 (nowy, czysty; `publication-outcome.ts` i `title-cost.ts` dopisane do `tests/tsconfig.json`), stock-restore +2, copy-offers +1; atrapa: `endTaskStatus`. Łącznie **2029 w 36 plikach + regresja**. Przeglądarka (atrapy fetch, 0 USD): 01 — 30 tytułów → dialog, 0 wywołań przed potwierdzeniem, „Przerwij” po 16 wysłanych → 8 gotowe, 8 w locie, 14 niewysłanych, żadnego wywołania po przerwaniu; 03 — HARD_END 30 ofert: przycisk zablokowany do wpisania „30”, eksport CSV z kolumną END, „Ponów” wysłał 2 oferty, pole ID nadal 30 linii; 02 — eksport CSV źródło → nowa. Przy okazji: odmiana „zostaną 2–4 oferty” w dialogu 03. |
| P3c — 08, 09 | ✅ 20.10 | `fc28e5b` = `dpl_3knuLsixBAck5R8ctRoEazaEYVt3` | 08: `publishing`/`progress`/`revision` w `useSessionState`, `abortRef` w `useSessionRef` (publikacja i „Przerwij” przeżywają zmianę zakładki); oferty `running` poza wyborem; `pub.reset()` przy nowym skanie, przycisk skanu zablokowany w trakcie publikacji (z napisem). Wspólne `lib/upload-blob.ts` (`prepareUploadBlob`, wydzielone z `ean-photo-editor.tsx`) — 08 zmniejsza plik > 4 MB zamiast odmowy. „`publishBlock` sprawdza `processed.bytes`” zrobione jako `willShrinkUpload` + `publishSummary.shrink` (liczba w dialogu), NIE jako blokada — po zmniejszeniu plik przechodzi, a odmowę i tak zgłasza wgrywanie z czytelnym komunikatem. Serwer `validateApplyItem`: `target.length > MAX_OFFER_IMAGES` → odmowa; `MAX_GALLERY_IMAGES = MAX_OFFER_IMAGES` (jedna stała). Okno „Cofnij” (08/09): „Sprawdź bez zapisu” (`dryRun: true`, okno zostaje otwarte z wynikiem, brak wpisu w historii). Eksport 08: kolumny „Publikacja — status/komunikat”. Kafelek „Do oceny modelem” = `toClassify.length` (jak baner), podpis i baner z liczbą „z Trybu dokładnego” (`viaDeep`). „Wymaga zdjęcia” → wskazówka do 09 (zakładki nie da się przełączyć z kodu bez zmian w `main-tabs.tsx` — sam opis kroków). Testy: thumbnail-publish +7 (38), ean-photo-apply +1 (21). Łącznie **2037 w 36 plikach + regresja**. Przeglądarka (atrapy fetch): 09 historia → „Cofnij całą operację” → „Sprawdź bez zapisu” = 1 żądanie `dryRun: true`, „Można cofnąć: 2 z 3… pominięte 1… Nic nie zostało zmienione”, okno zostaje; render 08, konsola bez błędów z plików 08/09. Publikacji 08 z prawdziwym skanem w przeglądarce NIE przeklikano (wymaga atrapy `scripts/thumbnails/ui-mock.js`) — logika publikacji bez zmian poza stanem sesji. |
| P4 | ✅ 21.10 (etapy a, b) | `827c21a`, `a56d7db` | |
| P4a — logowanie | ✅ 21.10 | `827c21a` = `dpl_FXSKD5THVpMg6TaWRzqo5yEjxYeX` | `lib/auth.ts` przepisany: token `v1.{exp}.{id}.{HMAC}` (Web Crypto, klucz z `APP_PASSWORD`), `verifySessionToken` przez `crypto.subtle.verify`, `passwordMatches` (porównanie skrótów), `safeNextPath`. `lib/login-guard.ts`: `login-fail.{ip}` (pierwszy wpis `x-forwarded-for`), 10 / 15 min → 429 + `Retry-After`, zapis pod `withLock`, TTL; błąd magazynu nie blokuje logowania. Middleware: wyjątek tylko `=== "/api/cron/ean-index"`. Test `auth-login` 12 (token, wygaśnięcie, podmiana daty, stare ciasteczko, limit, czyszczenie licznika, `safeNextPath`, middleware). Przeglądarka (hasło lokalne): złe hasło → komunikat, dobre z `next=//zly.example` → `/`, API 200 z sesją, 401 po wylogowaniu. Produkcja: API bez sesji 401. |
| P4b — reszta P4 + Haiku w 04 | ✅ 21.10 | `a56d7db` = `dpl_5dXYH3cCuEdRUv5TMDg2g3cAi7qa` | Next/eslint-config-next 14.2.35 (przypięte dokładnie). `npm audit --omit=dev`: przed 12 podatności (1 krytyczna — next, 31 zgłoszeń), po 12 (next 23 zgłoszenia; reszta tylko w 15/16 — `fixAvailable` 16.4.2, zmiana główna; pozostałe: braces, nanoid, postcss, postcss-selector-parser, source-map-js w narzędziach builda). Nagłówki w `next.config.mjs` (`/:path*`); sprawdzone: ORT `.mjs` `application/javascript`, `.wasm` `application/wasm`, `WebAssembly.compileStreaming` i `import()` ORT działają. Usunięte `/api/allegro/disconnect` (+`clearAllAccounts`) i `/api/allegro/offer/[offerId]` (404 lokalnie; `getOffer` zostaje — używa go `/api/allegro/save`). `identifyAccount`: brak `sub`/`user_name` → `AllegroError` 502 `account_id_missing` (callback pokazuje komunikat). `settings-store`: `updateSettings` = `withLock("settings")` + świeży `readJson`. `.env.example` + `CRON_SECRET`. Decyzja 1: `DEFAULT_VISION_MODEL_ID = "claude-haiku-5-5"` + ostrzeżenie w 04 (pełny ruleset na Haiku 5.5 niemierzony). Bez nowego testu dla `identifyAccount` (wymaga atrapy OAuth). |
| P5 | ✅ 21.10 | `688f62a` = `dpl_64sawX6miHhhxmfce7Mtt6UJQke2` | Indeks EAN: `recordHash` (2× FNV-1a, treść bez `at`) w wierszu jako `h`; `applyIndexChanges` czyta kubełki NAJPIERW, pomija rekord o tym samym `h`, wiersz odświeża tylko znacznik `at`, gdy starszy niż 3 dni (inaczej `pickStale` > 7 dni pętliłby te same oferty), kubełek bez zmian nie jest zapisywany. Testy `ean-index-sync` 17–18 (pełna przebudowa 300 ofert bez zmian = 0 zapisów rekordów i kubełków; zmiana 1 oferty = 1 + 1). TTL przez `writeJson(key, value, ttlSeconds)`: `image-backup.*`, `description-backup.*`, `ean-photo-op.*` 180 dni, `dedup-snapshot:*` 90 dni (`stock-backup.*` miał już TTL). `deleteAccountIndex` (stan + 64 kubełki + rekordy + strony listy) wołane po `removeAccount`, błąd tylko w logu; test 19. `withLock`: 120 → ×1,6 → 1000 ms + losowe 0–40 ms. `listOfferImageBackups`: stary `image-backups` tylko, gdy brak kopii per oferta (opisy już tak działały). `getDedupSnapshot` usunięty (nikt nie czytał). Bez wpisu „Co nowego” (niewidoczne). |
| P6 | ✅ 21.10 | `f70c30b` = `dpl_J3heHVXq8ajMwJPQyDYbCnXq5bcj` | Testy: `publication-outcome` 27 (nowy czysty), `blocks-apply` 7 (nowy, atrapa), `dedup-end` 1D/1E przemianowane zgodnie z treścią + 1G (atrapa `readFailAfterCommand`). `npm test` = `scripts/run-tests.mjs` (powłoka tylko dla `npx` — ścieżka `node` ze spacją). `package.json` `description`. `dedup-audit-recheck.mjs`: `process.loadEnvFile(.env.local)` PRZED magazynem (powłoka wygrywa), informacja Upstash/pliki, `--apply` czyta dziennik na świeżo pod blokadą. Martwy kod usunięty: raporty jobów bloków (store + `jobId` w trasach i typach — D-12 nie potrzebuje, będzie wsadem z przeglądarki), `deleteBlockSource`, `getLatestImageBackup`, `IMAGES_PER_CALL`, `DEFAULT_ANALYSIS_MODE`, `isConfirmedClose`/`needsReverification` (+ stałe), `sessionStateSize`, `TITLE_MOBILE_VISIBLE`; `listStockBackups` już nie istniał. POMINIĘTE: status `FAILED` w ewidencji bloków — używa go kafelek „Błędy” w 07 (usunięcie = zmiana UI, zysk zerowy). README: modele (Haiku 5.5 wszędzie), 08 etap 4, 09 publikacja, `npm test`, liczby; komentarz w `app/login/page.tsx`. Bez wpisu „Co nowego” (niewidoczne). |
