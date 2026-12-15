# Mapa D — 08 „Poprawa miniatur”, 09 „Zmiana zdjęć po EAN”, cron indeksu EAN

Audyt statyczny (tylko czytanie kodu), 10.12.2026. Gałąź `claude/ofertator-primavera-audit-5b850d`.
Bez uruchamiania testów, serwera i buildu; bez sieci. Komentarze i nazwy testów traktowane jako twierdzenia.
Ścieżki względem korzenia repo. „TF” = `components/thumbnail-fix.tsx`, „TP” = `components/thumbnail-publish.tsx`,
„EE” = `components/ean-photo-editor.tsx`, „EH” = `components/ean-photo-history.tsx`, „EP” = `components/ean-photos.tsx`,
„ES” = `components/ean-search-panel.tsx`, „EA” = `lib/ean-photo-apply.ts`.

## 1. Tabela funkcji (20)

| # | Zakładka | Akcja w UI (tekst, plik:linia) | Trasa API (metoda) | Funkcja w lib/ | Wywołanie zewnętrzne | Potwierdzenie (odczyt kontrolny) | Komunikat dla użytkownika |
|---|---|---|---|---|---|---|---|
| F1 | 08 | „Skanuj (bez kosztów)” TF:1786–1805 (tryb „Konta”) | `/api/thumbnails/list` (GET) TF:614 | `listOffersForAccount` (lib/allegro), `thumbnailExclusionFor` lib/thumbnail-multipack.ts:67 | Allegro GET lista ofert | n/d (odczyt) | toast „Skan zakończony…” TF:687; notatki o urwanej liście TF:619–623, o limicie stron TF:665 |
| F2 | 08 | to samo „Skanuj” (oferty spoza sita / tryb „Wybrane oferty”) TF:601, TF:682 | `/api/thumbnails/galleries` (POST) TF:494 | `readOfferForThumbnails` lib/thumbnail-scan.ts:42, `isEroticaCategory` :319 | Allegro GET oferta + kategorie | n/d | błąd per oferta `o.error` TF:515, TF:545 |
| F3 | 08 | „Sprawdź treść miniatur…” TF:1911 → dialog kosztu TF:2189–2289, „Sprawdź N” TF:2275 | `/api/thumbnails/classify` (POST, `source:"thumb"`) TF:1036 | `classifyGallery` lib/thumbnail-classify.ts:189 | Allegro GET + **Anthropic (płatne)** | n/d | toast z kosztem TF:1092–1097 |
| F4 | 08 | „Oceń modelem…” TF:1943 → dialog kosztu → „Oceń N” TF:2275 | `/api/thumbnails/classify` (POST, galeria, `only`) TF:873 | `classifyGallery`, `encodeImageClass` | Allegro GET + **Anthropic (płatne)** | n/d | toast koszt/nieudane TF:985–989 |
| F5 | 08 | „Przygotuj poprawki (N)” TF:2047, „Przygotuj poprawkę” TF:2511 (ścieżka C: karta produktu) | `/api/thumbnails/catalog` (POST) TF:1336 | `lookupCatalog` lib/thumbnail-scan.ts, `readOfferForThumbnails` | Allegro GET oferta/produkt/katalog | n/d | `failedFix("C", …)` TF:1352, TF:1388 |
| F6 | 08 | „Oceń zdjęcia kart produktu…” TF:2086 → dialog kosztu | `/api/thumbnails/classify` (POST, `source:"catalog"`) TF:1501 | `lookupCatalog` + `classifyGallery` | Allegro GET + **Anthropic (płatne)** | n/d | toast (jak F4) |
| F7 | 08 | „Przygotuj poprawki” / „Zatwierdź mimo kontroli” TF:2522 / „Włącz model” TF:2312 | brak (przeglądarka: Worker ORT + IS-Net) | lib/thumbnail-fix-worker.ts, lib/thumbnail-segmentation.ts, lib/thumbnail-compose.ts, lib/thumbnail-qc.ts | Hugging Face (model 178,6 MB, SHA-256 sprawdzany thumbnail-fix-worker.ts:245), `a.allegroimg.com` (CORS) | SHA-256 modelu | błąd per oferta w raporcie |
| F8 | 08 | „Opublikuj zaznaczone (N)” TP:356–366 → dialog → „Sprawdź bez zapisu” TP:447 | `/api/ean-photos/apply` (POST, `dryRun:true`) TP:254 | `applyOfferPhotosBatch` EA:472 | Allegro GET oferta | n/d (próba) | toast „Próba bez zapisu…” TP:306–311 |
| F9 | 08 | dialog → „Opublikuj N” TP:451 | `/api/ean-photos/upload?dryRun=false` (POST) TP:101, potem `/api/ean-photos/apply` (POST, `dryRun:false`) TP:254 | `uploadOfferImageBinary` (lib/allegro), `applyOfferPhotos` EA:238, `patchOfferImages` / `patchGalleryWithDescription` EA:188 | Allegro POST upload, PATCH oferty | tak: `verifyGallery` EA:417 (po identyfikatorach plików), opis `descFp` EA:392; brak odczytu → `pending` EA:440 | toast „Opublikowano: N. Niepotwierdzone…” TP:319–326; 5xx/brak odp. → „pending… nie wiadomo” TP:266–271, TP:286–291 |
| F10 | 08+09 | „Cofnij całą operację (N)” EH:252 / „Cofnij” EH:272 → dialog → „Sprawdź bez zapisu” EH:338 | `/api/ean-photos/undo` (POST, `dryRun:true`) EH:123 | `undoOfferPhotos` EA:661 | Allegro GET | n/d (próba) | „Można cofnąć: …” EH:147–153 |
| F11 | 08+09 | dialog → „Cofnij” EH:347–357 | `/api/ean-photos/undo` (POST, `dryRun:false`) EH:123 | `undoOfferPhotos`, `undoGalleryWithDescription` EA:582, `restoreOfferImagesFromBackup` (lib/allegro) | Allegro PATCH | tak: `verifyGallery(...).kind === "exact"` + `descFp` EA:640–642; brak odczytu → `pending` EA:639 | toast „Cofnięto X z N… Niepotwierdzone…” EH:166–168; błąd: „…sprawdź oferty (stan nieznany)” EH:134 |
| F12 | 08+09 | lista „Historia zmian” / „Odśwież” EH:201, rozwinięcie operacji EH:219 | `/api/ean-photos/history` (GET, `?id=`) EH:89, EH:101 | `listOps`, `getOp` lib/ean-photo-history.ts:140–147 | brak (magazyn) | n/d | „Nie udało się wczytać historii: …” EH:178–183 |
| F13 | 09 | „Zbuduj / dokończ indeks” / „Synchronizuj zmiany” EP:284, „Przebuduj” EP:367–377 (+ automat co 15 min EP:237–241) | `/api/ean-index/sync` (POST) EP:132 | `syncAccountStep` lib/ean-index-sync.ts:192 | Allegro GET (lista, oferty, zdarzenia) | n/d (zapis tylko do magazynu) | toasty EP:144, EP:208, EP:220–226 |
| F14 | 09 | „Odśwież stan” EP:276 + wczytanie zakładki EP:123–125 | `/api/ean-index/status` (GET) EP:111 | `readIndexStates` lib/ean-index-store.ts:113 | brak | n/d | „Nie udało się odczytać stanu indeksu: …” EP:292–294 |
| F15 | 09 | „Szukaj” (po ofercie/linku) ES:386 | `/api/ean-index/lookup` (POST) ES:260 | `lookupByOffer` lib/ean-index-search.ts:171 | Allegro GET (1..N kont) + zapis indeksu `patchIndex` :223 | n/d | `setError(body.error)` ES:268 |
| F16 | 09 | „Szukaj” (linia) ES:400 | `/api/ean-index/search` (GET) ES:284 | `searchByLine` lib/ean-index-search.ts:250 | brak (magazyn) | n/d | `setError` ES:288 |
| F17 | 09 | „Odśwież z Allegro” (wynik wyszukiwania) ES:461 | `/api/ean-index/refresh` (POST) ES:312 | `refreshOffers` lib/ean-index-search.ts:268 | Allegro GET + zapis indeksu | n/d | toast „Odświeżono…; nie udało się: N” ES:331–335 |
| F18 | 09 | „Zmień zdjęcia” ES:465/ES:482 → edytor; „Odśwież z Allegro” EE:1474 | `/api/ean-photos/prepare` (POST) EE:790 | `prepareOffers` lib/ean-photo-prepare.ts:162 | Allegro GET oferta + karta produktu | n/d | „Odczyt nie powiódł się: …” EE:1497–1500 |
| F19 | 09 | „Opublikuj (N)” EE:1812 → dialog → „Opublikuj …” EE:1909–1914 | `/api/ean-photos/upload?dryRun=false` EE:1291 (3 próby przy 429/5xx), `/api/ean-photos/apply` (`dryRun:false`) EE:1395 | jak F9 (bez `keepMultipacks`) | Allegro POST upload, PATCH | jak F9 | toast „Zmieniono X z N. NIEPOTWIERDZONE…” EE:1455–1457; 5xx → `pending` EE:1403–1409 |
| F20 | cron | Vercel Cron `15 2 * * *` (vercel.json:3) | `/api/cron/ean-index` (GET) | `syncAllAccounts` lib/ean-index-sync.ts:460 | Allegro GET | n/d | tylko log `[ean-index] cron` app/api/cron/ean-index/route.ts:34 |

