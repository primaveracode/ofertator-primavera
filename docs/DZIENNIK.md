# Dziennik sesji — Ofertator Primavera

Najnowsze na górze. Wpis = data, co zrobiono, co ustalono, co zostało. Stan bieżący trzyma `CLAUDE.md`
(sekcja 2), wdrożenia — `docs/WDROZENIA.md`. Historia sprzed 28.10 (bloki sesji 12.08–27.10, incydenty,
pomiary, uzasadnienia decyzji) jest w `docs/archiwum/claude-md-2026-10-28.md`.

## 2026-11-09 — pełna konserwacja kodu (PRZERWANA na prośbę użytkownika, bez zmian w kodzie)
- Prośba: pełna konserwacja — zero błędów i fałszywych wyników. Bazowo: testy, `tsc`, lint zielone; `npm audit` prod 0.
- 8 równoległych przeglądów tylko do odczytu; skończone 4 (rdzeń, 04, 05, 07 — 63 znaleziska, niezweryfikowane),
  4 zatrzymane (01/02/03/10, 06, 08, 09). Wszystko i plan wznowienia: `docs/KONSERWACJA_2026-11.md`.

## 2026-11-09 — 09: stare zdjęcia wracają do galerii — przyczyna i poprawka — WDROŻONE (`c76baee` = `dpl_84AgqTF2RE5848MDZfC8fuFKFGXz`)
- Zgłoszenie: po podmianie zostają stare zdjęcia (przy „Zastąp całą galerię” stary tył), w opisie stare zdjęcia.
- Przyczyna (logi 09.11, Oway 18990511305 / 18982412109 / 18990069793): Allegro trzyma w galerii każde zdjęcie z OPISU
  i dokłada je na koniec `images`. Dawna opcja opisu: tylko 2 tryby, domyślnie wyłączona, osobny zapis po galerii.
- Decyzje: nadmiarowe stare zdjęcia znikają z opisu (tekst zostaje); opcja opisu domyślnie włączona.
- Poprawka: galeria + opis jednym PATCH-em z kopią opisu, „Cofnij” obu pól razem, podgląd zdjęć z opisu i ostrzeżenie
  o zatrzymanych — szczegóły `docs/EAN_PHOTO_UPDATE.md` §4i.
- Sesja przerwana limitem (10:52) po `npm test`; dokończona w nowej: brakujące sprawdzenie w teście `prepare`, odmiana
  „N usuwane zdjęcia zostaną”, tekst okna „Cofnij”, `npm ci` w worktree, build, test UI 28/28
  (`scripts/ean-photos/run-ui-test.sh`, nowy), „Co nowego”, `.gitattributes` (`*.sh` = LF).
- Pułapki z testu UI dopisane do `docs/TESTY_UI.md` (`.next` po buildzie psuje `next dev`, rodzic `next dev` wskrzesza serwer).
- Wdrożenie (zgoda „Wdrażaj na produkcję”): `main` (kopia GitHub) scalony do gałęzi, bramka w `main` zielona. `vercel deploy`
  zgubił połączenie przy odpytywaniu (ECONNRESET, exit 1) — stan rozstrzygnięty odczytem, bez drugiego wdrożenia: `vercel inspect`
  Ready, logi builda (ORT, Compiled, `/api/ean-photos/*`, Build Completed, Deployment completed), alias = ten sam `dpl_`,
  `/` → 307, `/login` → 200. Powrót: `dpl_5rpxr6f2JFBWus84YgdLLaLE2vm8`.
- Czeka: pierwsza publikacja na JEDNEJ ofercie i logi `[ean-photos]`.

## 2026-11-09 — kopia repo na GitHubie
- `gh` 2.103.3 zainstalowany przez winget dla użytkownika (`--scope user`; wersja na cały komputer wymagała UAC,
  anulowana). Logowanie urządzeniem w przeglądarce → konto `primaveracode` (token w keyringu Windows); `gh auth setup-git`.
- Przed wysłaniem: skan całej historii (282 commity, wszystkie gałęzie) — sekretów brak (w repo tylko atrapy:
  `.env.example`, testy, dokumentacja); `.env*`, `.data/`, `.vercel` nigdy nie były w historii.
- Utworzone prywatne `primaveracode/ofertator-primavera` jako `origin`; wysłane `main` (śledzi `origin/main`) i
  `kopia-przed-zmiana-autora` — skróty zgodne z lokalnymi, 282 / 282 commity. Pozostałe 7 gałęzi scalone z `main`, nie wysłane.

## 2026-11-05 — audyt duplikatów: Etap 3 (checker „Nowe duble”) — WDROŻONY (`87044d1` = `dpl_5rpxr6f2JFBWus84YgdLLaLE2vm8`)
- Decyzje: cron + otwarta karta (co 10 min), obecne duble = punkt startu, dziennik kopii 02 jako źródło (D-31).
- Reużyty przyrost indeksu 09 (dziennik zdarzeń); stan checkera w `dup-watch.state`; trasy `/api/dup-watch/*`; krok po cronie.
- Znalezione w teście: atrapa oddawała zdarzenia wszystkich kont każdemu tokenowi (konto utknęło na cudzej ofercie) —
  atrapa poprawiona; luka „konto niegotowe = zniknięcie / nowe duble” naprawiona przed testami (punkt startu per konto).
