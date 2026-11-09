#!/usr/bin/env bash
# Test UI zakładki 09 w izolacji, jednym poleceniem: atrapa Allegro (ui-mock.js) + `npm run dev` + Playwright
# (ui-test.js) + sprzątanie z docs/TESTY_UI.md (także po błędzie). Zadania w tle giną po ~10 min, więc wszystko
# w jednym przebiegu. Repo bez `.env.local` albo z nim — `.env.development.local` i tak odcina Upstash i Allegro.
#
# Użycie (Git Bash, z katalogu repo albo worktree):
#   bash scripts/ean-photos/run-ui-test.sh <katalog-wyników> <ścieżka do node_modules/playwright-core>
# Kod wyjścia = wynik testu. NIE uruchamiaj przy działającym `next dev` ani w trakcie `npm run build`.
set -u
SCR="$1"; PW="$2"
cd "$(dirname "$0")/../.." || exit 1
export PATH="$PATH:$APPDATA/npm"
mkdir -p "$SCR"

if [ -e .env.development.local ] || [ -e AGENTS.md ]; then
  echo "STOP: są już pliki izolacji (.env.development.local / AGENTS.md) — nie nadpisuję"; exit 1
fi
if [ -e .data/allegro-accounts.json ]; then echo "STOP: .data/allegro-accounts.json istnieje — nie nadpisuję"; exit 1; fi
if netstat -ano | grep -q ":3000 .*LISTEN"; then echo "STOP: port 3000 zajęty"; exit 1; fi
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
  rm -f .env.development.local AGENTS.md .data/allegro-accounts.json
  rm -f .data/ean-* .data/image-backup.* .data/description-backup.* 2>/dev/null
  [ "$DATA_EXISTED" = 0 ] && rm -rf .data
  echo "--- sprzątanie: env=$([ -e .env.development.local ] && echo JEST || echo brak) agents=$([ -e AGENTS.md ] && echo JEST || echo brak) .data=$(ls .data 2>/dev/null | tr '\n' ' ') port3000=$(netstat -ano | grep -c ':3000 .*LISTEN') node_z_tego_katalogu=$(powershell -NoProfile -Command "\$r='$ROOTWIN'; @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\') -or \$c.Contains('ean-photos/ui-mock.js')) }).Count")"
}
trap cleanup EXIT

node scripts/ean-photos/ui-mock.js --write-accounts > "$SCR/mock.out" 2>&1 &
MOCK_PID=$!
for _ in $(seq 1 50); do grep -q "^ATRAPA" "$SCR/mock.out" 2>/dev/null && break; node -e "setTimeout(()=>{},200)"; done
ORIGIN=$(grep "^ATRAPA" "$SCR/mock.out" | awk '{print $2}')
[ -z "$ORIGIN" ] && { echo "atrapa nie wystartowała"; cat "$SCR/mock.out"; exit 1; }
echo "atrapa: $ORIGIN"

cat > .env.development.local <<EOF
APP_PASSWORD=
ALLEGRO_ENV=sandbox
ALLEGRO_CLIENT_ID=atrapa
ALLEGRO_CLIENT_SECRET=atrapa
ALLEGRO_REDIRECT_URI=http://localhost:3000/api/allegro/callback
ALLEGRO_API_BASE_OVERRIDE=$ORIGIN
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
ANTHROPIC_API_KEY=
EOF

# `.next` po `npm run build` psuje `next dev` (Turbopack: „next/font/google queries have exactly one entry”, 09.11).
rm -rf .next
npm run dev > "$SCR/dev.out" 2>&1 &
DEV_PID=$!
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-connrefused --max-time 180 http://localhost:3000/login
curl -s -o /dev/null --max-time 180 http://localhost:3000/
echo "dev: /login $(curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/login)"
grep -aq "localhost:3000" "$SCR/dev.out" || { echo "STOP: serwer dev nie wstał na porcie 3000"; grep -a "Local\|⨯" "$SCR/dev.out"; exit 1; }

ATRAPA="$ORIGIN" PLAYWRIGHT_CORE="$PW" OUT_DIR="$SCR" node scripts/ean-photos/ui-test.js
RC=$?
echo "--- błędy serwera dev:"
grep -aiE "⨯|unhandled|error" "$SCR/dev.out" | grep -av "galeria po zapisie" | head -15
exit $RC