Tabela ma 20 wierszy; F7 nie ma trasy
(cała obróbka w przeglądarce), F10/F11 i F8/F9 to ta sama trasa w dwóch trybach.

## 2. Ocena podejrzeń dla każdej funkcji

Oznaczenia: (1) uruchamialna, (2) walidacja serwera, (4) prawdziwe komunikaty przy 4xx/429/5xx/timeout/częściowym niepowodzeniu,
(5) stany ładowanie/brak danych/błąd, (6) podwójne kliknięcie/ponowienie, (7) reguły domu, (8) test.

**F1 lista 08** — (1) tak. (2) `accountId` wymagane, `limit` 1–1000, `offset` ≥0 (app/api/thumbnails/list/route.ts:24–31); konto nie jest sprawdzane wobec listy kont (błąd przyjdzie z Allegro). (4) AllegroError → status Allegro, inne → 500 z komunikatem (:54–64); klient czyta `readError` odporny na nie-JSON (TF:287–293). Urwana lista = notatka „to NIE jest całe konto” (TF:619–623) — dobrze. (5) faza `listing`, postęp. (6) przycisk wyłączony przy `busy`/`pub.publishing` (TF:1793–1798). (7) NIVEA: trasa oddaje `excluded` RAZEM z `thumbnail` (route.ts:41–47); klient pomija sito pikseli (TF:648) i galerię (`needsGallery` lib/thumbnail-report.ts:390). GET klienta bez `cache:"no-store"` (TF:614) — przeglądarka, `force-dynamic` + `no-store` w lib/allegro.ts:519 po stronie serwera. (8) tests/thumbnail-routes.test.js:133–164 (woła `listRoute`).

