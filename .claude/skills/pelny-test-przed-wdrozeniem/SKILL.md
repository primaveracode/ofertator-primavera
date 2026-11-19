---
name: pelny-test-przed-wdrozeniem
description: >-
  Obowiązkowa bramka pełnego testu przed KAŻDYM wdrożeniem Ofertatora Primavera (vercel deploy, vercel
  promote, „wdrażaj”, „wdróż”, „wypchnij na produkcję”) i przed każdym stwierdzeniem, że zmiana jest
  gotowa. Przegląd zmian, testy, tsc, lint, build, test UI w izolacji, regresja, raport z dowodami.
  Używaj zawsze, także przy drobnej zmianie i gdy inna umiejętność kończy się wdrożeniem.
---

# Pełny test przed wdrożeniem — bramka stała

Stała zasada użytkownika (09.11.2026): przed wdrożeniem czegokolwiek wykonaj PEŁNY test. Bez pośpiechu i świadomie,
punkt po punkcie. Celem jest pewność, że to, co trafia na produkcję, działa i nie jest „ślepym slopem”.

Dokumenty (od 10.11.2026) są w skarbcu, nie w repo: `CLAUDE.md` i `docs/…` niżej =
`C:\Users\Oskar\Documents\ClaudeVault\Projekty\Ofertator Primavera\Dokumentacja\<ta sama ścieżka>`;
„`CLAUDE.md` sekcja 2” = `C:\Users\Oskar\Documents\ClaudeVault\Projekty\Ofertator Primavera\Stan.md`.

## Zasady bramki
- **Dowód albo nic.** Punkt jest zaliczony tylko wtedy, gdy w tej sesji, na tym stanie kodu, uruchomiłeś
  polecenie i PRZECZYTAŁEŚ jego wynik. „Powinno działać”, „przeszło wcześniej”, „to drobiazg” = niezaliczony.
- **Czerwony punkt zatrzymuje wdrożenie.** Nie wdrażaj „mimo to”. Napraw przyczynę albo zatrzymaj się i opisz problem.
- **Po każdej zmianie kodu wróć do punktu 1.** Poprawka jednego błędu może zepsuć coś innego — bramka od nowa, cała.
- **Nie oszukuj bramki.** Nie zmieniaj testu, żeby przeszedł, zamiast naprawić kod; nie dodawaj `@ts-ignore`,
  `eslint-disable`, `any` ani pominięć testów, żeby było zielono. Wyjątek tylko za zgodą użytkownika, z opisem.
- **Nie mów „działa” / „gotowe” / „naprawione”** bez dowodu z bramki. Czego nie sprawdziłeś — powiedz wprost.
- **Nie przyspieszaj.** Lepiej jedna sesja dłużej niż wdrożenie, którego nie rozumiesz.

## Punkt 0 — zrozumienie, zanim cokolwiek sprawdzisz
1. Przeczytaj jeszcze raz prośbę użytkownika i jego decyzje z rozmowy.
2. Zapisz (w myślach albo w raporcie) kryteria akceptacji: co ma działać po zmianie, na czym to poznasz,
   czego zmiana NIE może zepsuć.
3. Przeczytaj punkt zmienianej zakładki w `docs/ZAKLADKI.md` i jej dokument (lista w `CLAUDE.md`, sekcja 12).

## Punkt 1 — przegląd zmian linia po linii
1. `git status` i `git diff` (oraz `git diff main...HEAD` na gałęzi) — przeczytaj CAŁY diff, nie tylko listę plików.
2. Dla każdego pliku: czy należy do zadania (żadnych refaktorów „przy okazji”), czy nie zostały logi debugowe,
   zakomentowany kod, TODO, pliki tymczasowe, `AGENTS.md`, `.env.development.local`, atrapy w `.data/`.
3. Sekrety: żadnych kluczy, tokenów, haseł ani treści `.env.local` w diffie (szukaj `sk-ant`, `token`, `secret`,
   `password`, `UPSTASH`). Wartości nigdy nie wypisuj.
4. Zasady domu (`CLAUDE.md`, sekcja 4) — przy każdej dotkniętej ścieżce sprawdź, które dotyczą i czy są spełnione:
   odczyt po zapisie do Allegro i „niepotwierdzone” zamiast „ok”; `dryRun !== false`; 5xx / brak odpowiedzi =
   stan nieznany; pułap + `too_many_offers` + budżet czasu; kopia przed zmianą; brak cichego kasowania danych;
   Allegro tylko przez `lib/allegro.ts`, funkcje chronione bez zgody nietknięte; bramka kosztu, biała lista
   modeli i fale przy Anthropic; zakaz NIVEA; `cache: "no-store"` w serwerowym GET; nowa trasa bez wyjątku w `proxy.ts`.
5. UI (gdy zmienione): teksty neutralne rodzajowo, zero emoji (ikony `lucide-react`), zasady sekcji 7.

## Punkt 2 — testy automatyczne
1. `npm test` → musi skończyć się „WSZYSTKIE TESTY PRZESZŁY”. Każdy błąd czytaj do końca.
2. Nowa albo zmieniona czysta logika ma testy (moduł w `tests/tsconfig.json` / `tests/tsconfig.server.json`,
   plik testów na liście w `scripts/run-tests.mjs`).
