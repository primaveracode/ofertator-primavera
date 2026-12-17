#!/usr/bin/env bash
# Pomiar „przed” i „po” NA PRZEMIAN (profil słaby ma rozrzut ±2× zależnie od obciążenia komputera — 17.12.2026).
#   bash scripts/perf/run-ab.sh <katalog-buildów> <budowa-A> <budowa-B> <powtórzenia> "--profile weak --tool dup --size 1000" ["…"]
# Katalog buildów: kopie `.next` z dwóch wersji kodu (<katalog>/<nazwa>); wynik: results/<nazwa>/ jak w suite.js.
# Kolejność w parach A B, B A, A B… — dryf obciążenia rozkłada się po równo. Izolacja jak w run-suite.sh.
set -u
cd "$(dirname "$0")/../.."
BUILDS="$1"; A="$2"; B="$3"; N="$4"; shift 4
[ -d "$BUILDS/$A" ] && [ -d "$BUILDS/$B" ] || { echo "brak buildu $A albo $B w $BUILDS"; exit 1; }
for i in $(seq 1 "$N"); do
  if [ $((i % 2)) = 1 ]; then ORDER="$A $B"; else ORDER="$B $A"; fi
  for v in $ORDER; do
    rm -rf .next && cp -r "$BUILDS/$v" .next || { echo "nie skopiowano buildu $v"; exit 1; }
    echo "== para $i: $v"
    # Przez kolejkę: ma twardy limit przebiegu (emulacja spowolnienia CPU potrafi zatrzymać wątek karty na stałe).
    Q=scripts/perf/results/queue-ab.json
    node -e 'const [v,...a]=process.argv.slice(1);require("fs").writeFileSync("scripts/perf/results/queue-ab.json",JSON.stringify(a.map((x)=>"--label "+v+" "+x)))' "$v" "$@"
    PERF_JOB_TIMEOUT_MS="${PERF_JOB_TIMEOUT_MS:-300000}" bash scripts/perf/run-suite.sh "--queue $Q 999999"
    for w in $(seq 1 20); do netstat -ano | grep -qE ":(3000|4479) .*LISTEN" || break; sleep 1; done
  done
done