**F2 galerie 08** — (2) ≤20 ID, cyfry, deduplikacja, odmowa całości `too_many_offers` (galleries/route.ts:44–65). (4) błąd per oferta; **budżet 50 s sprawdzany tylko przed startem oferty** (:69), a jedna oferta to GET z limitem 45 s (lib/thumbnail-scan.ts:16) + łańcuch kategorii (każdy poziom do 45 s, thumbnail-scan.ts:288–293) — oferta startująca ok. 45. s może przekroczyć `maxDuration = 60` → 504 dla całej paczki 20 ofert (klient: „HTTP 504” dla wszystkich, TF:545). (7) NIVEA: zdjęć nie zwraca (:75–78). (8) thumbnail-routes.test.js:166–207.

**F3/F4/F6 ocena modelem 08 (płatne)** — (1) tak, tylko z dialogiem kosztu (TF:1117–1124, TF:2189–2289) i przełącznikiem `paidEnabled` (TF:834, TF:1008, TF:1474) — przełącznik jest wyłącznie w przeglądarce (`useSessionState`, TF:310); serwer go nie zna. (2) biała lista `isAllowedVisionModel` → 400 `model_not_allowed` (classify/route.ts:68–74), ≤5 ofert, `only` ≤32 URL (:33, :86–88), tytuł w promptcie obcięty do 200 znaków (lib/thumbnail-contract.ts:109). `hashes` z przeglądarki trafiają do klucza cache (lib/thumbnail-contract.ts:251): przy poprawnym formacie pHash klucz NIE zawiera adresu, więc komentarz „fałszywy hash najwyżej nie trafi w cache” (classify/route.ts:42–43) jest nieprawdziwy — podany hash cudzego zdjęcia o tym samym tytule trafi w cudzą ocenę (zamierzone dla kopii, test thumbnail-routes.test.js:377). (4) **`TIME_BUDGET_MS` (180 s) jest martwy**: ≤5 ofert i `OFFER_CONCURRENCY = 5` (:23, :26) → wszystkie startują w chwili 0, sprawdzenie (:125) nigdy nie zadziała. Oferta z 16 zdjęciami, ponowieniami kontraktu (lib/thumbnail-classify.ts:45) i rozbiciem na pojedyncze zdjęcia przy odmowie (:176–179) może przekroczyć 300 s → 504; opłacone oceny zostają w cache (zapis po porcji, :232–239), ale koszt nie trafia do licznika UI (TF:889–892 nie dostaje odpowiedzi). (5) faza `classify`, postęp, `spentUsd`. (6) „Przerwij” przerywa `fetch` (TF:887, TF:1047, TF:1515) — serwer dalej płaci za rozpoczęte paczki, a `spent`/`setSpentUsd` ich nie liczy (TF:951 `return` przy AbortError). Brak wyniku dla oferty (`!r`) w F4 jest cicho pomijany, nie liczony jako błąd (TF:896). (7) NIVEA sprawdzane na tytule z Allegro (classify/route.ts:130–135) — OK; prompt bez treści od użytkownika poza tytułem. (8) thumbnail-routes.test.js:209–321, 353–498, 566–596 (woła `classifyRoute`); brak testu przerwania i budżetu czasu.

**F5 karta produktu 08** — (2) ≤10 ID (catalog/route.ts:14, :58–66). (4) jak F2: budżet 50 s tylko przed startem (:70), `lookupCatalog` może zrobić kilka GET po 45 s. (7) NIVEA → `excluded` bez zapytań o katalog (:79–80). (8) thumbnail-routes.test.js:500–564.