- Testy, `tsc`, lint, build, przeglądarka w izolacji — zielone. Szczegóły: `docs/DUPLICATES_AUDIT.md` Etap 3.
- Wdrożenie (zgoda „Tak, wdrażaj”): logi builda (ORT, `Compiled successfully`, `/api/dup-watch/*`, `Build Completed`,
  `Deployment completed`), alias = ten sam `dpl_`, `/` → 307, `/login` → 200.

## 2026-11-05 — audyt duplikatów: pierwsze sprzątanie (Perfumeria)
- Logi `[dedup]` (`vercel logs -q dedup --since 24h` — zwykłe `vercel logs` zasypały wpisy 08): promowanie 91 ofert
  (komplet), dwa zamknięcia: 94 + 56 = **150 zakończonych, 150 potwierdzonych odczytem**, 0 błędów / pominiętych / w toku.
- Zostały konta: Prymulka, TagoMago, SMA-Kenvue. Szczegóły: `docs/DUPLICATES_AUDIT.md` (Etap 4).

## 2026-11-04 — klucz Anthropic: „Sprawdź klucz” + log oceny 08 — WDROŻONE (`696a149` = `dpl_D2DS7iyDTQ4tFMsdrWquoczyrc72`)
- Zgoda „Tak, wdrażaj”. Bramka zielona; potwierdzenie: logi builda (ORT, Compiled, trasa `/api/settings/anthropic-key/verify`,
  Build Completed, Deployment completed), alias = ten sam `dpl_`, `/` → 307, `/login` → 200.
- Pytanie: czy klucz API jest aktualny („model nic nie sprawdził”). Lokalny klucz (`.env.local`) ważny: `GET /v1/models` 200,
  Haiku 5.5 i Sonnet 5.5 dostępne. Klucza produkcji (Ustawienia/Upstash albo zmienne Vercel) z tej maszyny nie da się sprawdzić.
- Logi produkcji 12:19–12:23: 1425 × `/api/thumbnails/classify` 200, wszystkie z pustym `logs[]`, 0 trafień „zużycie” w
  `--query` z całej godziny — nie da się odróżnić: odrzucony klucz (błąd bez logu), pamięć ocen, albo CLI nie pokazuje
  komunikatów z kodu (w tej sesji ŻADEN wpis nie miał treści).
- Dodane: `POST /api/settings/anthropic-key/verify` + `lib/anthropic-key-check.ts` (darmowe `GET /v1/models` kluczem
  serwera; klucz nie wraca do przeglądarki ani logu), przycisk w Ustawieniach, log `[thumbnails] ocena` w
  `/api/thumbnails/classify` (zdjęcia: model/pamięć/bez oceny/pominięte, koszt, pierwszy błąd). Testy: 9 czystych,
  trasy +3 (49). Przeglądarka w izolacji: „Klucz działa (klucz ze zmiennych serwera)”, 375 px OK.
- Czeka: zgoda na wdrożenie; potem u użytkownika „Sprawdź klucz” na produkcji.

## 2026-11-04 — 08: zawieszenie skanu („death loop”) — WDROŻONE (`ad81c35` = `dpl_GuTdSZWXCLcAMhActh1Q9oVcoUTC`)
- Zgoda „Tak, wdrażaj”. Bramka zielona; potwierdzenie: logi builda (ORT, Compiled, Build Completed, Deployment completed),
  alias = ten sam `dpl_`, `/` → 307, `/login` → 200.
- Logi produkcji (okno ~1 h, 09:54–10:47): lista 4 kont 09:54:34–09:55:12 (~61 żądań `list`), potem 0 `galleries` przez 50 min;
  10:46–10:47 historia (`/api/ean-photos/history` ×7 — „Znajdź zestawy”), 0 `/api/ean-photos/undo` w oknie — przywracania
  zestawów z logów nie da się potwierdzić (było wcześniej albo nie wysłane).
- Przyczyna i naprawa: `docs/THUMBNAIL_FIX.md` §19 (powtórzona oferta na liście → kolizja identyfikatora zadania pikseli).
  Odtworzone i sprawdzone na `scripts/thumbnails/big-mock.js` (20 tys. ofert); `npm test`, tsc, lint, build zielone.
- „Co nowego”: `2026-11-04-miniatury-skan-bez-zawieszenia`. Czeka: zgoda na wdrożenie.

