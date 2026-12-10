#!/usr/bin/env bash
# Test regresji bezpieczeństwa (audyt 08.12.2026, pakiet S-A 10.12.2026): izolowany `next dev` + scripts/security/attack.mjs
# + scripts/security/xss.mjs + sprzątanie z docs/TESTY_UI.md (także po błędzie). NIE dotyka produkcji.
# Izolacja: magazyn plikowy (Upstash odcięty), Allegro sandbox z atrapą konta, bez klucza Anthropic, LOSOWE testowe
# APP_PASSWORD i CRON_SECRET (żyją tylko w .env.development.local na czas testu).
#
# Użycie (Git Bash, z katalogu repo albo worktree z własnym node_modules — w worktree najpierw `npm ci`):
#   bash scripts/security/run-attack-test.sh <katalog-wyników>
# SEC_PORT (domyślnie 3007). Kod wyjścia ≠ 0, gdy któryś atak przeszedł (poza ZNANE — czekającymi na pakiet S-B).
# NIE uruchamiaj przy działającym `next dev` w tym katalogu ani w trakcie builda.
set -u
OUT="$1"; PORT="${SEC_PORT:-3007}"
cd "$(dirname "$0")/../.." || exit 1
mkdir -p "$OUT"
if [ -e .env.development.local ] || [ -e AGENTS.md ]; then echo "STOP: są już pliki izolacji (.env.development.local / AGENTS.md)"; exit 1; fi
if [ -e .data/allegro-accounts.json ]; then echo "STOP: .data/allegro-accounts.json istnieje — nie nadpisuję"; exit 1; fi
if netstat -ano | grep -q ":$PORT .*LISTEN"; then echo "STOP: port $PORT zajęty"; exit 1; fi
[ -e node_modules/onnxruntime-web ] || { echo "STOP: brak node_modules (w worktree: npm ci)"; exit 1; }
DATA_EXISTED=$([ -e .data ] && echo 1 || echo 0)
PASS="audyt-$(node -e 'process.stdout.write(require("crypto").randomBytes(9).toString("hex"))')"
CRON="cron-$(node -e 'process.stdout.write(require("crypto").randomBytes(9).toString("hex"))')"
ROOTWIN="$(cygpath -w "$PWD")"
killtree() { [ -n "${1:-}" ] && [ -e "/proc/$1/winpid" ] && taskkill //PID "$(cat "/proc/$1/winpid")" //T //F >/dev/null 2>&1; }
killrest() {
  powershell -NoProfile -Command "\$r='$ROOTWIN'; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$c=\$_.CommandLine; \$c -and (\$c.Contains(\$r+'\\node_modules\\') -or \$c.Contains(\$r+'\\.next\\')) } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }" >/dev/null 2>&1
}
cleanup() {
  killtree "${DEV_PID:-}"; killrest
  rm -f .env.development.local AGENTS.md .data/allegro-accounts.json .data/login-fail* .data/auth-sessions.json .data/settings.json.bak 2>/dev/null
  [ "$DATA_EXISTED" = 0 ] && rm -rf .data
  echo "--- sprzątanie: env=$([ -e .env.development.local ] && echo JEST || echo brak) agents=$([ -e AGENTS.md ] && echo JEST || echo brak) .data=$(ls .data 2>/dev/null | tr '\n' ' ') port$PORT=$(netstat -ano | grep -c ":$PORT .*LISTEN")"
}
trap cleanup EXIT

cat > .env.development.local <<EOF
APP_PASSWORD=$PASS
CRON_SECRET=$CRON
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
npm run dev -- -p "$PORT" > "$OUT/dev.out" 2>&1 &
DEV_PID=$!
curl -s -o /dev/null --retry 90 --retry-delay 2 --retry-connrefused --max-time 180 "http://localhost:$PORT/login"
echo "dev /login: $(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/login")"
grep -aq "localhost:$PORT" "$OUT/dev.out" || { echo "STOP: serwer dev nie wstał"; tail -20 "$OUT/dev.out"; exit 1; }

RC=0
PORT=$PORT APP_PASSWORD="$PASS" CRON_SECRET="$CRON" ROOT="$PWD" OUT="$OUT" node scripts/security/attack.mjs 2>&1 | tee "$OUT/attack.out"
[ "${PIPESTATUS[0]}" = 0 ] || RC=1
node scripts/security/xss.mjs 2>&1 | tee "$OUT/xss.out"
[ "${PIPESTATUS[0]}" = 0 ] || RC=1
echo "--- błędy serwera (ostatnie):"; grep -aiE "⨯|unhandled" "$OUT/dev.out" | tail -5
echo "WYNIK: $([ $RC = 0 ] && echo 'ATAKI ODPARTE' || echo 'SĄ PODATNOŚCI')"
exit $RC