**F7 obróbka w przeglądarce 08** — (1) tak, zgoda na pobranie modelu (TF:2292–2321). Wersje: `ORT_VERSION = "1.30.0"` (lib/thumbnail-segmentation.ts:25) = `"onnxruntime-web": "1.30.0"` (package.json:29, przypięte bez `^`) = zainstalowane `node_modules/onnxruntime-web/package.json` 1.30.0. `ORT_WASM_BYTES = 26_781_914` (:31) = `ls -l node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm` 26 781 914 B = kopia w `public/ort/1.30.0/` (26 781 914 B). Skrypt kopiuje dokładnie `ort.webgpu.bundle.min.mjs` i `ort-wasm-simd-threaded.asyncify.wasm` (scripts/copy-onnxruntime.mjs:18); paczka `ort.webgpu.bundle.min.mjs` odwołuje się wyłącznie do `ort-wasm-simd-threaded.asyncify.wasm` (grep: 4 wystąpienia, innych `.wasm` brak) — zgodne. Skrypt porównuje tylko rozmiar (`same` :24), nie treść; uruchamiany przez `predev`/`prebuild` (package.json:7, :9). Komentarz skryptu mówi o „Next.js 14” (:5), projekt to Next 16 — nieaktualny opis. (8) tests/thumbnail-fix.test.js:679–686 (wersja z package.json, zainstalowana, rozmiar WASM, adres modułu) — test istnieje, ale nie sprawdza listy plików kopiowanych przez skrypt.

**F8/F9 publikacja z 08** — (1) tak; 08 NIE ma własnej ścieżki zapisu: jedyne zapisy idą przez `/api/ean-photos/upload` i `/api/ean-photos/apply` (TP:101, TP:254); w lib/thumbnail-*.ts i components/thumbnail-*.tsx brak PATCH/PUT/upload (grep). (2) serwer: JSON, `op.id` regex (lib/ean-photo-history.ts:85–87), pozycje z tablicami tekstów (apply/route.ts:52–60), duplikat oferty → 400 całości (:74–84), >10 → `too_many_offers` (:85–90), `validateApplyItem` EA:133–151 (tylko https `*.allegroimg.com`, ≤16 zdjęć, bez duplikatów, zdjęcie opisu musi być w galerii). Uwaga: kolejność kontroli — `no_offers`/`duplicate_offer` przed `too_many_offers`; `bad_item` przerywa całość. (4) 4xx PATCH → `error` z treścią Allegro (EA:204–209), 5xx/brak odpowiedzi → rozstrzyga odczyt, bez odczytu → `pending` (EA:401, EA:440–442); klient: 5xx/nie-JSON → `pending` „nie wiadomo” (TP:265–273), wyjątek sieci → `pending` (TP:285–291). Brak wyniku dla oferty → `error` (TP:280–282). `historyError` → toast (TP:284). (5) postęp `done/total` (TP:378–383). (6) Brak strażnika `publishing` na początku `run` (TP:175) — chroni tylko zamknięcie dialogu (TP:178); serwer ma blokadę per oferta `tryLock` (EA:259) na 180 s, więc druga równoległa publikacja tej samej oferty dostaje „skipped”. (7) `dryRun !== false` (apply/route.ts:37) — brak pola, `null`, `"false"` = próba; upload `dryRun` z zapytania `!== "false"` (upload/route.ts:28) — `"FALSE"`/brak = próba. Kopia przed zapisem `saveImageBackup` (EA:345) i opisu (EA:355), bez kopii brak zapisu (EA:364–366). Pułap 10 + budżet startu 130 s (apply/route.ts:18, EA:510). **NIVEA: serwer przy zapisie z 08 sprawdza tylko zestaw (`multipackReason`, EA:301), NIE `analysisExclusionFor`** (grep: brak w lib/ean-*.ts i app/api/ean-photos) — zakaz NIVEA przy publikacji pilnuje wyłącznie przeglądarka (`publishBlock` lib/thumbnail-publish.ts:57). Tryb 08 rozpoznawany po napisie `op.mode` z przeglądarki (apply/route.ts:95). (8) tests/ean-photo-apply.test.js:171–262, 377–431 (woła `applyRoute`, `uploadRoute`); tests/thumbnail-publish.test.js (czyste funkcje, NIVEA → `excluded` :75); brak testu `dryRun:"false"`/`null` dla apply/undo i NIVEA w apply.

