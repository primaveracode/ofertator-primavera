#!/usr/bin/env bash
# Test UI zakładki 09 w izolacji, jednym poleceniem: atrapa Allegro (ui-mock.js) + `npm run dev` + Playwright
# (ui-test.js) + sprzątanie z docs/TESTY_UI.md (także po błędzie). Zadania w tle giną po ~10 min, więc wszystko
# w jednym przebiegu. Repo bez `.env.local` albo z nim — `.env.development.local` i tak odcina Upstash i Allegro.
#
# Użycie (Git Bash, z katalogu repo albo worktree):
#   bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <ścieżka do node_modules/playwright-core> [plik testu] [argumenty atrapy]
# Domyślnie `ui-test.js`. „Wybrane zdjęcia” (03.12): `ui-test-picked.js`; wydajność: `ui-test-picked.js --many=150`.
# Kod wyjścia = wynik testu. NIE uruchamiaj przy działającym `next dev` ani w trakcie `npm run build`.
set -u
SCR="$1"; PW="$2"; TEST="${3:-ui-test.js}"; MOCK_ARGS="${4:-}"
# UI_PORT (domyślnie 3000) — gdy port zajmuje serwer innej sesji (nie zabijaj go; 21.12.2026).
PORT="${UI_PORT:-3000}"
cd "$(dirname "$0")/../.." || exit 1
export PATH="$PATH:$APPDATA/npm"
mkdir -p "$SCR"

if [ -e .env.development.local ] || [ -e .env.production.local ] || [ -e AGENTS.md ]; then
  echo "STOP: są już pliki izolacji (.env.development.local / .env.production.local / AGENTS.md) — nie nadpisuję"; exit 1
fi
# PROD=1: zamiast `next dev` czysty build + `next start` (pomiar wydajności jak u zespołu; React w trybie dev
# jest wielokrotnie wolniejszy). Ta sama izolacja — `.env.production.local` = kopia `.env.development.local`.
PROD="${PROD:-0}"
if [ -e .data/allegro-accounts.json ]; then echo "STOP: .data/allegro-accounts.json istnieje — nie nadpisuję"; exit 1; fi
if netstat -ano | grep -q ":$PORT .*LISTEN"; then echo "STOP: port $PORT zajęty"; exit 1; fi
DATA_EXISTED=$([ -e .data ] && echo 1 || echo 0)

# Drzewo procesów po PID-zie Windows: zabicie samego procesu z portu 3000 NIE wystarcza — rodzic `next dev`
# stawia serwer ponownie (09.11).
killtree() { [ -n "${1:-}" ] && [ -e "/proc/$1/winpid" ] && taskkill //PID "$(cat "/proc/$1/winpid")" //T //F >/dev/null 2>&1; }
# Druga bariera: procesy `node` TEGO katalogu (Next z jego node_modules/.next) i tej atrapy — po wierszu poleceń.
ROOTWIN="$(cygpath -w "$PWD")"
killrest() {
  powershell -NoProfile -Command "\$r='$ROOTWIN'; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\') -or \$c.Contains('ean-photos/ui-mock.js')) } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" >/dev/null 2>&1
}
cleanup() {
  killtree "${DEV_PID:-}"
  killtree "${MOCK_PID:-}"
  killrest
  rm -f .env.development.local .env.production.local AGENTS.md .data/allegro-accounts.json
  [ "$PROD" = 1 ] && rm -rf .next
  rm -f .data/ean-* .data/image-backup.* .data/description-backup.* 2>/dev/null
  [ "$DATA_EXISTED" = 0 ] && rm -rf .data
  echo "--- sprzątanie: env=$([ -e .env.development.local ] && echo JEST || echo brak) agents=$([ -e AGENTS.md ] && echo JEST || echo brak) .data=$(ls .data 2>/dev/null | tr '\n' ' ') port$PORT=$(netstat -ano | grep -c ":$PORT .*LISTEN") node_z_tego_katalogu=$(powershell -NoProfile -Command "\$r='$ROOTWIN'; @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\') -or \$c.Contains('ean-photos/ui-mock.js')) }).Count")"
}
trap cleanup EXIT

# shellcheck disable=SC2086
node scripts/ean-photos/ui-mock.js --write-accounts $MOCK_ARGS > "$SCR/mock.out" 2>&1 &
MOCK_PID=$!
for _ in $(seq 1 50); do grep -q "^ATRAPA" "$SCR/mock.out" 2>/dev/null && break; node -e "setTimeout(()=>{},200)"; done
ORIGIN=$(grep "^ATRAPA" "$SCR/mock.out" | awk '{print $2}')
[ -z "$ORIGIN" ] && { echo "atrapa nie wystartowała"; cat "$SCR/mock.out"; exit 1; }
echo "atrapa: $ORIGIN"

# APP_AUTH_DISABLED=1: `next start` (PROD=1) to build produkcyjny — bez hasła bramka odmawia 503 (S3, 10.12.2026).
cat > .env.development.local <<EOF
APP_PASSWORD=
APP_AUTH_DISABLED=1
ALLEGRO_ENV=sandbox
ALLEGRO_CLIENT_ID=atrapa
ALLEGRO_CLIENT_SECRET=atrapa
ALLEGRO_REDIRECT_URI=http://localhost:$PORT/api/allegro/callback
ALLEGRO_API_BASE_OVERRIDE=$ORIGIN
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
ANTHROPIC_API_KEY=
EOF

# `.next` po `npm run build` psuje `next dev` (Turbopack: „next/font/google queries have exactly one entry”, 09.11).
rm -rf .next
if [ "$PROD" = 1 ]; then
  cp .env.development.local .env.production.local
  npm run build > "$SCR/build.out" 2>&1 || { echo "STOP: build nie przeszedł"; tail -20 "$SCR/build.out"; exit 1; }
  npx next start -p "$PORT" > "$SCR/dev.out" 2>&1 &
else
  npm run dev -- -p "$PORT" > "$SCR/dev.out" 2>&1 &
fi
DEV_PID=$!
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-connrefused --max-time 180 "http://localhost:$PORT/login"
curl -s -o /dev/null --max-time 180 "http://localhost:$PORT/"
echo "dev: /login $(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/login")"
grep -aq "localhost:$PORT" "$SCR/dev.out" || { echo "STOP: serwer dev nie wstał na porcie $PORT"; grep -a "Local\|⨯" "$SCR/dev.out"; exit 1; }

ATRAPA="$ORIGIN" APP_URL="http://localhost:$PORT" PLAYWRIGHT_CORE="$PW" OUT_DIR="$SCR" MOCK_ARGS="$MOCK_ARGS" node "scripts/ean-photos/$TEST"
RC=$?
echo "--- błędy serwera dev:"
grep -aiE "⨯|unhandled|error" "$SCR/dev.out" | grep -av "galeria po zapisie" | head -15
exit $RC