3. Sprawdź, że nowy test umie upaść: zrób kopię pliku w scratchpadzie, chwilowo cofnij kluczową linię poprawki
   i zobacz czerwony wynik, potem przywróć z kopii (nie gołe `git stash` — stos jest wspólny z innymi sesjami).
   Test, który nie umie upaść, nic nie dowodzi. Po przywróceniu `npm test` jeszcze raz i `git diff` = jak przed próbą.

## Punkt 3 — typy i lint
1. `npx tsc --noEmit` → zero błędów.
2. `npm run lint` → zero błędów i zero NOWYCH ostrzeżeń (porównaj z `main`, jeśli jakieś są).

## Punkt 4 — build produkcyjny
1. Nic nie działa na porcie 3000 (`netstat -ano | grep ":3000 .*LISTEN"`) — NIGDY nie buduj przy `next dev`.
2. W worktree bez własnego `node_modules` najpierw `npm ci` (inaczej `prebuild` nie znajdzie ORT).
3. `rm -rf .next && npm run build` → prebuild ORT, `Compiled successfully`, brak błędów i ostrzeżeń o trasach.
4. Po buildzie `rm -rf .next` przed jakimkolwiek `next dev` (inaczej Turbopack wywraca się na fontach).

## Punkt 5 — test w przeglądarce, w izolacji (każda zmiana widoczna w aplikacji)
1. Przeczytaj `docs/TESTY_UI.md` i zrób izolację dokładnie według niego (puste `UPSTASH_*`, sandbox, atrapa konta).
   Nigdy żywe konta ani żywe oferty.
2. Przejdź ścieżkę użytkownika od początku do końca dokładnie tak, jak zrobi to zespół: ten sam przycisk, dialog,
   tryb próbny, potem zapis na atrapie. Sprawdź wynik na ekranie i to, co poszło do `/api/*`.
3. Przypadki brzegowe: błąd serwera, pusty wynik, odmowa (`too_many_offers`), stan nieznany, anulowanie dialogu,
   powtórne kliknięcie, F5 w trakcie (stan sesji).
4. Szerokość 375 px (bez poziomego przewijania), konsola przeglądarki i logi serwera bez błędów.
5. Gotowe testy, jeśli dotyczą: `scripts/dedup/ui-test.js`, `scripts/ean-photos/run-ui-test.sh`,
   `scripts/thumbnails/ui-mock.js`.
6. Sprzątanie i sprawdzenie: brak `.env.development.local` i `AGENTS.md`, `.data/` = `settings.json`, port 3000 wolny.

## Punkt 6 — regresja
1. Dla każdej zmienionej funkcji, typu i trasy: `grep` wszystkich wywołań w `app`, `components`, `lib`, `scripts`.
2. Każde inne miejsce, które z nich korzysta (inne zakładki, „Cofnij”, historia, cron), sprawdź testem albo w UI.
3. Zmiana formatu danych w magazynie (Redis / `.data/`): czy stare zapisy (historia, kopie) nadal się czytają.

## Punkt 7 — przed poleceniem wdrożenia
1. Zmiana widoczna dla zespołu → wpis NA GÓRZE `config/changelog.ts` (zasada domu 10).
2. Commit (autor i stopka z `CLAUDE.md`), `git status` czysty.
3. Raport dla użytkownika, krótko:
   - tabela punktów 0–6: punkt → polecenie / czynność → wynik (cytat z wyjścia, np. „WSZYSTKIE TESTY PRZESZŁY”);
   - czego NIE dało się sprawdzić i dlaczego (zwykle: zachowanie żywego Allegro) — wprost, bez łagodzenia;
   - ryzyko i plan powrotu (obecny `dpl_` produkcji z `CLAUDE.md`, sekcja 2).
4. Wdrożenie tylko za zgodą użytkownika na TO wdrożenie (słowo „wdrażaj” w prośbie też jest zgodą, ale bramka
   i tak musi być cała zielona).

## Punkt 8 — wdrożenie i potwierdzenie
1. Dokładnie według „Przepis B” w `docs/WDROZENIA.md` (przeczytaj go przed wdrożeniem).
2. Potwierdzenie WYŁĄCZNIE: logi builda (`vercel inspect <url> --logs`), alias = ten sam `dpl_`,
   `curl` `/` → 307 i `/login` → 200. Dopiero wtedy „wdrożone”.
3. Dokumentacja (w skarbcu): wiersz w `docs/WDROZENIA.md`, `Stan.md`, `docs/DZIENNIK.md`, dzień w `ClaudeVault\Dziennik\` —
   każdy wpis z polami „Wynika z” i „Skutki” (linki do przyczyny i do `dpl_`; zasady: `ClaudeVault\Łańcuch wiedzy.md`).
   Na koniec `node "C:\Users\Oskar\Documents\ClaudeVault\_narzedzia\skarbiec.mjs" --napraw` → musi wypisać „OK”.
4. Po pierwszym realnym przebiegu użytkownika: logi od razu i porównanie z kryteriami z punktu 0.

## Gdy czegoś nie da się wykonać
Brak narzędzia, zablokowany port, brak `node_modules`, test wymagający żywego konta — NIE pomijaj po cichu i NIE
wdrażaj. Napisz użytkownikowi, którego punktu brakuje, dlaczego i co proponujesz (A/B/C z rekomendacją).