**F10/F11 „Cofnij”** — (2) `opId` regex, refs z tekstem (undo/route.ts:25–32) — **niepoprawne pozycje są cicho pomijane, a duplikaty nie są odrzucane** (w apply odrzucane, :74–84 trasy apply). `undoOfferPhotos` sprawdza przynależność do operacji (EA:664–665). (4) **budżet `TIME_BUDGET_MS = 250_000` przy `maxDuration = 300`** (undo/route.ts:9, :11) — dokładnie ten błąd naprawiono w apply (komentarz apply/route.ts:13–17: start ≥170 s przed końcem); cofnięcie startujące w 249. s (PATCH galerii+opisu do 60 s EA:65, odczyty, 2,5 s przerwy EA:67, kopie) przekroczy 300 s → funkcja ginie po zapisie w Allegro, przed `recordUndo` (undo/route.ts:60) → historia nie wie o cofnięciu. Oferty cofane po kolei (:49–56). Klient: nie-JSON/5xx → „stan nieznany” (EH:132–135) — dobrze; ale `historyError` z trasy jest ignorowany (EH:132–137 nie czyta pola) — użytkownik widzi sukces, a historia dalej pokazuje „Cofnij”. Pominięte z limitu czasu (`skipped`) nie są wymienione w komunikacie końcowym (EH:166 liczy tylko ok/stale/pending/error). Paczka przerwana wyjątkiem gubi wynik poprzednich paczek (EH:121–137 rzuca przed `return tally`). (6) **cofnięcie bez blokady per oferta** (apply ma `tryLock` EA:259, undo nie — EA:661–709) — „Cofnij” w dwóch kartach albo równolegle z publikacją tej samej oferty. Duplikat w jednym żądaniu: drugi wynik („skipped — już taka jak przed zmianą”, EA:683) nadpisze w `recordUndo` pierwszy „ok”, bo zabezpieczenie L8 patrzy na stan zapisany, nie na tę samą paczkę (lib/ean-photo-history.ts:125–132). (7) `dryRun !== false` (undo/route.ts:24); przed cofnięciem kopia `before-restore` (EA:611–628); odczyt kontrolny (EA:640–642); `stale` przy zmianie po publikacji (EA:597–602). (8) tests/ean-photo-apply.test.js:275–338, 518–541, 576 (woła `undoRoute`); brak testu budżetu czasu, duplikatów, `historyError` w UI.

**F12 historia** — (2) `id` regex → 400, brak → 404 (history/route.ts:15–18). (4) brak try/catch — awaria magazynu = nieobsłużony 500; klient `res.json()` bez `.catch` (EH:90, EH:102) pokaże komunikat parsera zamiast treści. (5) „Wczytywanie historii…”, pusta lista, błąd (EH:178–199). (8) ean-photo-apply.test.js:265–273.

**F13 synchronizacja indeksu** — (2) `accountId` wymagane i znane (sync/route.ts:34–46), `restart`/`checkRepublish` tylko `=== true`. (4) `tryLock` przed `try` (lib/ean-index-sync.ts:200) i brak try/catch w trasie → awaria magazynu = nieobsłużony 500; klient `await res.json()` bez `.catch` (EP:138) → po 3 próbach toast z komunikatem parsera JSON. Błąd kroku z `fetched > 0` nie daje komunikatu (EP:207 wymaga `fetched === 0`). (5) stan „Synchronizuję…”, licznik, „Przerwij” (EP:280, EP:307–315). (6) `if (run.running) return` (EP:161) czyta stan z domknięcia; podwójne kliknięcie w tej samej klatce może wystartować dwa przebiegi — serwer odpowie `busy` (lib/ean-index-sync.ts:201–204). Ponowienie po błędzie sieci powtarza `restart: true` (EP:130–137) — przy utraconej odpowiedzi przebudowa zaczyna się drugi raz. (7) tylko odczyt z Allegro (test). (8) tests/ean-index-sync.test.js:207–221 (woła `POST`), :258–268.

**F14 status** — try/catch → 500 z komunikatem (status/route.ts:40–45); błędy obcięte do 5 (:36). (8) ean-index-sync.test.js:222–232.

**F15 lookup** — (2) `query` ≤2000 znaków (lookup/route.ts:22), `parseOfferRef` → 400. (4) kody 400/404/502 (:25); **brak try/catch**: `patchIndex` (lib/ean-index-search.ts:223, `tryLock` :131) i `readBuckets` (:183) rzucają przy awarii magazynu → nieobsłużony 500; `readLive` bez własnego limitu czasu (:111–113, domyślny z lib/allegro), odczyt na wszystkich kontach przy `maxDuration = 60`. Klient `res.json()` bez `.catch` (ES:265). (8) tests/ean-index-search.test.js:92–161 (woła `lookupRoute`).

**F16 search** — (2) `q` ≤200, `brand` ≤100, ≥3 znaki (search/route.ts:16–24); try/catch → 500. (8) ean-index-search.test.js:163–184.

**F17 refresh** — (2) ≤60 refs → `too_many_offers` (refresh/route.ts:30–35); w lib nieznane konto/zły numer są cicho pomijane — nie trafiają ani do `offers`, ani do `failed` (lib/ean-index-search.ts:271). (4) brak try/catch (`patchIndex` :301). Klient: błąd w środku paczek wyrzuca wynik poprzednich paczek (ES:311–322 → catch ES:334). (8) ean-index-search.test.js:185–208.

**F18 prepare 09** — (2) ≤60 → `too_many_offers` (prepare/route.ts:31–36), try/catch → 500 `prepare_failed`. Nieznane konto/duplikat cicho pominięte (lib/ean-photo-prepare.ts:166–171). (4) **brak budżetu czasu**: 60 ofert × odczyt z limitem 20 s (lib/ean-photo-prepare.ts:28) przy równoległości 10 (:26) = do 6 fal × 20 s + karty produktu (4 naraz, 20 s) > `maxDuration = 60` → 504; klient `await res.json()` bez `.catch` (EE:796) pokaże błąd parsera. Paczka klienta = 60 (EE:127) = pułap serwera. (5) „Odczyt ofert na żywo…”, błąd (EE:1492–1500). (8) tests/ean-photo-prepare.test.js:96–215 (woła `route`).

