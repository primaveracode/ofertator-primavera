# Wdrożenia produkcyjne — Ofertator Primavera

Alias: `ofertator-primavera.vercel.app` (projekt Vercel `oskarpiwowar-9951`, region `fra1`).
Każde wdrożenie = nowy wiersz NA GÓRZE tabeli. Przepis wdrożenia i potwierdzenia: sekcja „Przepis B” niżej.

**Powrót:** `vercel promote <dpl_…>` (Bash: najpierw `export PATH="$PATH:$APPDATA/npm"`), potem potwierdzenie
`vercel inspect ofertator-primavera.vercel.app` = ten sam `dpl_`. Kolumna „Powrót cofa” mówi, co zniknie
z produkcji po promowaniu TEGO wiersza (czyli zmianę z wiersza nad nim).

## Przepis B — wdrożenie i logi
Przeniesione z `CLAUDE.md` (sekcja 9) i z pamięci agenta 29.10. Wdrożenie tylko za każdorazową zgodą użytkownika.

0. Cała bramka `.claude/skills/pelny-test-przed-wdrozeniem/SKILL.md` zielona, z dowodami w raporcie (stała zasada użytkownika 09.11.2026) — bez niej nie wdrażaj.
1. `git status` czysty, `.data/` = `settings.json`, brak `.env.development.local` i `.env.production.local`, port 3000 wolny, testy zielone.
2. Bash: `export PATH="$PATH:$APPDATA/npm"` (hook sesji błędnie twierdzi, że Vercel CLI nie jest zainstalowane); `.env.local` do scratchpada z `trap` przywracającym go na `EXIT` (brak `.vercelignore`; jego dodanie wyłącza ignorowanie z `.gitignore`, więc musiałby wymieniać `node_modules`, `.next`, `.data`, `.env*`; produkcja ma zmienne w Vercel env, więc brak `.env.local` niczego nie zmienia); `vercel deploy --prod --yes`. Exit 255 bywa sukcesem — czytaj `READY` / `Aliased`; sprawdź, że `.env.local` wrócił.
3. Potwierdzaj WYŁĄCZNIE: `vercel inspect <url> --logs` (prebuild ORT, `Compiled successfully`, `Build Completed`, `Deployment completed`), `vercel inspect ofertator-primavera.vercel.app` = ten sam `dpl_`, `curl` `/` → 307, `/login` → 200. „401 = trasa istnieje” to BŁĘDNA metoda (`proxy.ts` odpowiada przed routingiem). Od Next 16 build nie pokazuje rozmiarów stron, a hashe chunków z chmury różnią się od lokalnych — nie porównuj ich.
4. Potem: wiersz w tabeli niżej, `CLAUDE.md` sekcja 2, wpis w `docs/DZIENNIK.md`, commit dokumentacji; zespołowi: F5.

**Logi:** `vercel logs https://ofertator-primavera.vercel.app --json` — ok. 1 h, maks. 50 wpisów (stronicuj `--until`), treść w `logs[].message`. Szukaj: `[cleanup] PATCH images`, `[ean-photos] galeria po zapisie`, `[dedup] END konto`, `[dedup] ROZBIEŻNOŚĆ`, `[dedup] SPRAWDZENIE`, `zużycie tokenów`.
`vercel env pull` nie oddaje zmiennych „sensitive”; kolumna „Age” w `vercel ls` bywa błędna (datę bierz z `vercel inspect`); `vercel api` w Git Bash wymaga `MSYS_NO_PATHCONV=1`.

## Lista wdrożeń

