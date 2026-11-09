# Test interfejsu w izolacji od produkcji

Przeniesione z `CLAUDE.md` (sekcje 8 i 10) i z pamięci agenta 29.10, uzupełnione o pułapki z testu Duplikatów
(D-29). Czytaj przed każdym `next dev` / testem w przeglądarce.

## Izolacja (obowiązkowa)
1. Sprawdź `.env.local`: wypełnione `UPSTASH_*` = dev na produkcyjnych kontach (same nazwy, bez wartości).
2. Tymczasowy `.env.development.local`:
   ```
   APP_PASSWORD=
   ALLEGRO_ENV=sandbox
   ALLEGRO_CLIENT_ID=atrapa
   ALLEGRO_CLIENT_SECRET=atrapa
   ALLEGRO_REDIRECT_URI=http://localhost:3000/api/allegro/callback
   UPSTASH_REDIS_REST_URL=
   UPSTASH_REDIS_REST_TOKEN=
   ANTHROPIC_API_KEY=
   ```
   Puste Upstash przełącza `lib/storage.ts` na pliki w `.data/` (produkcja fizycznie odcięta); sandbox to druga
   bariera (konta produkcyjne mają `env: "production"`). Bez atrapy `ALLEGRO_CLIENT_*` status ma
   `configured: false` i zakładki pokazują tylko „wymaga połączenia z Allegro” (`lib/allegro.ts`, `getAllegroConfig`).
3. Atrapa konta w `.data/allegro-accounts.json`:
   `{"accounts":[{"id":"atrapa","label":"ATRAPA","env":"sandbox","accessToken":"x","refreshToken":"x","expiresAt":99999999999999}],"activeId":"atrapa"}`
   Odblokowuje przyciski (React ignoruje klik w przycisk `disabled` — `btn.disabled = false` nic nie da);
   prawdziwe żądania do Allegro zwrócą `invalid_token`.
4. Odpowiedzi tras `/api/*` podstawiaj atrapą: w Playwright `page.route(...)`, w panelu podglądu nadpisaniem
   `window.fetch`, które obsługuje `input` typu `URL` (`input instanceof URL ? input.href : …` — Next przy
   odświeżeniu na gorąco woła `fetch(new URL(…))`; bez tego strona się przeładowuje i atrapa znika).

## Sprzątanie (zawsze)
- Usuń `.env.development.local` i atrapy (`.data/` = `settings.json`).
- Zatrzymaj serwer i sprawdź, że port 3000 jest wolny (`netstat -ano | grep ":3000 .*LISTEN"`). Zatrzymanie zadania
  w tle zostawia proces `node` → `taskkill //PID <pid> //T //F`. PID z portu 3000 to tylko dziecko: rodzic `next dev`
  postawi serwer ponownie (09.11; nowy `next dev` wypisze „Another next dev server is already running”). Zabijaj
  drzewo od procesu startowego (`/proc/$!/winpid` w Git Bash) i sprawdź `Get-CimInstance Win32_Process` po wierszu poleceń.
- `next dev` dopisuje w repo `AGENTS.md` (reguły Next dla agentów) — usuń przed commitem.
- NIGDY nie buduj przy działającym `next dev` (psuje `.next`). I odwrotnie: `.next` po `npm run build` wywraca `next dev`
  na fontach (Turbopack: „next/font/google queries have exactly one entry”, 09.11) — `rm -rf .next` przed `next dev`.
- Worktree (`.claude/worktrees/…`) bez własnego `node_modules`: testy i `tsc` działają (Node sięga do repo nadrzędnego),
  ale `prebuild` nie znajdzie ORT — przed buildem `npm ci` w worktree.

## Playwright (bez panelu podglądu)
- `playwright-core` NIE jest zależnością projektu: instaluj poza repo (`npm i --no-save playwright-core` w katalogu
  tymczasowym), przeglądarka = lokalny Chrome (`C:/Program Files/Google/Chrome/Application/chrome.exe`).
- Gotowy test Duplikatów: `scripts/dedup/ui-test.js` (sposób uruchomienia w nagłówku pliku).
- Gotowy test 09 (pełny serwer na atrapie Allegro, z izolacją i sprzątaniem w jednym poleceniu):
  `bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <katalog>/node_modules/playwright-core`.
- Klikaj dopiero po `waitUntil: "networkidle"` — wcześniej React nie jest podpięty i klik w zakładkę nic nie robi.
- Przy 375 px nawigacja jest zwinięta: przejdź do zakładki na szerokim oknie, potem `setViewportSize({ width: 375 })`.
- Sprawdzaj tekst strony i liczby (`innerText`, `scrollWidth`), zrzut tylko gdy oceniasz wygląd — obraz kosztuje
  dużo kontekstu.

## Panel podglądu (gdy jest dostępny)
- Zamiast zrzutów `read_page`, `get_page_text`, `javascript_tool` (kod w IIFE); pełny zrzut i klik po współrzędnych
  zawodzą (panel nie kompozytuje klatek), `computer{action:"zoom", region}` działa.
- Pierwsze wejście kompiluje się ~10 s; zamknięty dialog Radix zostaje w DOM (`[data-state=open]`); `innerText`
  oddaje wersaliki z CSS.
- Geometrię, stan i kontrast sprawdzaj liczbowo (`getBoundingClientRect`, `getComputedStyle`, WCAG z alfą
  złożoną w górę drzewa) — nie na oko. Tak znaleziono 4 błędy kontrastu motywu jasnego (najgorszy 1,93:1).

## Edycja plików skryptem (Windows)
- Dłuższe podmiany: skrypt `node` zapisany narzędziem Write, z asercją „wzorzec występuje” przed każdą podmianą
  (nietrafiona podmiana nie przejdzie po cichu); normalizuj `\r\n` i zapisuj z powrotem w tym samym EOL.