**F19 publikacja 09** — jak F9; dodatkowo: (1) **w UI 09 brak „Sprawdź bez zapisu”** dla zapisu — dialog ma tylko „Anuluj”/„Opublikuj” (EE:1905–1917), `dryRun:false` na sztywno (EE:1398); podgląd „przed → po” liczony z odczytu prepare. (4) wgrywanie ponawiane przy 429/5xx (EE:1287–1306); 4xx z apply → `error`, 5xx → `pending` (EE:1401–1410). Oferta bez wyniku w odpowiedzi zostaje „running” na zawsze, a `done` nie rośnie (EE:1412–1428; w 08 jest uzupełnienie TP:280–282). (6) strażnik: `publishBlocker` przy `run.running` (EE:1269), brak strażnika w `publish()` (EE:1308). (7) wpisana liczba ofert od `TYPED_CONFIRM_FROM = 25` (lib/ean-photo-publish.ts:17, EE:1284, EE:1910). (8) ean-photo-apply.test.js (serwer); brak testów komponentu.

**F20 cron** — (1) `vercel.json:3` `/api/cron/ean-index`, codziennie 02:15 UTC. (7) brak `CRON_SECRET` → 503 (route.ts:24–27); zły/brak nagłówka → 401; porównanie skrótów SHA-256 `timingSafeEqual` (równa długość, :29–30) — odporne na pomiar czasu. `proxy.ts:63` przepuszcza bez sesji wyłącznie `pathname === "/api/cron/ean-index"` (dokładna równość). Przy braku `APP_PASSWORD` na produkcji proxy blokuje 503 wcześniej (proxy.ts:39–45), więc cron też — zamknięte, nie otwarte. Tylko GET; `isCrossSiteWrite` dotyczy zapisów. (4) brak try/catch w trasie: `listAccounts` (lib/ean-index-sync.ts:462) rzucający = 500 bez wpisu `[ean-index] cron`. Budżet 235 s przy `maxDuration = 300` (:8–11); ostatnie konto dostaje `share ≥ 5 s` (:468), krok może wyjść poza swój budżet o czas trwających odczytów (12 naraz, lib/ean-index-sync.ts:58). (8) tests/ean-index-sync.test.js:234–256 (503/401/200, woła `GET`), tests/auth-login.test.js:208–211 (proxy: wyjątek tylko dla tej ścieżki).

## 3. Reguły — zestawienie

| Reguła | Wynik | Dowód |
|---|---|---|
| Zapis tylko przy `dryRun === false` | spełnione (apply, undo, upload) | apply/route.ts:37, undo/route.ts:24, upload/route.ts:28 |
| Odczyt kontrolny po zapisie, brak = „niepotwierdzone” | spełnione | EA:417–451, EA:638–658 |
| 5xx/brak odpowiedzi = stan nieznany | spełnione w UI 08/09/historii | TP:266, EE:1403, EH:134 |
| Pułap + odmowa całości | spełnione (list 1000, galleries 20, catalog 10, classify 5, apply/undo 10, prepare/refresh 60) | trasy jw. |
| Budżet czasu | **słaby**: classify (martwy), galleries/catalog (tylko przed startem), undo (250/300 s), prepare/lookup/refresh (brak) | §2 |
| Kopia przed zmianą, „Cofnij” | spełnione; cofnięcie też robi kopię | EA:345–366, EA:611–631 |
| Bramka kosztu AI w UI | spełnione (dialog przy każdej ocenie) | TF:1117–1124, TF:2189 |
| Biała lista modeli | spełnione | classify/route.ts:69–74 |
| Limit długości promptu | tytuł 200 znaków, `only` ≤32 | thumbnail-contract.ts:109, classify/route.ts:33 |
| NIVEA w 08 pomijana całkowicie | analiza/galeria/katalog — tak; **publikacja — tylko przeglądarka** | EA:301 (brak `analysisExclusionFor`) |
| Serwerowe GET `cache:"no-store"` | spełnione w lib/allegro (domyślne) | lib/allegro.ts:519, :824 |
| 08 publikuje trasami 09 | spełnione, brak własnej ścieżki zapisu | TP:101, TP:254 |
| ORT wersja/rozmiar/pliki | zgodne (1.30.0; 26 781 914 B; asyncify.wasm) | §2 F7 |
| Cron: sekret, 401, proxy dokładna ścieżka | spełnione | cron/route.ts:24–32, proxy.ts:63 |

## 4. Trasy bez UI i nieużywane eksporty

Trasy bez UI: brak — każda trasa z zakresu ma wywołanie w komponencie (tabela §1); `/api/ean-index/sync` woła też
`components/republish-offers.tsx:130` (`checkRepublish`). Cron nie ma UI z założenia.