| Commit (`main`) | `dpl_` | Data | Co weszło | Powrót cofa |
|---|---|---|---|---|
| `c76baee` | `dpl_84AgqTF2RE5848MDZfC8fuFKFGXz` | 2026-11-09 | **PRODUKCJA.** 09: galeria i zdjęcia w opisie jednym PATCH-em (Allegro trzyma w galerii zdjęcia z opisu), kopia opisu, „Cofnij” obu pól razem, opcja opisu domyślnie włączona, podgląd zdjęć z opisu (`docs/EAN_PHOTO_UPDATE.md` §4i); test UI `scripts/ean-photos/` | — |
| `87044d1` | `dpl_5rpxr6f2JFBWus84YgdLLaLE2vm8` | 2026-11-05 | 06: checker „Nowe duble” (Etap 3 audytu, D-31) — krok z otwartej karty co 10 min + po cronie, licznik w menu, dziennik kopii 02 (`/api/dup-watch/*`, `lib/dup-watch*.ts`) | poprawkę 09 (znów sam zapis galerii — stare zdjęcie z opisu wraca; „Cofnij” wpisów z 09.11 niepełne: usunięte zdjęcia opisu nie wrócą) |
| `696a149` | `dpl_D2DS7iyDTQ4tFMsdrWquoczyrc72` | 2026-11-04 | Ustawienia: „Sprawdź klucz” (`POST /api/settings/anthropic-key/verify`, darmowe `GET /v1/models` kluczem serwera); 08: log `[thumbnails] ocena` po każdym żądaniu oceny | checker „Nowe duble” i licznik w menu (stan `dup-watch.state` i dziennik kopii zostają w magazynie, nieszkodliwe) |
| `ad81c35` | `dpl_GuTdSZWXCLcAMhActh1Q9oVcoUTC` | 2026-11-04 | 08: skan nie zawiesza się na powtórzonej ofercie z listy Allegro (unikalny identyfikator zadania pikseli, powtórzenie liczone raz + notatka; `docs/THUMBNAIL_FIX.md` §19) | „Sprawdź klucz” w Ustawieniach i log `[thumbnails] ocena` |
| `38fa5e6` | `dpl_ETRQJEe2YqvvbBf9X19k3DzrFW78` | 2026-11-04 | 06: Etap 4 audytu duplikatów (D-30) — kryteria „sprzedane → obserwujący → promowanie → wizyty → starsza” (`config/dedup-keeper.ts`, `/api/dedup/promo`), 7 poprawek wykrywania, „Sprzątaj (N)” w panelu wszystkich kont | poprawkę zawieszenia skanu 08 (powtórzona oferta znów blokuje sito pikseli) |
| `21efa71` | `dpl_DyKwrEHkm3HyLZRoyPSZHdjAVbzD` | 2026-11-04 | 08: zestawy (tytuł: 4x, zestaw, N sztuk…) pomijane jak NIVEA, zapis z 08 do zestawu odrzucany, „Znajdź zestawy do przywrócenia” w historii (`docs/THUMBNAIL_FIX.md` §18). Bez wpisu „Co nowego” (prośba użytkownika) | Etap 4 dubli w 06 (stare kryteria D-28 i błędy wykrywania wracają) |
| `9f5ea3f` | `dpl_73ENMKJ4wRtz7uCTSfxcx7833q8t` | 2026-11-04 | 08: sędzia galerii Sonnet 5.5, „Sprawdź treść miniatur” (Haiku 5.5, `source: "thumb"`), bez obróbki scen i kilku sztuk, kandydat A tylko z produktem „na pewno” (`357209a`); z `main` = `a950eb5` (panel dubli 06) + 08 | regułę zestawów i przywracanie (08 znów może zmienić zdjęcie zestawu) |
| `a950eb5` | `dpl_13fY7nnkyqwDFKRghQsqktVPWHki` | 2026-11-03 | 06: panel „Duble na wszystkich kontach” (tylko odczyt; `/api/dup-audit/report`, `/api/dup-audit/details`, `docs/DUPLICATES_AUDIT.md`). Wdrożone z gałęzi `claude/primavera-offer-duplicates-audit-3ffd35` (= `84db6de` + panel) — BEZ niewdrożonego `357209a` (08, sędzia Sonnet 5.5), który był już w `main` | sędziego Sonnet i sprawdzanie treści białych miniatur w 08 (wraca ocena Haiku 5.5) |
| `84db6de` | `dpl_3qQKY6gAD71rKeLJeqKyX2EMuJ7H` | 2026-11-03 | 04: zdjęcia z karty produktu oznaczone, nie do zaznaczenia, pomijane przy usuwaniu (`lib/catalog-locked-images.ts`, `catalogLocked`, log z polem `karta`) | panel „Duble na wszystkich kontach” w 06 |
| `29198f7` | `dpl_B5MqDKTuLMgpVGBcNAupsfUgnXEy` | 2026-11-02 | Nowa zakładka 10 „Oferty z wznawianiem” (tylko odczyt; pole `rp` w indeksie 09, `checkRepublish` w synchronizacji, `/api/republish/search`) | blokadę zdjęć z karty w 04 (wraca zaznaczanie i „niepotwierdzone”) |
| `c448c97` | `dpl_4w8EJBqytoYu1rTn7GgciuiEVL3W` | 2026-10-29 | Duplikaty: skan odporny na limit Allegro (6 naraz, ponowienie po 60 s, „Pobierz ponownie nieudane”) | zakładkę 10 (wiersze indeksu z `rp` zostają w magazynie — 09 ich nie czyta, nieszkodliwe) |
| `f15d272` | `dpl_6aDGv5HeLFbWHz6Jf75QjzPgKPnz` | 2026-10-29 | Duplikaty D-29: inny tytuł = czysty duplikat, zamykanie jednym żądaniem ≤ 200, dosprawdzanie ~2 min, „Zakończ ponownie” | odporność skanu na limit Allegro |
| `828dd16` | `dpl_6h71DGtHU3xr6zvsa7ECrX5dr6yv` | 2026-10-28 | Przycisk „AKTUALIZACJE” znów wersalikami (sam CSS) | Duplikaty D-29 (wraca stara reguła tytułów i paczki po 20) |
| `223a981` | `dpl_3aGXocwShk38eeUAybkQuiibvuvs` | 2026-10-27 | Ofertator 2.0 „Framed sheet” (nowy wygląd całej aplikacji) | wersaliki „AKTUALIZACJE” |
| `a5aa669` | `dpl_K135gDtvZBBquv9MJDtspyvy4kFw` | 2026-10-23 | Białe tło modelem bez rozjaśniania produktu (08, też 04/07/09) | Ofertator 2.0 — powrót do STAREGO WYGLĄDU „Atelier Noir” |
| `18d02e4` | `dpl_BG2epQmGvxdr4eLxLmaxD7QSUJSW` | 2026-10-22 | Przycisk „AKTUALIZACJE” zamiast ikonki „Co nowego” | poprawkę rozjaśniania (model znów rozjaśnia produkt) |
| `1227d9b` | `dpl_AHV6dPs5Emg89MYeiT2s56zeJaRp` | 2026-10-22 | Duplikaty D-28 (podpowiedzi, zamykanie paczkami po 20) | przycisk „AKTUALIZACJE” |
| `d0eccaf` | `dpl_EzsHVYgBMDCNwPrL1waZScKR2gQr` | 2026-10-21 | Migracja na Next 16.4.2 / React 19.3 / `proxy.ts` | D-28 (wraca ręczne zaznaczanie) |
| `ee95a32` | `dpl_pvWzgWyAa7gUiEqPSS68VLynVJCL` | 2026-10-21 | Etap 3 08: białe tło przy ręcznym wgrywaniu (04, 07). OSTATNIA NA NEXT 14 | migrację na Next 16 |
| `87f70d4` | `dpl_DvpUGc2M7VKkGeH1yTQwd7dAiBhR` | 2026-10-21 | D-12: aktualizacja bloku w ofertach (07) | etap 3 zakładki 08 |
| `f70c30b` | `dpl_J3heHVXq8ajMwJPQyDYbCnXq5bcj` | 2026-10-21 | P6: testy, `npm test`, martwy kod | D-12 |
| `688f62a` | `dpl_64sawX6miHhhxmfce7Mtt6UJQke2` | 2026-10-21 | P5: mniej operacji Upstash, TTL kopii | P6 |
| `a56d7db` | `dpl_5dXYH3cCuEdRUv5TMDg2g3cAi7qa` | 2026-10-21 | P4b: Next 14.2.35, nagłówki, martwe trasy, Haiku 5.5 w 04 | P5 |
| `827c21a` | `dpl_FXSKD5THVpMg6TaWRzqo5yEjxYeX` | 2026-10-21 | P4a: limit prób logowania, ciasteczko HMAC | P4b (wraca Next 14.2.23) |
| `fc28e5b` | `dpl_3knuLsixBAck5R8ctRoEazaEYVt3` | 2026-10-20 | P3c: braki 08–09 | P4a — UWAGA: stare ciasteczka, wszyscy zostaną wylogowani |
| `c9c573d` | `dpl_5soAH6cEcmMfcLFa1YCohpVrVLjy` | 2026-10-20 | P3b: braki 01–03 | P3c |
| `8ee401f` | `dpl_Evwoz9YgpDWfWrFB3pk4oqLS1v3n` | 2026-10-20 | P3a: braki 04–07 | P3b |
| `f4be393` | `dpl_8dxUXgCQ73DB3SgjhTssfXh2NZLL` | 2026-10-20 | P2: mniej fałszywych „niepotwierdzone” przy zdjęciach | P3a |
| `e26d4bb` | `dpl_5AvfH7zz65WbotPX4f8K2QAjNNQU` | 2026-10-19 | P1: bezpieczne zapisy (opisy, tytuły, duplikaty, stany, kopiowanie) | P2 |
| `032f16d` | `dpl_AigkRvh2vjSeieWSGtzT3G4omUv5` | 2026-10-15 | Podmiana zdjęcia (04) bez fałszywego błędu | cały plan napraw (P1–P6) |
| `e859913` (+`2ba6f15`) | `dpl_C97JmCE8e5xie2uDFTe6XMdvnsJd` | 2026-10-14 | Pamięć odczytu kont/klucza (Upstash), 08 etap 4 — publikacja | poprawkę podmiany w 04 |
| `a1f05c3` (+`e483e7b`) | `dpl_FonS9x3c7J34WW2m6oVzeoj6kjcb` | 2026-10-13 | Przyspieszenie 01–03, 05–09; 08 „tył opakowania” | publikację miniatur i pamięć odczytu |
| `39003c0` | `dpl_6Yp6Y4TEFkRFyL4NhY8gh9qjTcGa` | 2026-10-13 | Przyspieszenie 04 | przyspieszenie pozostałych zakładek |
| `100f847` | `dpl_GDLF5EMaN2EhrEjsvDGJqn18LqyF` | 2026-10-12 | 09: weryfikacja po pliku, ostrzeżenie o duplikacie | przyspieszenie 04 |
| `786a8da` | `dpl_bdPHiqdq5JoNguKxFBaLy2hMRvey` | 2026-10-12 | 09 etap 4: publikacja, historia, „Cofnij” | poprawkę weryfikacji (wracają fałszywe „niepotwierdzone”) |
| `9e22521` | `dpl_3wFSs2pDp8HGCoN9ybgSrmbwMEAQ` | 2026-10-12 | 09 etap 3: widok zmiany bez zapisu | publikację w 09 |
| `bb6861f` | `dpl_3J2A5oWoTvudfUtTYMXTtVKZWBqr` | 2026-10-09 | 09 etap 2: wyszukiwanie, szybszy indeks, region `fra1` | etap 3 zakładki 09 |
| `75b466f` | `dpl_83eFzFTgCLxCi7xxmsJppRUKYt7m` | 2026-10-09 | 09 etap 1: indeks EAN (region iad1 — wolna budowa) | wyszukiwanie i region `fra1` |
| `a684adb` | `dpl_4rC5w6Rtin7hTcm8d2U3t88DiMeB` | 2026-10-09 | Własna ikona (favicon) | całą zakładkę 09 |
| `d2ca231` | `dpl_3QpZUq2k9yPnj7kko71jvAYDojW1` | 2026-10-09 | Okno „Co nowego” | ikonę |
| `5a455f3` | `dpl_37ZcFSWLkXCc7sS4TACTBxGezmHy` | 2026-10-09 | Tytuły: odmowa modelu = błąd oferty | okno „Co nowego” |
| `1d730ef` | `dpl_85qg1sfZtEQcZDeGuM6adqpgradE` | 2026-10-09 | Haiku 5.5 domyślny wszędzie, strażnik 75 znaków | obsługę odmowy w tytułach |
| `83cdc48` | `dpl_7FH29U4VmTPPgfRtvMDshbkompe9` | 2026-10-07 | Limit długości tytułu, cache analizy zdjęć per zdjęcie | Haiku 5.5 i strażnik 75 znaków |
| `e63b071` | `dpl_EumxAj9WQdLwZdRrMWKmVimQA4SU` | 2026-10-07 | 08: przełącznik płatnych funkcji, ocena w turach | limit tytułu, cache per zdjęcie |
| `0563600` | `dpl_ffP9PH4oHP62ExrFZaHDY3c7GbgV` | 2026-10-07 | 08: skan nie zawiesza się na dużym koncie | przełącznik płatnych funkcji |
| `a723372` | `dpl_6aU12hmEkkYq4yxW8eNoz98cr5zH` | 2026-10-07 | 08 etap 2: propozycje A/B/C | poprawkę zawieszania skanu |
| `892c0e5` | `dpl_7TLUGvt2TxvGVNuTDpoetEyR7HXZ` | 2026-10-06 | Strona logowania: „osiem narzędzi” | etap 2 zakładki 08 |
| `33ab95d` | `dpl_77EPY5JJ1dAgxDoL9p98c7g438ic` | 2026-10-06 | 08 etap 1: wykrywanie wadliwych miniatur | tekst strony logowania |
| `88cc65c` | `dpl_2ygumMZAmdjvweg58qNTM4y6gjdp` | 2026-10-02 | Wydajność Duplikatów, `cache: "no-store"` | całą zakładkę 08 |
| `fb94cab` | `dpl_CDHrvTgV7p8agieSe5oBc7uYbGez` | 2026-09-30 | Bezpieczne usuwanie i przywracanie zdjęć (04) | wydajność Duplikatów |
| `46f3ae1` | `dpl_GsViRcd65qhALmoQMLKKehbBzHa9` | 2026-09-30 | Zakaz analizy NIVEA (+ ruleset v3, tryb infografik) | bezpieczne usuwanie/przywracanie zdjęć |
| `ec16e34` | `dpl_8vzSRpbKoTpmHp4upBQRh2LNuboM` | 2026-09-30 | Tryb infografik v2 | zakaz NIVEA — NIE promować bez decyzji użytkownika |