## 2026-11-04 — audyt duplikatów: Etap 4 (sprzątanie) — WDROŻONY (`38fa5e6` = `dpl_ETRQJEe2YqvvbBf9X19k3DzrFW78`)
- Wybór użytkownika: C (sprzątanie przed Etapem 2); kryteria „sprzedane → obserwujący → promowanie → wizyty → starsza”,
  wszystkie potwierdzone błędy 06 naprawione (7 commitów z testami), bez „kto”. Szczegóły: D-30, `docs/DUPLICATES_AUDIT.md` Etap 4.
- `357209a` i reguła zestawów 08 zostały wdrożone przez inną sesję; `main` scalony do gałęzi, bramka zielona.
- Wdrożenie (zgoda „Tak, wdrażaj”): logi builda (ORT, `Compiled successfully`, `/api/dedup/promo`, `/api/dup-audit/*`,
  `Build Completed`, `Deployment completed`), alias = ten sam `dpl_`, `/` → 307, `/login` → 200.
- Zostało (użytkownik): pierwsze sprzątanie konta i logi `[dedup]`.

## 2026-11-04 — 08: zestawy bez zmian + przywracanie — WDROŻONE (`21efa71` = `dpl_DyKwrEHkm3HyLZRoyPSZHdjAVbzD`)
- Zgoda „Tak, wdrażaj”. Między wdrożeniami w `main` tylko dokumentacja. Bramka zielona; potwierdzenie: logi builda (ORT, Compiled,
  Build Completed, Deployment completed), alias = ten sam `dpl_`, `/` → 307, `/login` → 200. Bez wpisu „Co nowego” (prośba).
- Zgłoszenie zespołu: zdjęcia zestawów zamienione na pojedyncze. Prośba: zestawy (4x, Zestaw, 4 sztuki) bez zmian, zmienione
  przywrócić; BEZ wpisu w „Aktualizacjach” (wyjątek od zasady domu nr 10 — decyzja użytkownika).
- Kod: `lib/thumbnail-multipack.ts`, trasy 08 (wykluczenie jak NIVEA), `keepMultipacks` w zapisie z 08,
  `components/multipack-restore.tsx` w historii (istniejące „Cofnij”). Szczegóły: `docs/THUMBNAIL_FIX.md` §18.
- Testy: logika 367 (+26 tytułów zestaw/nie-zestaw), trasy 46 (+2), apply 23 (+2: 08 zestaw pominięty, 09 bez blokady), całość,
  tsc, lint, build. Przeglądarka w izolacji (atrapa historii przez `fetch`): znaleziono 2 z 5 pozycji (bez zwykłej oferty,
  już cofniętej i operacji 09), tryb próbny i przywrócenie wysyłają tylko zaznaczone, 375 px poprawione.
- Czeka: zgoda na wdrożenie; potem u użytkownika „Znajdź zestawy do przywrócenia” → przegląd → „Sprawdź bez zapisu” → „Przywróć”.

## 2026-11-04 — 08: wariant A WDROŻONY (`9f5ea3f` = `dpl_73ENMKJ4wRtz7uCTSfxcx7833q8t`)
- Zgoda „Tak, wdrażaj”. `main` zawierał już scalony panel dubli 06 (`855ef42`), więc wdrożenie = produkcja `a950eb5` + 08.
- Bramka: `npm test`, tsc, lint, build zielone. Potwierdzenie: logi builda (ORT 1.30.0, Compiled, Build Completed, Deployment
  completed), alias = ten sam `dpl_`, `/` → 307, `/login` → 200. Wpis „Co nowego” `2026-11-04-miniatury-rygor-sedzia`.
- Czeka: F5 i pierwszy realny przebieg 08 u użytkownika, logi zaraz po nim.

## 2026-11-04 — audyt duplikatów: wyniki 1b z produkcji
- Pierwszy przebieg panelu (logi `[dup-audit]` + CSV użytkownika): 497 grup twardych (527 nadmiarowych), 298 prawdopodobnych,
  17 667 EAN-ów z ≥ 3 ofertami na różnych kontach. 1 725 dat bez błędów i bez 429.
- Przyczyna główna: ta sama sygnatura liczbowa w 91 % dubli twardych, mediana 148 dni odstępu, 80 % nowszych ofert od 07.2026,
  serie w dni robocze — wystawianie poza ofertatorem (02 nie kopiuje sygnatury; 0 dubli z nowszą ofertą bez sygnatury).
- Luka: log nie ma podsumowania odstępów — wyniki tylko z CSV. Czeka decyzja o Etapie 2 i potwierdzenie od IT.

## 2026-11-03 — audyt duplikatów: Etap 0, 1a, narzędzie 1b — WDROŻONE (`a950eb5` = `dpl_13fY7nnkyqwDFKRghQsqktVPWHki`)
- Zlecenie (wklejone, etapy 0–5) zapisane w `docs/DUPLICATES_AUDIT.md` wraz z wynikami. Decyzje: D1–D3 = A; 1b = A.
- Allegro (pomoc): limit 2 oferty produktu w podkategorii na sprzedającego, niezależnie od kont — nasze konta to jedna firma.
- 1a: jedyna ścieżka tworzenia = 02 (`copyOneOffer`); luki B1–B10 (brak strażnika, pamięć skopiowanych tylko w karcie,
  5xx/brak odpowiedzi jako zwykły błąd, gubienie wyniku paczki, brak dziennika, wskrzeszanie bez sprawdzenia). Dodatkowe
  błędy 06: „opak*/palet*/x N” jako zestaw, brak odsiewu powtórzeń w skanie konta, podpowiedź bez statusu, `allowWholeGroup`.
