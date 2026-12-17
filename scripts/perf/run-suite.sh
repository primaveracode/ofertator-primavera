#!/usr/bin/env bash
# Pomiar w izolacji w JEDNYM poleceniu (atrapa + serwer produkcyjny + pomiar + sprzątanie procesów).
#   bash scripts/perf/run-suite.sh "--label base --profile weak --tool dup --size 5000" ["--label … kolejny"]
# Wymaga: `npm run build` z .env.production.local (README), PLAYWRIGHT_CORE, obrazy gen-images.js.
# Zadania w tle giną po ~10 min — jedno wywołanie = tyle pomiarów, ile się zmieści.
set -u
cd "$(dirname "$0")/../.."
[ -f .env.production.local ] || { echo "brak .env.production.local (izolacja)"; exit 1; }
grep -q '^UPSTASH_REDIS_REST_URL=$' .env.production.local || { echo "UPSTASH nie jest pusty — przerywam"; exit 1; }
if netstat -ano | grep -qE ":(3000|4479) .*LISTEN"; then echo "port 3000 albo 4479 zajęty"; exit 1; fi

node scripts/perf/perf-mock.js > /dev/null 2>&1 &
MOCK_PID=$!
npx next start -p 3000 > /dev/null 2>&1 &
APP_PID=$!
cleanup() {
  for p in $APP_PID $MOCK_PID; do
    w=$(cat /proc/$p/winpid 2>/dev/null)
    [ -n "$w" ] && taskkill //PID "$w" //T //F > /dev/null 2>&1
    kill "$p" 2>/dev/null
  done
}
trap cleanup EXIT
for i in $(seq 1 60); do
  curl -s -o /dev/null http://127.0.0.1:4479/__stats && curl -s -o /dev/null http://localhost:3000/login && break
  sleep 1
done
for args in "$@"; do
  case "$args" in
    --queue*) node scripts/perf/queue.js ${args#--queue } ;;   # --queue <plik> [budżet-s]
    *) node scripts/perf/suite.js $args ;;                     # shellcheck disable=SC2086
  esac
done
