#!/usr/bin/env bash
# Test UI poprawek z audytu 10.11 (pakiet A etap A2 + pakiety B i C) w izolacji, jednym poleceniem: `npm run dev` z odciętym
# Upstash/Allegro/Anthropic + atrapa konta + Playwright (scripts/dedup/ui-test.js, scripts/audit/ui-test-a2.js, ui-test-b.js, ui-test-c.js)
# + sprzątanie z docs/TESTY_UI.md (także po błędzie). Wzór: scripts/ean-photos/run-ui-test.sh.
#
# Użycie (Git Bash, z katalogu repo albo worktree):
#   bash scripts/audit/run-ui-test-a2.sh <katalog-wyników> <ścieżka do node_modules/playwright-core>
# Kod wyjścia ≠ 0, gdy którykolwiek test nie przeszedł. NIE uruchamiaj przy działającym `next dev` ani w trakcie builda.
set -u
SCR="$1"; PW="$2"
# UI_PORT (domyślnie 3000) — gdy 3000 zajmuje serwer innej sesji, test idzie na innym porcie (03.12.2026).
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
  powershell -NoProfile -Command "\$r='$ROOTWIN'; @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\')) }).Count"
}
killrest() {
  powershell -NoProfile -Command "\$r='$ROOTWIN'; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\')) } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" >/dev/null 2>&1
}
cleanup() {
  killtree "${DEV_PID:-}"
  killrest
  rm -f .env.development.local AGENTS.md .data/allegro-accounts.json
  rm -f .data/login-fail.* .data/dup-watch* .data/ean-* 2>/dev/null
  [ "$DATA_EXISTED" = 0 ] && rm -rf .data
  echo "--- sprzątanie: env=$([ -e .env.development.local ] && echo JEST || echo brak) agents=$([ -e AGENTS.md ] && echo JEST || echo brak) .data=$(ls .data 2>/dev/null | tr '\n' ' ') port$PORT=$(netstat -ano | grep -c ":$PORT .*LISTEN") node_z_tego_katalogu=$(nodecount)"
}
trap cleanup EXIT

cat > .env.development.local <<EOF
APP_PASSWORD=
ALLEGRO_ENV=sandbox
ALLEGRO_CLIENT_ID=atrapa
ALLEGRO_CLIENT_SECRET=atrapa
ALLEGRO_REDIRECT_URI=http://localhost:$PORT/api/allegro/callback
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
ANTHROPIC_API_KEY=
EOF
mkdir -p .data
printf '%s' '{"accounts":[{"id":"atrapa","label":"ATRAPA","env":"sandbox","accessToken":"x","refreshToken":"x","expiresAt":99999999999999}],"activeId":"atrapa"}' > .data/allegro-accounts.json

# `.next` po `npm run build` psuje `next dev` (Turbopack, 09.11).
rm -rf .next
npm run dev -- -p "$PORT" > "$SCR/dev.out" 2>&1 &
DEV_PID=$!
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-connrefused --max-time 180 http://localhost:$PORT/login
curl -s -o /dev/null --max-time 180 http://localhost:$PORT/
echo "dev: /login $(curl -s -o /dev/null -w '%{http_code}' http://localhost:$PORT/login)"
grep -aq "localhost:$PORT" "$SCR/dev.out" || { echo "STOP: serwer dev nie wstał na porcie $PORT"; grep -a "Local\|⨯" "$SCR/dev.out"; exit 1; }

RC=0
# UI_ONLY=dedup uruchamia tylko test Duplikatów (scripts/dedup/ui-test.js).
# UI_ONLY=ui-test-c.js uruchamia tylko wskazany plik z scripts/audit (szybkie powtórzenie jednego pakietu, bez Duplikatów).
for T in ui-test-a2.js ui-test-b.js ui-test-c.js ui-test-e.js; do
  if [ -n "${UI_ONLY:-}" ] && [ "$UI_ONLY" != "$T" ]; then continue; fi
  echo "=== scripts/audit/$T"
  PLAYWRIGHT_CORE="$PW" node "scripts/audit/$T" || RC=1
done
# SKIP_DEDUP=1 pomija test Duplikatów (ok. 3 min) — do szybkiego powtórzenia samego testu 05/04.
if { [ -z "${SKIP_DEDUP:-}" ] && [ -z "${UI_ONLY:-}" ]; } || [ "${UI_ONLY:-}" = "dedup" ]; then
  echo "=== scripts/dedup/ui-test.js"
  PLAYWRIGHT_CORE="$PW" OUT_DIR="$SCR" node scripts/dedup/ui-test.js || RC=1
fi
# Weryfikacja AI dubli (03.12.2026) — przy pełnym przebiegu, UI_ONLY=dedup i UI_ONLY=dedup-verify (sam ten test).
if { [ -z "${SKIP_DEDUP:-}" ] && [ -z "${UI_ONLY:-}" ]; } || [ "${UI_ONLY:-}" = "dedup" ] || [ "${UI_ONLY:-}" = "dedup-verify" ]; then
  echo "=== scripts/dedup/ui-test-verify.js"
  PLAYWRIGHT_CORE="$PW" OUT_DIR="$SCR" node scripts/dedup/ui-test-verify.js || RC=1
fi
echo "--- błędy serwera dev:"
grep -aiE "⨯|unhandled" "$SCR/dev.out" | head -10
exit $RC