- 1b: panel „Duble na wszystkich kontach” (raport z indeksu 09, daty utworzenia, CSV) — testy, `tsc`, lint, build,
  przeglądarka w izolacji zielone.
- Wdrożenie (zgoda „Tak, wdrażaj”): `main` miał już niewdrożony `357209a` innej sesji (08) — wdrożone z gałęzi audytu
  (= produkcja `84db6de` + panel), potem scalenie gałęzi do `main` commitem scalającym. Potwierdzone: logi builda (ORT,
  `Compiled successfully`, `/api/dup-audit/*`, `Build Completed`, `Deployment completed`), alias = ten sam `dpl_`,
  `/` → 307, `/login` → 200.
- Uwaga: `.gitignore` ignoruje tylko `/node_modules` w katalogu głównym, a `.claude/worktrees/` nie jest ignorowane —
  wdrożenie z głównego katalogu przy istniejącym worktree z `node_modules` wysłałoby ten katalog (sprawdzić przed
  kolejnym wdrożeniem z `main` albo usunąć worktree).
- Zostało (użytkownik): pierwszy przebieg panelu i logi.
- Worktree potrzebował `npm ci` (brak `node_modules`).

## 2026-11-03 — 08: wariant A (sędzia Sonnet 5.5 + sprawdzanie białych miniatur + reguły) — GOTOWE, NIEWDROŻONE
- Kod: `lib/thumbnail-verdict.ts` (`processableCandidate`: bez sceny i kilku sztuk; kandydat A tylko z produktem „na pewno”),
  `lib/thumbnail-fix-plan.ts` (to samo dla karty), `lib/thumbnail-report.ts` (`screen`, `needsScreen`, `screenFlagged`,
  `estimateScreenCostUsd`), `/api/thumbnails/classify` (`source: "thumb"`), UI 08 (przycisk „Sprawdź treść miniatur…”,
  „Model-sędzia” domyślnie Sonnet 5.5, klucz sesji `judgeModel`), `config/allegro-image-rules.json` (`model`, `screenModel`).
- Testy: logika 341, trasy 44 (+5: miniatura, Erotyka, NIVEA, karta, Sonnet 5.5), `npm test` całość, tsc, lint, build — zielone.
- Przeglądarka w izolacji (atrapa `ui-mock.js` + Eveline + próbka na bieli 18900000008; prawdziwe modele, ok. $0,07):
  skan 14 ofert → sprawdzenie 2 białych (bez zastrzeżeń) → sędzia 9 galerii: Eveline = zła kolejność, zdjęcie 6; reszta
  jak w komentarzach atrapy. Tryb ID: próbka na bieli „OK” z pikseli → sprawdzenie: zastrzeżenie → sędzia → zła
  kolejność. Znaleziona i poprawiona w trakcie luka: tryb ID pomijał sprawdzenie (galeria od razu). 375 px bez przewijania.
- Sprzątanie: brak `.env.development.local` i `AGENTS.md`, `.data/` = `settings.json`, port 3000 wolny.
- Czeka: zgoda na wdrożenie; po nim pierwszy realny przebieg 08 (skan → „Sprawdź treść miniatur” → „Oceń modelem”), logi.

## 2026-11-03 — 08: miniatura-aranżacja (Eveline gąbka) — przyczyna: niestabilny Haiku (bez zmian w kodzie)
- Zgłoszenie: TagoMago 18979934061 „EVELINE Better Than Perfect gąbka” — miniatura = gąbki na fioletowym tle.
  Galeria (6 zdjęć): 1–5 aranżacje na fiolecie (piksele: nie-biel), 6 = czysty packshot (gąbka + pudełko) na bieli.
  Właściwy werdykt: ZŁA KOLEJNOŚĆ, zdjęcie 6 na 1. miejsce (ścieżka A, bez obróbki).
- Pomiar prawdziwym kodem (`scripts/thumbnails/measure-case-eveline.js`, `classifyGallery` + `decideOffer`):
  Haiku 5.5 ×3 — tylko 1/3 poprawnie; 2/3 oznacza zdjęcie 6 „nakładka = 1” (nadruk na pudełku wzięty za nakładkę),
  a aranżacje jako „packshot” → DO OBRÓBKI z kandydatem 4 albo 1 (wycinanie gąbek ze sceny). Sonnet 5.5 ×1 —
  poprawnie (1–5 „aranżacja”, 6 „P W 0”) → ZŁA KOLEJNOŚĆ, kandydat 6. Koszt galerii: Haiku $0,0004, Sonnet $0,008.