Eksporty (funkcje/stałe; typy pominięte — 61 eksportów typów bez użycia zewnętrznego) z zakresu, których nie używa żaden
inny plik produkcyjny (`app/`, `components/`, `lib/`, `scripts/`, `proxy.ts`). Skan: skrypt node po identyfikatorach
wszystkich plików; „self” = wystąpienia w własnym pliku, „testy” = liczba plików `tests/*.test.js` z tą nazwą.

**Martwe w produkcji (tylko deklaracja, self = 1; żyją wyłącznie w testach):**
- `lib/ean-index-store.ts` `readIndexRecords` (testy: 4)
- `lib/thumbnail-verdict.ts` `sieveThumbnail` (testy: 1)
- `lib/thumbnail-config.ts` `ANALYSIS_VARIANT` (testy: 1)
- `lib/ean-photo-prepare.ts` `clearProductMemo` (testy: 1 — reset pamięci do testów, uzasadnione)

**Używane tylko wewnątrz pliku (eksport zbędny), część także w testach:**
- `components/thumbnail-fix-parts.tsx` `FIX_BADGE`; `lib/allegro-thumbnail.ts` `THUMBNAIL_VARIANT`, `PREVIEW_VARIANT`;
  `lib/ean-index-store.ts` `emptyState`; `lib/ean-index-sync.ts` `EAN_SYNC_CONCURRENCY`, `EVENTS_STALE_MS`;
  `lib/ean-index.ts` `galleryFingerprint`, `paramValue`; `lib/ean-photo-apply.ts` `extraMessage`, `applyOfferPhotos`;
  `lib/ean-photo-plan.ts` `isNewToken`, `diffGallery`, `UPLOAD_MAX_MEGAPIXELS`; `lib/ean-photo-publish.ts` `sameGallerySet`,
  `FINGERPRINT_LABEL`; `lib/ean-search.ts` `matchesLine`, `groupByEan`, `LINE_SEARCH_MAX_OFFERS`; `lib/image-phash.ts`
  `grayscaleGrid`; `lib/offer-gtin.ts` `isGtinParameter`, `findGtinInParameters`; `lib/thumbnail-classify.ts` `usageCostUsd`;
  `lib/thumbnail-contract.ts` `CLASSIFY_CONTRACT_VERSION`; `lib/thumbnail-heuristics.ts` `edgeBandPx`, `classifyBackground`;
  `lib/thumbnail-mask.ts` `maskComponents`; `lib/thumbnail-multipack.ts` `MULTIPACK_CONFIG`; `lib/thumbnail-publish.ts`
  `MAX_GALLERY_IMAGES`, `PUBLISH_BLOCK_LABEL`, `willShrinkUpload`; `lib/thumbnail-report.ts` `screenResult`;
  `lib/thumbnail-scan.ts` `categoryPath`; `lib/thumbnail-segmentation.ts` `ORT_VERSION` (pośrednio przez `ORT_MODULE_URL`).

## 5. Przeszukanie zakresu

- TODO/FIXME/XXX/HACK/„not implemented”: **brak** w plikach zakresu (grep).
- Przyciski bez akcji: brak (każdy `<Button` w 7 komponentach ma `onClick`, `type="submit"` albo `asChild`).
- Puste/połykające `catch`: wszystkie skomentowane i celowe — cache ocen (lib/thumbnail-classify.ts:204, :236), cache kategorii
  (lib/thumbnail-scan.ts:282, :309), Erotyka „nie wiadomo” (:326), poprawka indeksu po zapisie (EA:465–467), pHash/tło w 09
  (EE:192, EE:219, EE:249), `readRaw(...).catch(() => null)` = „brak odczytu → pending” (EA:217, :220, :421).
  Połykające znaczenie: `historyError` z cofnięcia niewyświetlany (EH:132–137); `!r` w ocenie (TF:896).
- Niezaczekane promise: celowe `void` przy przyciskach; `setInterval(() => void runAllRef.current("auto"))` EP:239 — bez
  obsługi błędu poza samym `runAll` (ma try/finally, toast w `step`).
- `res.json()` bez `.catch` po stronie klienta (nie-JSON 504/500 → komunikat parsera): EP:112, EP:138, EH:90, EH:102,
  ES:265, ES:285, ES:317, EE:796. W 08 `readError` jest odporne (TF:287).
- Dane na sztywno: adres modelu Hugging Face przypięty do commita + SHA-256 (lib/thumbnail-segmentation.ts:54–56) — celowo;
  `DRY_RUN_PLACEHOLDER` (lib/thumbnail-publish.ts:34); harmonogram crona (vercel.json:3); placeholder z nazwą sklepu
  „DrogeriaPrymulka” w polu notatki (TP:435) — tylko podpowiedź; komentarz „Next.js 14” w scripts/copy-onnxruntime.mjs:5.

## 6. Podejrzenia do sprawdzenia testem

1. **Cofnięcie zabite przez `maxDuration`** — app/api/ean-photos/undo/route.ts:11. Scenariusz: 10 ofert z opisem, mock PATCH
   odpowiadający po ~25 s i `Date.now` przesunięty tak, by 10. oferta startowała w 249. s → oczekiwane: oferta pominięta
   („nie podjęto próby”), nie start. Dziś start nastąpi. Porównać z apply (130 s).
