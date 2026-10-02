# Pomiary wydajności

Narzędzia do pomiaru „Duplikatów” i pozostałych zakładek (raport: `docs/PERFORMANCE_AUDIT.md`).
Nie są częścią aplikacji ani buildu.

## Przygotowanie (raz)

`playwright-core` NIE jest zależnością projektu — instaluj obok, np. w katalogu tymczasowym,
i wskaż go zmienną `PLAYWRIGHT_CORE` (albo `npm i --no-save playwright-core` w repo).
Przeglądarka: lokalny Chrome (`CHROME_PATH`, domyślnie `C:/Program Files/Google/Chrome/Application/chrome.exe`).

```bash
node scripts/perf/gen-images.js          # testowe JPEG-i: oryginał 1600 px i warianty sNNN
```

## Izolacja od produkcji (obowiązkowa)

1. Tymczasowy `.env.production.local`: `APP_PASSWORD=`, `ALLEGRO_ENV=sandbox`,
   `ALLEGRO_API_BASE_OVERRIDE=http://127.0.0.1:4479`, PUSTE `UPSTASH_*` i `ANTHROPIC_API_KEY`,
   dowolne `ALLEGRO_CLIENT_ID/SECRET/REDIRECT_URI`.
2. `npm run build`, potem serwer produkcyjny (`next start`, port 3000).
3. `node scripts/perf/perf-mock.js` — atrapa Allegro (opóźnienie `LAT`, domyślnie 40 ms).
4. **Po pomiarach usuń** `.env.production.local` i `.data/allegro-accounts.json`
   (skrypt nadpisuje ten plik atrapą konta z nowym tokenem przed każdym przebiegiem).

## Pomiar

```bash
node scripts/perf/perf-run.js <etykieta> 100,1000,5000 --others   # wynik: scripts/perf/results/<etykieta>.json
node scripts/perf/trace-run.js 5000                               # rozkład pracy głównego wątku
npx tsc -p tests/tsconfig.server.json && node scripts/perf/bench-detect.js   # sama logika raportu w Node
```

Dane: `tests/helpers/dedup-perf-data.js` (deterministyczne — te same co w teście regresji
`tests/dedup-regression.test.js`).