- Logika `decideOffer` poprawna dla dobrych ocen; luki rygoru: ścieżka B przyjmuje kandydata z tłem „scena” i
  `multiple = 1`, a biały packshot z (fałszywą) nakładką przegrywa z kolorowym bez nakładki.
- Zapis w Allegro działa (02.11: 5/5 ofert z historii ma „po” na stronie oferty; `verifyGallery`).
- Skala (strony sprzedawcy, sito brzegu + przegląd): TagoMago „eveline” 360 ofert → 1 aranżacja (ta), najnowsze
  300 ofert → 282 białe; wcześniej 720 ofert obu kont → 2 realne wady. Czy oferta przeszła przez 08 — nie wiadomo
  (historia tylko w aplikacji).
- Decyzja użytkownika: A (reguły + Sonnet) — wpis wyżej.

## 2026-11-03 — audyt usuwania zdjęć w 04 + wariant A — WDROŻONY (`84db6de` = `dpl_3qQKY6gAD71rKeLJeqKyX2EMuJ7H`)
- Zgłoszenie: „zdjęcia nie chcą się usuwać”, raport „niepotwierdzone … Allegro przywraca te zdjęcia (3)”. Logi produkcji:
  każdy PATCH 200, usuwanie działa (9 zdjęć zniknęło), ale te same zdjęcia wracają na koniec galerii w kolejnych próbach
  (18484251898: 3, 18484275989: 4). Najpewniej zdjęcia karty produktu — NIEPOTWIERDZONE (log nie miał zdjęć karty).
  Pełny audyt i 5 luk: `docs/AUDYT_04_USUWANIE_2026-11-03.md`.
- Decyzja użytkownika: A. Zrobione: `lib/catalog-locked-images.ts` (dopasowanie po `imageId`), `removeOfferImages`
  (funkcja chroniona — zgoda w wyborze A) i dry-run trasy pomijają zdjęcia z karty (`catalogLocked` w raporcie, bez
  PATCH-a i kopii, gdy nic innego), log `[cleanup] usuwanie` ma pole `karta`; UI: znacznik „Z KARTY PRODUKTU”, checkbox
  wyłączony, bez automatycznego zaznaczania (także checkbox wiersza oferty).
- `npm test` (+1 plik, +4 testy trasy), `tsc`, lint, build — zielone; przeglądarka w izolacji na atrapie: z 3 naruszeń
  zaznaczone 1, kafelki karty zablokowane, wysyłka zawiera tylko zwykłe zdjęcie; 375 px — znacznik zawinięty.
- Zastane, poza zakresem: wiersz oceny „#n” w kafelku wystaje 8–16 px przy 375 px.
- Wdrożenie: scalenie fast-forward do `main` (niezacommitowany wpis innej sesji o 08 odłożony łatką i nałożony z powrotem),
  bramka w `main` zielona; potwierdzone logami builda (ORT, `Compiled successfully`, `Build Completed`, `Deployment
  completed`), alias = ten sam `dpl_`, `/` → 307, `/login` → 200.
- Zostało (użytkownik): F5, wczytać ofertę 18484251898 — 3 zdjęcia powinny mieć znacznik; gdy go nie mają,
  hipoteza „karta produktu” upada — wtedy log `[cleanup] usuwanie` z polem `karta` rozstrzyga.

## 2026-11-02 — nowa zakładka 10 „Oferty z wznawianiem” — WDROŻONA (`29198f7` = `dpl_B5MqDKTuLMgpVGBcNAupsfUgnXEy`)
- Zlecenie, ustalenia API, budowa i testy: `docs/OFERTY_Z_WZNAWIANIEM.md`. Pole `publication.republish` jest tylko
  w pełnej ofercie; `/sale/offers` go nie zwraca ani nie filtruje. Decyzja użytkownika: A — rozszerzyć indeks 09 (`rp`).
- Zmiana wspólna z 09: rekord/wiersz indeksu ma `rp`; `syncAccountStep` przyjmuje `checkRepublish` (trasa
  `/api/ean-index/sync` też). Wersja indeksu bez zmian — 09 działa dalej, stare wiersze dosprawdza zakładka 10.
- `npm test` (z 2 nowymi plikami), `tsc`, lint, build — zielone; przeglądarka w izolacji na atrapie (3 konta) — OK.
- Scalenie do `main` (fast-forward) z pominięciem niezacommitowanego wpisu innej sesji w tym pliku (notatki 08 z 02.11) —
  ten wpis został w katalogu roboczym, nie w commicie.
- Wdrożenie potwierdzone: logi builda (ORT, `/api/republish/search`, `Build Completed`, `Deployment completed`), alias =
  ten sam `dpl_`, `/` → 307, `/login` → 200.
- Zostało (użytkownik): pierwsze „Szukaj” (~20–30 min dosprawdzania), zaraz potem logi, ręczne potwierdzenie 2–3 ofert
  w panelu Allegro + jednej spoza listy.

