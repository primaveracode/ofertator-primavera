#!/usr/bin/env bash
# Test UI zakładki 03 „Wyłączanie ofert” (audyt 10.12.2026, T4) w izolacji, jednym poleceniem: atrapa Allegro
# (scripts/audit/ui-mock-03.js) + `npm run dev` z odciętym Upstash/Anthropic + Playwright (scripts/audit/ui-test-03.js)
# + sprzątanie z docs/TESTY_UI.md (także po błędzie). Wzór: scripts/ean-photos/run-ui-test.sh.
#
# Użycie (Git Bash, z katalogu repo albo worktree):
#   bash scripts/audit/run-ui-test-03.sh <katalog-wyników> <ścieżka do node_modules/playwright-core>
# UI_PORT (domyślnie 3000) — gdy port zajmuje serwer innej sesji (nie zabijaj go).
# Kod wyjścia = wynik testu. NIE uruchamiaj przy działającym `next dev` ani w trakcie `npm run build`.
set -u
SCR="$1"; PW="$2"
PORT="${UI_PORT:-3000}"; export UI_PORT="$PORT"
cd "$(dirname "$0")/../.." || exit 1
export PATH="$PATH:$APPDATA/npm"
mkdir -p "$SCR"
if [ -e .env.development.local ] || [ -e AGENTS.md ]; then
  echo "STOP: są już pliki izolacji (.env.development.local / AGENTS.md) — nie nadpisuję"; exit 1
fi
if [ -e .data ]; then echo "STOP: katalog .data istnieje — test potrzebuje czystego magazynu, nie nadpisuję"; exit 1; fi
if netstat -ano | grep -q ":$PORT .*LISTEN"; then echo "STOP: port $PORT zajęty"; exit 1; fi

# Drzewo procesów po PID-zie Windows: zabicie samego procesu z portu NIE wystarcza — rodzic `next dev`
# stawia serwer ponownie (09.11).
killtree() { [ -n "${1:-}" ] && [ -e "/proc/$1/winpid" ] && taskkill //PID "$(cat "/proc/$1/winpid")" //T //F >/dev/null 2>&1; }
ROOTWIN="$(cygpath -w "$PWD")"
nodecount() {
  powershell -NoProfile -Command "\$r='$ROOTWIN'; @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\') -or \$c.Contains('audit/ui-mock-03.js')) }).Count"
}
killrest() {
  powershell -NoProfile -Command "\$r='$ROOTWIN'; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\') -or \$c.Contains('audit/ui-mock-03.js')) } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" >/dev/null 2>&1
}
cleanup() {
  killtree "${DEV_PID:-}"
  killtree "${MOCK_PID:-}"
  killrest
  rm -f .env.development.local AGENTS.md
  rm -rf .data
  echo "--- sprzątanie: env=$([ -e .env.development.local ] && echo JEST || echo brak) agents=$([ -e AGENTS.md ] && echo JEST || echo brak) .data=$([ -e .data ] && echo JEST || echo brak) port$PORT=$(netstat -ano | grep -c ":$PORT .*LISTEN") node_z_tego_katalogu=$(nodecount)"
}
trap cleanup EXIT

export MOCK_CALLS_FILE="$SCR/mock-calls-03.json"
rm -f "$MOCK_CALLS_FILE"
node scripts/audit/ui-mock-03.js --write-accounts > "$SCR/mock-03.out" 2>&1 &
MOCK_PID=$!
for _ in $(seq 1 50); do grep -q "^ATRAPA" "$SCR/mock-03.out" 2>/dev/null && break; node -e "setTimeout(()=>{},200)"; done
ORIGIN=$(grep "^ATRAPA" "$SCR/mock-03.out" | awk '{print $2}')
[ -z "$ORIGIN" ] && { echo "atrapa nie wystartowała"; cat "$SCR/mock-03.out"; exit 1; }
echo "atrapa: $ORIGIN"
cat > .env.development.local <<EOF
APP_PASSWORD=
ALLEGRO_ENV=sandbox
ALLEGRO_CLIENT_ID=atrapa
ALLEGRO_CLIENT_SECRET=atrapa
ALLEGRO_REDIRECT_URI=http://localhost:$PORT/api/allegro/callback
ALLEGRO_API_BASE_OVERRIDE=$ORIGIN
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
ANTHROPIC_API_KEY=
EOF
# `.next` po `npm run build` psuje `next dev` (Turbopack, 09.11).
rm -rf .next
npm run dev -- -p "$PORT" > "$SCR/dev-03.out" 2>&1 &
DEV_PID=$!
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-connrefused --max-time 180 "http://localhost:$PORT/login"
curl -s -o /dev/null --max-time 180 "http://localhost:$PORT/"
echo "dev: /login $(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/login")"
grep -aq "localhost:$PORT" "$SCR/dev-03.out" || { echo "STOP: serwer dev nie wstał na porcie $PORT"; grep -a "Local\|⨯" "$SCR/dev-03.out"; exit 1; }
PLAYWRIGHT_CORE="$PW" OUT_DIR="$SCR" APP_URL="http://localhost:$PORT" node scripts/audit/ui-test-03.js
RC=$?
echo "--- błędy serwera dev:"
grep -aiE "⨯|unhandled" "$SCR/dev-03.out" | head -15
exit $RC
