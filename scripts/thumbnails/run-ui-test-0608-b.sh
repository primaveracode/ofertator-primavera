#!/usr/bin/env bash
# Test UI pakietu B audytu 06/08 (07.12.2026, zakładka 08) w izolacji, jednym poleceniem: atrapa Allegro
# (scripts/thumbnails/ui-mock.js) + `npm run dev` z odciętym Upstash/Anthropic + atrapa konta + Playwright
# (scripts/thumbnails/ui-test-0608-b.js) + sprzątanie z docs/TESTY_UI.md (także po błędzie).
# Wzór: scripts/audit/run-ui-test-a2.sh.
#
# Użycie (Git Bash, z katalogu repo albo worktree):
#   bash scripts/thumbnails/run-ui-test-0608-b.sh <katalog-wyników> <ścieżka do node_modules/playwright-core>
#   UI_TEST=scripts/thumbnails/ui-test-manual-approval.js — inny test 08 na tej samej atrapie (09.12.2026)
# Zdjęcia ofert-atrap to publiczne pliki z a.allegroimg.com (potrzebny internet). Model jest podstawiony w przeglądarce.
set -u
SCR="$1"; PW="$2"
PORT="${UI_PORT:-3000}"; export UI_PORT="$PORT"
cd "$(dirname "$0")/../.." || exit 1
export PATH="$PATH:$APPDATA/npm"
mkdir -p "$SCR"

if [ -e .env.development.local ] || [ -e AGENTS.md ]; then
  echo "STOP: są już pliki izolacji (.env.development.local / AGENTS.md) — nie nadpisuję"; exit 1
fi
if [ -e .data/allegro-accounts.json ]; then echo "STOP: .data/allegro-accounts.json istnieje — nie nadpisuję"; exit 1; fi
if netstat -ano | grep -q ":$PORT .*LISTEN"; then echo "STOP: port $PORT zajęty"; exit 1; fi
DATA_EXISTED=$([ -e .data ] && echo 1 || echo 0)

killtree() { [ -n "${1:-}" ] && [ -e "/proc/$1/winpid" ] && taskkill //PID "$(cat "/proc/$1/winpid")" //T //F >/dev/null 2>&1; }
ROOTWIN="$(cygpath -w "$PWD")"
nodecount() {
  powershell -NoProfile -Command "\$r='$ROOTWIN'; @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\') -or \$c.Contains('ui-mock.js')) }).Count"
}
killrest() {
  powershell -NoProfile -Command "\$r='$ROOTWIN'; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\')) } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" >/dev/null 2>&1
}
cleanup() {
  killtree "${DEV_PID:-}"
  killtree "${MOCK_PID:-}"
  killrest
  rm -f .env.development.local AGENTS.md .data/allegro-accounts.json
  rm -f .data/login-fail.* .data/thumb-cls.* .data/allegro-category.* .data/ean-* .data/image-backup* 2>/dev/null
  [ "$DATA_EXISTED" = 0 ] && rm -rf .data
  echo "--- sprzątanie: env=$([ -e .env.development.local ] && echo JEST || echo brak) agents=$([ -e AGENTS.md ] && echo JEST || echo brak) .data=$(ls .data 2>/dev/null | tr '\n' ' ') port$PORT=$(netstat -ano | grep -c ":$PORT .*LISTEN") node_z_tego_katalogu=$(nodecount)"
}
trap cleanup EXIT

node scripts/thumbnails/ui-mock.js > "$SCR/mock.out" 2>&1 &
MOCK_PID=$!
for i in $(seq 1 30); do grep -q "ATRAPA" "$SCR/mock.out" && break; sleep 1; done
MOCK="$(grep -o 'http://127.0.0.1:[0-9]*' "$SCR/mock.out" | head -1)"
[ -n "$MOCK" ] || { echo "STOP: atrapa Allegro nie wstała"; cat "$SCR/mock.out"; exit 1; }
echo "atrapa: $MOCK"

cat > .env.development.local <<EOF
APP_PASSWORD=
ALLEGRO_ENV=sandbox
ALLEGRO_CLIENT_ID=atrapa
ALLEGRO_CLIENT_SECRET=atrapa
ALLEGRO_REDIRECT_URI=http://localhost:$PORT/api/allegro/callback
ALLEGRO_API_BASE_OVERRIDE=$MOCK
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
ANTHROPIC_API_KEY=
EOF
mkdir -p .data
printf '%s' '{"accounts":[{"id":"atrapa","label":"ATRAPA","env":"sandbox","accessToken":"x","refreshToken":"x","expiresAt":99999999999999}],"activeId":"atrapa"}' > .data/allegro-accounts.json

rm -rf .next
npm run dev -- -p "$PORT" > "$SCR/dev.out" 2>&1 &
DEV_PID=$!
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-connrefused --max-time 180 http://localhost:$PORT/login
curl -s -o /dev/null --max-time 180 http://localhost:$PORT/
echo "dev: /login $(curl -s -o /dev/null -w '%{http_code}' http://localhost:$PORT/login)"
grep -aq "localhost:$PORT" "$SCR/dev.out" || { echo "STOP: serwer dev nie wstał na porcie $PORT"; grep -a "Local\|⨯" "$SCR/dev.out"; exit 1; }

RC=0
PLAYWRIGHT_CORE="$PW" OUT_DIR="$SCR" node "${UI_TEST:-scripts/thumbnails/ui-test-0608-b.js}" || RC=1
echo "--- błędy serwera dev:"
grep -aiE "⨯|unhandled" "$SCR/dev.out" | head -10
exit $RC