2. **NIVEA przy publikacji z 08 nie jest blokowana na serwerze** — lib/ean-photo-apply.ts:301. Scenariusz: POST
   `/api/ean-photos/apply` z `op.mode = "Poprawa miniatur (zakładka 08)"`, oferta z tytułem „Nivea Creme 150 ml”,
   `dryRun:false` → oczekiwane `skipped` bez kopii i PATCH; dziś PATCH pójdzie. Także oferta, której tytuł zmieniono na NIVEA po skanie.
3. **Duplikat w „Cofnij” nadpisuje „ok”** — undo/route.ts:28–32 + lib/ean-photo-history.ts:125–132. Scenariusz: `items:[X, X]`,
   `dryRun:false` → pierwszy `ok`, drugi `skipped`; po `recordUndo` historia pokazuje dla X `skipped` i znowu „Cofnij”.
4. **Brak blokady przy cofaniu** — lib/ean-photo-apply.ts:661. Scenariusz: dwa równoległe POST `/undo` tej samej oferty
   (albo `/undo` równolegle z `/apply`) → dwa PATCH-e, dwie kopie `before-restore`.
5. **`historyError` cofnięcia niewidoczny** — components/ean-photo-history.tsx:132–137. Scenariusz: `recordUndo` rzuca → trasa 200
   z `historyError`; UI pokazuje „Cofnięto 1 z 1”, operacja nadal z przyciskiem „Cofnij”.
6. **Martwy budżet czasu w ocenie** — app/api/thumbnails/classify/route.ts:23/26/125. Scenariusz: 5 ofert, mock modelu 70 s na
   wywołanie, 16 zdjęć z odmową w paczce (rozbicie na pojedyncze) → przekroczenie 300 s; w UI brak kosztu dla tej paczki.
7. **„Przerwij” w ocenie gubi koszt** — components/thumbnail-fix.tsx:887/951 (i :1047/:1071, :1515). Scenariusz: przerwać w trakcie
   paczki → serwer kończy i płaci, licznik `spentUsd` bez tej kwoty.
8. **Galerie/katalog 08 przekraczają 60 s** — app/api/thumbnails/galleries/route.ts:69, catalog/route.ts:70. Scenariusz: mock
   Allegro z opóźnieniem 40 s dla 7. oferty → start ~40 s + 45 s limitu → 504 dla całej paczki 20 ofert (UI: „HTTP 504” × 20).
9. **Prepare bez budżetu** — lib/ean-photo-prepare.ts:162–185. Scenariusz: 60 ofert, mock odczytu 15 s → ~90 s > 60 s → 504;
   UI pokazuje błąd parsera JSON (EE:796).
10. **Nie-JSON 5xx w 09** — EP:138, EH:90, ES:265, ES:317, EE:796. Scenariusz: odpowiedź 504 z HTML → komunikat
    „Unexpected token …” zamiast „HTTP 504”.
11. **Lookup/refresh/sync/history bez try/catch** — app/api/ean-index/lookup/route.ts:23, refresh/route.ts:36, sync/route.ts:47,
    app/api/ean-photos/history/route.ts:17/21. Scenariusz: magazyn rzuca w `tryLock`/`readBuckets` → 500 bez JSON.
12. **Ciche pomijanie pozycji** — undo/route.ts:28–32 (zła pozycja), lib/ean-index-search.ts:271 (refresh), lib/ean-photo-prepare.ts:166
    (prepare). Scenariusz: wysłać 1 poprawną + 1 z nieznanym kontem → odpowiedź bez śladu drugiej pozycji.
13. **09 bez wyniku dla oferty** — components/ean-photo-editor.tsx:1412–1428. Scenariusz: odpowiedź apply bez jednej z ofert →
    wiersz „running” na stałe, pasek postępu < 100%.
14. **Powtórzony `restart`** — components/ean-photos.tsx:130–137. Scenariusz: pierwsze żądanie z `restart:true` dochodzi, odpowiedź
    ginie (błąd sieci) → ponowienie ponownie czyści strony listy.
15. **Klucz cache z hasha klienta** — lib/thumbnail-contract.ts:251. Scenariusz: classify z `hashes` = pHash innego zdjęcia
    (ten sam tytuł) → ocena z cache cudzego zdjęcia, 0 wywołań modelu; komentarz classify/route.ts:42–43 twierdzi inaczej.
16. **Testy nie pokrywają parsowania `dryRun`** — brak w tests/*.test.js przypadków `dryRun:"false"`/`null`/brak dla
    `/api/ean-photos/apply` i `/undo` (grep) — dopisać: każda z wartości = zero PATCH.
17. **Brak testów komponentów 08/09** — żaden test nie ładuje `components/thumbnail-publish.tsx`, `ean-photo-editor.tsx`,
    `ean-photo-history.tsx`, `ean-photos.tsx` (grep); logika stanów (pkt 5, 7, 13, 14) niesprawdzana.