## 2026-10-30 — analiza kodu 06 i 08 (PRZERWANA na prośbę użytkownika, bez zmian w kodzie)
- Prośba: kompleksowa, powolna analiza kodu Duplikatów i Poprawy miniatur — wyłapać każdą nieścisłość.
- `npm test`: wszystkie 41 plików zielone (z `dedup-regression`).
- Skończony 1 z 6 przeglądów (wykrywanie 06). Potwierdzone w kodzie (błędy, NIENAPRAWIONE):
  1. `findVariantDifferences` (`lib/dedup-detect.ts`) porównuje tokeny jako zbiory — „SPF 30 50 ml” vs „SPF 50 50 ml”
     = DUPLIKAT z podpowiedzią zamknięcia (powinno DO_WERYFIKACJI).
  2. `gtinChecksumValid` przepuszcza EAN z samych zer (suma 0 → cyfra kontrolna 0) — może zgrupować różne produkty.
  3. Zestawy nierozpoznane: „100ml+krem” (`PLUS_EXTRA_WORD_RE` wymaga spacji przed „+”), „2-pack”, „duo”, „& balsam”,
     „z kosmetyczką”, „coffret”, „giftset”, „kpl”.
  4. `lib/dedup-fetch.ts` liczy `eanValueCount` tylko z wybranego kandydata — oferta z kilkoma produktami w `productSet`
     nie jest „niejednoznaczna”.
- Zgłoszone przez agenta, jeszcze NIE sprawdzone przeze mnie: ten sam ID dwa razy na wejściu → podpowiedź kończy
  zachowywaną ofertę (zatrzymuje to bramka „cała grupa”); podpowiedź może zachować ofertę bez statusu / ACTIVATING;
  fałszywe alarmy zestawu („X 50”, „opakowanie”, „Paleta”); EAN z opisu liczony mimo `scanDescription: false`;
  UPC-12 vs EAN-13 w opisie jako „inny EAN”; UI 06: `allowWholeGroup` nigdy nie jest resetowane.
- Wznowienie („wznów analizę 06 i 08 z dziennika”): 5 przeglądów — 06 zapis (`lib/dedup-apply.ts`, `lib/dedup-fetch.ts`,
  trasy `/api/dedup/*`, silnik poleceń w `lib/allegro.ts`, zmiany `f15d272` i `c448c97`), 06 UI
  (`components/offer-duplicates.tsx`), 08 wykrywanie/raport, 08 obróbka/QC, 08 UI/publikacja. Potem własna weryfikacja
  każdego znaleziska, lista błędów od najpoważniejszych, poprawki dopiero po decyzji użytkownika (A/B/C).

## 2026-10-29/30 — 08: „miniatury nadal błędne” — przegląd i weryfikacja (bez zmian w kodzie)
- Zgłoszenie zespołu bez numerów ofert. `npm test` zielone. Historia publikacji z produkcji czytelna tylko w aplikacji
  (lokalnie `UPSTASH_*` puste celowo; `vercel logs` ~1 h).
- Publikacja działa i się utrzymuje: historia ma 5 operacji 08 (ok. 3200 ofert „zmieniono”); próbka 5 ofert Prymulki
  (18467991563, 18467992939, 18467993061, 18467994032, 18467994451) ma na stronie oferty 1. zdjęcie = „po”.
  `verifyGallery` wymaga naszego zdjęcia na 1. miejscu; prawdziwa publikacja idzie z `dryRun: false`.
- Co widzi klient (publiczne Allegro, tylko odczyt): strona `/oferta/` pokazuje zdjęcia OFERTY — teza z
  `docs/THUMBNAIL_FIX.md` §13 („kolejność z karty produktu”) była błędna (do poprawy w tym dokumencie). Kafel na liście
  wyników to JEDEN kafel na EAN ze zdjęciem oferty wyróżnionej (np. EAN 4059729585226 → konkurent 18777315286, nie nasza
  18982111806) — poprawka naszej oferty nie zmienia kafla, dopóki nie jest wyróżniona.
- Luki w 08 (potwierdzone w kodzie; najpewniejsze źródło zgłoszeń):
  - zwykły skan (bez „Trybu dokładnego”) daje OK każdej miniaturze z białym brzegiem BEZ sprawdzenia treści (napisy,
    plakietki, logo, infografika, tył opakowania na bieli) — `lib/thumbnail-report.ts` (`needsGallery = deep || bg !== 'white'`),
    `lib/thumbnail-verdict.ts` („Treści zdjęcia nie sprawdzano”); kafelek „OK” zielony;
  - bez „Włącz płatne funkcje” niebiała miniatura zostaje „do oceny modelem” — żadnej poprawki;
  - wyniki i podglądy B tylko w karcie (F5 kasuje); publikacja tylko ręcznie zaznaczonych READY (także „niska pewność”);
  - KATALOG i NIVEA pomijane nawet w teście pikseli; 08 nie patrzy na `trustedContent`; tylko ACTIVE;
  - biel 250–254 na wariancie 128 px liczona jako biel (Allegro wymaga 255);
  - obróbka B: READY mimo nie-bieli wewnątrz obrysu (prześwit starego tła tylko ostrzega, cień ≤ 8%), `maskFromAlpha`
    z surową alfą (PNG z alfą 1–10 → szara ramka), plik > 4 MB przekodowany po QC (`lib/upload-blob.ts`), awaria modelu
    zapamiętana w Workerze na sesję; B sprzed 23.10 mogą mieć rozjaśniony produkt.