Starsze wdrożenia (skróty commitów z gałęzi `kopia-przed-zmiana-autora`, sprzed przepisania autora 30.09;
odpowiedniki na `main` — archiwum, blok „START TUTAJ”):

| Commit (stary → `main`) | `dpl_` | Data | Co |
|---|---|---|---|
| `5caa474` → `74e038f` | `dpl_BQmwq2RXSpCW2zkPLkvubuYvUzo9` | 2026-09-17 | Wycofanie bloku sprząta galerię (07) |
| `587432a` → `b987cf3` | `dpl_DHAkaTKyHchM2D7BK1R9AQAU4y2e` | 2026-09-15 | Zakładka 07 w UI |
| `6a9e54b` → `74132a8` | `dpl_8ZetEVpu6mmcMHJBmDJRLHWznAyW` | 2026-09-15 | Rdzeń i trasy bloków (07) |
| — | `dpl_CMMyBQ5rcskWX4rkAP3GMcH73ZJe` | 2026-09-14 | Usuwanie zdjęć z odczytem potwierdzającym |
| `7502537` → `2bd9b42` | `dpl_5kN5UZYjcdVQ5M8fp3MWxTHS6WM8` | 2026-09-02 | UI „Atelier Noir” |
| `8dcbc20` | `dpl_DJeh6FJRJe3Qk75LTVZoAJbo88AZ` | 2026-08-31 | Tytuły: tryb ręczny + import z pliku |
| `88e6ec3` | `dpl_DxQsTWW5YAV1jCApS9Pzwzh5mPmG` | 2026-08-27 | Przebudowa Kopiowania ofert |
| `36c6f2d` | `dpl_CP8wXMau6rMKcoEx1FghM1f2MP9q` | 2026-08-24 | Prompt caching, limity tras zapisu |
| — | `dpl_D8SixbgPSjJcdhEfutQXN8scLURT` | 2026-08-12 | Zakładka Duplikaty |
