# Postęp audytu (10.12.2026)

Commit: `7341adfc049d1eaa8dcc2a21b420f48e8ab558c3` (main, gałąź robocza `claude/ofertator-primavera-audit-5b850d`).
Kopia: istniejący worktree `.claude/worktrees/web-app-optimization-5aa5ef` (czysty, bez `.env.local` i `.data/`)
zamiast `../ofertator-audyt` — równoważna izolacja, odnotowane w raporcie.
Odstępstwo: `Stan.md` ze skarbca odłożony do Fazy 5 (niezależność), mimo że projektowy CLAUDE.md każe czytać go na starcie.

## Fazy
- [ ] 0 mapa
- [ ] 1 testy
- [ ] 2 dopięcie
- [ ] 3 własne testy + przeglądarka
- [ ] 4 celowe usterki
- [ ] 5 weryfikacja + raport

## Wyniki Fazy 1 (logi w audyt/logi/)
- npm ci: 0 (6 ostrzeżeń: eslint 9.39.5 przestarzały, 2 skrypty instalacyjne niezatwierdzone).
- npm test #1: 0, 59/59 plików ✓, 6 min, zero prób sieci (blokada `siec-blokada.cjs` przez NODE_OPTIONS, kopia w scratchpadzie — ścieżka bez spacji).
- tsc 0, lint 0, build 0 — bez ostrzeżeń.
- 59 plików testów = 59 na liście run-tests. Brak .only/.skip. Czerwony test sync i async → EXIT 1 (cofnięte).
- Wpadka: przypadkowy `import('./scripts/run-tests.mjs')` uruchomił zestaw bez blokady sieci — zatrzymany po <2 min, bez procesów-sierot.
- dedup-regression: gdy brak pliku wzorca, test go TWORZY i przechodzi (exit 0) — luka (drobne).
- lib nigdy nie kompilowane do testów: export-blocks session-state thumbnail-fix-worker thumbnail-worker upload-blob utils.
- Przebieg #2: 0, 59/59. #3: w toku.
- Mapy A/B/C/D ✓ (audyt/mapa/*.md; 26+25+29+20 = 100 funkcji). Podejrzenia w §6 każdej mapy.
- 19 tras bez testu wołającego trasę (grep): allegro/{publication,accounts,auth,copy-settings,status}, auth/status,
  blocks/{apply,remove,applications,image,library}, dedup/{end,verify,restore,offers,promo,audit,candidates}, models.
- Faza 3: audyt/testy/audyt-trasy.test.js (moje), audyt/testy/audyt-zakladki.test.js (subagent, przypadki 1–10).
- Faza 4: audyt/testy/mutacje.mjs na kopii git archive w scratchpad/mut (node_modules = junction). Wynik → audyt/logi/mutacje.json.

## Stan 10.12 15:10
- Fazy 0–3 ✓. MAPA.md ✓ (statusy 100 funkcji). #3 przebieg = #1 = #2 (identyczne).
- audyt-trasy: 56 ✓ / 5 ✗ (K1, W3, K2, D3, W7). audyt-zakladki: 3 ✓ / 12 ✗ (odtworzone 2× — drugi raz 14:45).
- Weryfikacja przez subagenta przerwana limitem (reset 14:20) — weryfikacja własna: ponowne uruchomienie + krytyczny odczyt testów 1–3.
- Przeglądarka (port 3005, atrapa): 03 Przywróć = dialog bez trybu próbnego, dwuklik = 1 POST, 0 GET oferty; 10 OK; 09 indeks 6/6;
  08 płatne wył.; 01 93/75 blokuje; AI bez klucza → 500. Serwer zatrzymany, .data/ i AGENTS.md usunięte.
- Mutacje (kopie scratchpad/mutA-C): złapane M2, M5, M7, M8, M4-dedup-oba, M1-save, M1-cleanup-*, M1-desc-apply;
  przeżyły M1-copy, M1-publication, M1-dedup-restore, M3 (nierozróżnialna w atrapie → M3b), M4-publication, M4-copy, M6.
  Tura 3 w toku: M3b, M4-dedup-end, M1-blocks-*, M1-dedup-end, M1-desc-restore, M1-ean-*.
- Zostało: wyniki tury 3 → RAPORT.md → sprzątanie (kopie w scratchpadzie, tests/out*) → git status = tylko audyt/.

## KONIEC 10.12 ~15:40
- Mutacje: 4/8 w pełni złapane (2, 5, 7, 8); 1 i 4 częściowo; 3 (M3b) i 6 wcale. Moje testy łapią 5/7 ocalałych.
- RAPORT.md ✓, MAPA.md ✓ (15 / 60 / 0 / 25). Sprzątanie ✓ (kopie, tests/out*, .next, .data, AGENTS.md; procesy; port 3005).
- `git status` = tylko `audyt/`. Nic nie commitowane. Czeka na decyzję użytkownika.

## Notatki robocze
- `tests/out*` zawiera nieaktualne pliki z innych gałęzi (np. `offer-lock*`) — testy uruchamiać po wyczyszczeniu.