- Próbka 60 ofert TagoMago (sito 08 w przeglądarce): 52 białe, 4 prawie białe, 4 inne; białe wizualnie czyste.
- 02.11 próbka 720 ofert ze stron sprzedawcy (`/uzytkownik/{login}?p=1,20,60,120,200,300` Prymulka;
  `p=1,25,80,150,250,340` TagoMago; zdjęcie oferty, nie kafel produktu): sito brzegu 699 białe, 4 prawie białe,
  17 inne; przegląd każdej miniatury na stykówce s180. „Inne” to prawie zawsze ciasny kadr (produkt dotyka brzegu) na
  bieli. Realne wady: 19070916755 (Centellian, szare tło-fala, Prymulka) i 17715908829 (Holika Holika — biały brzeg,
  ale zamiast produktu sama tekstura żelu; skan zwykły dałby OK). Rzadkie rekwizyty (owoce, awokado) na bieli.
  Wniosek: miniatury obu kont wyglądają poprawnie w ~99%; zgłoszenia „niepoprawione” najpewniej dotyczą kafla produktu
  na liście wyników (oferta wyróżniona, często konkurenta), komunikatów Allegro albo pozostałych kont.
- Allegro nie udostępnia przez API listy „błędnych miniatur”.
- Czeka: numery ofert uznanych za złe + gdzie oglądane (kafel / `/oferta/` / komunikat Allegro) + czy były w 08;
  decyzja: A (polecana) ocena treści miniatury także dla białego tła tanim modelem + uczciwe „OK” + piksele dla
  KATALOG/NIVEA + wyniki po F5; B = A + poprawka wszystkich ofert z EAN-em na 4 kontach; C = tylko komunikaty.

## 2026-10-29 — Duplikaty: limit zapytań Allegro przy skanie
- Zgłoszenie: skan 584 ofert → „The maximum number of queries per application has been exceeded”. Logi: skan całego konta
  11:45–11:46 (10 porcji w minutę) i kolejne skany 11:52–11:53, wszystkie trasy 200 (błąd per oferta).
- Limity (dokumentacja Allegro): 9000/min na Client ID, po przekroczeniu blokada na minutę; `GET /sale/product-offers/{id}`
  3500/min na konto (allegro-api #9983). Skan miał ~30 odczytów naraz, ponowienia 429 czekały łącznie ~6 s.
- Naprawa (wariant A): 6 odczytów naraz, porcje po kolei; po 429 porcja przerywana i zwracana jako `rate_limited`;
  przeglądarka ponawia po 60 s (do 3 rund); przycisk „Pobierz ponownie nieudane”. Testy: `dedup-end` 2I, UI 22/22.
- Wdrożone: `c448c97` = `dpl_4w8EJBqytoYu1rTn7GgciuiEVL3W` (build, alias, `/` 307, `/login` 200).

## 2026-10-29 — mniej kontekstu na sesję
- `CLAUDE.md` 19 997 → 15 436 znaków: zasady zakładek → `docs/ZAKLADKI.md`, izolacja i Playwright → `docs/TESTY_UI.md`,
  przepis B i logi → `docs/WDROZENIA.md` (usunięte linie sprawdzone skryptem: dosłownie albo rozbudowane w nowym miejscu).
- Dopisane do `CLAUDE.md`: odpowiedzi zwięzłe (prośba użytkownika), polecenia grupowe Allegro (≤ 1000, jedna `modification.value`,
  `/parts`), pytanie o system przy zmianach wizualnych. Poprawka: izolacja wymaga atrapy `ALLEGRO_CLIENT_*` (bez niej `configured: false`).
- Pamięć agenta: 7 notatek (dublowały `CLAUDE.md`, część nieaktualna) usunięte po zapisaniu bajt w bajt w
  `docs/archiwum/pamiec-2026-10-29.md`; `MEMORY.md` = wskaźnik. Test UI Duplikatów → `scripts/dedup/ui-test.js`.
- Nie zrobione (decyzja użytkownika): wyłączenie wtyczek Vercel i Antigravity (`/plugin`).

## 2026-10-29 — Duplikaty: inny tytuł = czysty duplikat, zamykanie bez paczek (D-29)
- Prośba: grupy z tym samym EAN-em i tylko inaczej napisanym tytułem (bez „+ krem”, „gratis”) mają być czystymi
  duplikatami; wyłączyć paczkowanie zamykania; dopilnować, by oferty faktycznie się wyłączały.
- Decyzje użytkownika (pytania A/B/C): weryfikacja tylko przy zestawie i sprzecznym wariancie; jedno żądanie do 200;
  dłuższe sprawdzanie + przycisk „Zakończ ponownie” (bez automatycznego ponawiania END). Pełny opis: `docs/dedup/DECISIONS.md` D-29.
- Logi produkcji 29.10 10:24–10:25: dwa `POST /api/dedup/end` → 200, bez `[dedup] ROZBIEŻNOŚĆ`; co pokazał raport —
  nieznane (użytkownik nie patrzył). Stąd linia podsumowania `[dedup] END konto …` w logach od tej zmiany.
- Znalezione przy okazji: przywracanie miało limit 20 — po zamknięciu > 20 ofert „Przywróć zakończone” by odmówiło (naprawione: 200).
- Słownik zestawów nie łapał „… 100 ml + krem” bez gramatury (chronił to tylko próg tytułów) — doszedł sygnał „+ słowo” w tytule.
- Testy: `dedup-logic` 200, `dedup-end` 39, `dedup-regression` (migawka odświeżona), UI w izolacji 17/17.
- `next dev` generuje w repo `AGENTS.md` (reguły Next dla agentów) — usunięty po teście; wróci przy kolejnym `next dev`.
- Wdrożone za zgodą: `f15d272` = `dpl_6aDGv5HeLFbWHz6Jf75QjzPgKPnz` (build, alias, `/` 307, `/login` 200). Zostaje: pierwszy realny przebieg i logi.

## 2026-10-29 — odchudzenie CLAUDE.md
- `CLAUDE.md` przepisany na zwięzłą instrukcję pracy z indeksem do `docs/` (było ok. 268 tys. znaków).
- Oryginał bez zmian: `docs/archiwum/claude-md-2026-10-28.md`. Lista wdrożeń przeniesiona do `docs/WDROZENIA.md`.

## 2026-10-28 — wklejanie zdjęć i wyszukiwanie zdjęć produktu (zbadane, NIE robione)
Prośba: w 09 wklejanie zrzutów z Wycinania (Win+Shift+S) i „podpięcie Google Search” do szukania packshotów na białym
tle (zespół przysyła zdjęcie z telefonu, jak produkt ma wyglądać). Użytkownik najpierw: „wdrażaj tylko wklejanie”,
potem: „Nic nie rób”. Kod nietknięty. Ustalenia (źródła zweryfikowane 28.10):
- Google Custom Search JSON API: zamknięte dla nowych klientów, wyłączenie 2027-01-01. Następca (Vertex AI Search / Agent
  Search) szuka tylko na wskazanych domenach. Bing Search APIs wyłączone 2025-08-11. Google Lens nie ma oficjalnego API.
- Zostają firmy pośredniczące (SerpApi, Serper, DataForSEO: ok. 0,0006–0,02 $ / wyszukiwanie, darmowe limity) — działają
  wbrew regulaminowi Google (spory sądowe w toku). Cloud Vision Web Detection: 1000 jednostek/mies. za darmo.
- Prawa: pomoc Allegro zabrania kopiowania zdjęć z katalogów, stron i od innych sprzedawców bez pisemnej zgody. Najbezpieczniejsze
  źródło to karta produktu Allegro (`GET /sale/products?phrase=EAN&mode=GTIN`, już używane w 08, ścieżka C).
- Rekomendacja (A): wklejanie + zdjęcia z karty produktu w kroku 3 + przycisk otwierający Google Grafika z EAN-em (człowiek
  wybiera, kopiuje, wkleja). Koszt 0 zł.
- Plan wklejania (gdyby wróciło): `paste` na dokumencie, `clipboardData.files` (bez uprawnień); ignoruj, gdy cel to pole
  tekstowe z tekstem w schowku; nazwa `wklejone-<czas>.png`; dalej przez istniejące `addFiles` w
  `components/ean-photo-editor.tsx` (przez ref; hooki nad wczesnym `return`). Wycinki < 500 px zablokuje `checkUploadFile`.
  „Kopiuj obraz” w Teams bywa HTML-em z obrazem base64. HEIC przeglądarki (poza Safari) nie odczytają.
- Do sprawdzenia: wg wiadomości Allegro walidacja `trustedContent` (blokada zdjęć kartą produktu) była wstrzymana od
  1.10.2025 — zakładka 09 może blokować surowiej, niż Allegro dziś wymaga.

## 2026-10-27/28 — Ofertator 2.0 i „AKTUALIZACJE”
- Nowy wygląd „Framed sheet” wdrożony 27.10; 28.10 napis przycisku „AKTUALIZACJE” znów wersalikami (tylko CSS).
- Niesprawdzone: widoki raportów z prawdziwymi danymi w 04/06/08/09 w nowym wyglądzie.
