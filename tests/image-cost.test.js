/*
 * Testy modelu kosztu analizy wizyjnej (`lib/image-cost.ts`).
 *
 * 🔴 NAJWAŻNIEJSZA CZĘŚĆ TEGO PLIKU to blok „TABELA ANTHROPIC". Nie sprawdza on
 * mojego rozumienia reguły skalowania, tylko zgodność z OPUBLIKOWANĄ tabelą
 * przykładów z dokumentacji Anthropic (6 rozmiarów × 2 warstwy rozdzielczości).
 * To jedyny sposób, żeby mieć pewność co do kosztu bez wywoływania płatnego API:
 * jeśli te 18 asercji przechodzi, odtworzyliśmy regułę Anthropic, a nie własną
 * interpretację jej opisu.
 *
 * Źródło tabeli (weryfikacja 2026-09-21):
 * https://platform.claude.com/docs/en/build-with-claude/vision
 *
 * Uruchomienie:
 *   npx tsc -p tests/tsconfig.json && node tests/image-cost.test.js
 */
const path = require("path");
const Module = require("module");
const OUT = path.join(__dirname, "out", "lib");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const mapped = request.startsWith("@/")
    ? path.join(__dirname, "out", request.slice(2))
    : request;
  return originalResolve.call(this, mapped, ...rest);
};

const c = require(path.join(OUT, "image-cost.js"));

let pass = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else failures.push(`${name}\n    oczekiwano: ${e}\n    otrzymano:  ${a}`);
}
function checkTrue(name, cond, detail) {
  if (cond) pass++;
  else failures.push(`${name}${detail ? `\n    ${detail}` : ""}`);
}
/** Porównanie kwot w USD z tolerancją — liczby zmiennoprzecinkowe. */
function checkClose(name, actual, expected, eps) {
  const tol = eps === undefined ? 1e-9 : eps;
  if (Math.abs(actual - expected) <= tol) pass++;
  else
    failures.push(
      `${name}\n    oczekiwano: ${expected} (±${tol})\n    otrzymano:  ${actual}`,
    );
}

/* =========================================================================
 * TABELA ANTHROPIC — oracle. Każdy wiersz z dokumentacji, obie warstwy.
 * ========================================================================= */

/**
 * [szerokość, wysokość,
 *  standard: {w, h, tokeny},
 *  high:     {w, h, tokeny}]
 * „Not resized" w dokumentacji = wymiary wejściowe.
 */
const ANTHROPIC_TABLE = [
  [200, 200, { w: 200, h: 200, t: 64 }, { w: 200, h: 200, t: 64 }],
  [1000, 1000, { w: 1000, h: 1000, t: 1296 }, { w: 1000, h: 1000, t: 1296 }],
  [1092, 1092, { w: 1092, h: 1092, t: 1521 }, { w: 1092, h: 1092, t: 1521 }],
  [1920, 1080, { w: 1456, h: 819, t: 1560 }, { w: 1920, h: 1080, t: 2691 }],
  [2000, 1500, { w: 1269, h: 952, t: 1564 }, { w: 2000, h: 1500, t: 3888 }],
  [3840, 2160, { w: 1456, h: 819, t: 1560 }, { w: 2576, h: 1449, t: 4784 }],
];

for (const [w, h, std, high] of ANTHROPIC_TABLE) {
  const rs = c.visualTokensFor(w, h, "standard");
  const rh = c.visualTokensFor(w, h, "high");
  check(`TABELA ${w}x${h} standard — tokeny`, rs.tokens, std.t);
  check(`TABELA ${w}x${h} standard — wymiary`, [rs.widthPx, rs.heightPx], [
    std.w,
    std.h,
  ]);
  check(`TABELA ${w}x${h} wysoka — tokeny`, rh.tokens, high.t);
  check(`TABELA ${w}x${h} wysoka — wymiary`, [rh.widthPx, rh.heightPx], [
    high.w,
    high.h,
  ]);
}

/* ---------- Sufity warstw są respektowane ---------- */

for (const tier of ["standard", "high"]) {
  const lim = c.TIER_LIMITS[tier];
  // Skrajnie duży obraz (maksimum dopuszczane przez Anthropic to 8000x8000).
  const r = c.visualTokensFor(8000, 8000, tier);
  checkTrue(
    `${tier}: obraz 8000x8000 nie przekracza sufitu tokenów`,
    r.tokens <= lim.maxVisualTokens,
    `tokeny ${r.tokens} > sufit ${lim.maxVisualTokens}`,
  );
  checkTrue(
    `${tier}: obraz 8000x8000 nie przekracza sufitu dłuższego boku`,
    Math.max(r.widthPx, r.heightPx) <= lim.maxLongEdgePx,
    `dłuższy bok ${Math.max(r.widthPx, r.heightPx)} > ${lim.maxLongEdgePx}`,
  );
  checkTrue(`${tier}: obraz 8000x8000 zgłoszony jako zmniejszony`, r.downscaled);

  // Bardzo wąski panner — sufit dłuższego boku musi zadziałać niezależnie
  // od tego, że tokenów byłoby mało.
  const panorama = c.visualTokensFor(9000, 100, tier);
  checkTrue(
    `${tier}: panorama 9000x100 — dłuższy bok przycięty`,
    Math.max(panorama.widthPx, panorama.heightPx) <= lim.maxLongEdgePx,
  );
}

/* ---------- Skalowanie zachowuje proporcje ---------- */
{
  const r = c.visualTokensFor(3840, 2160, "high");
  const srcRatio = 3840 / 2160;
  const outRatio = r.widthPx / r.heightPx;
  checkTrue(
    "skalowanie zachowuje proporcje (3840x2160 → wysoka)",
    Math.abs(srcRatio - outRatio) < 0.01,
    `${srcRatio.toFixed(4)} vs ${outRatio.toFixed(4)}`,
  );
}

/* ---------- Małe zdjęcia nie są ruszane ---------- */
check("małe zdjęcie 500x500 — bez zmian, 18x18 kafelków", [
  c.visualTokensFor(500, 500, "standard").tokens,
  c.visualTokensFor(500, 500, "standard").downscaled,
], [324, false]);

/* =========================================================================
 * ZAOKRĄGLANIE KAFELKÓW — koszt liczy się w kafelkach 28x28, nie w pikselach
 * ========================================================================= */

// 28 px = dokładnie 1 kafelek; 29 px = już 2 (sufit, nie zaokrąglenie).
check("28x28 = 1 kafelek", c.visualTokensFor(28, 28, "standard").tokens, 1);
check("29x28 = 2 kafelki (sufit)", c.visualTokensFor(29, 28, "standard").tokens, 2);
check("1x1 = 1 kafelek", c.visualTokensFor(1, 1, "standard").tokens, 1);

/* =========================================================================
 * NIEPEWNOŚĆ NIGDY NIE ZANIŻA KOSZTU
 * ========================================================================= */

check(
  "nieznany model → warstwa wysoka (droższa)",
  c.resolutionTierFor("claude-czegos-takiego-nie-ma"),
  "high",
);
check(
  "nieznany model → stawki zapasowe, nie zero",
  c.ratesFor("claude-czegos-takiego-nie-ma"),
  { inputPerMTok: 5, outputPerMTok: 25 },
);
check("sonnet-5 → warstwa wysoka", c.resolutionTierFor("claude-sonnet-5"), "high");
check(
  "haiku-4-5 → warstwa standardowa",
  c.resolutionTierFor("claude-haiku-4-5-20251001"),
  "standard",
);
check(
  "sonnet-4-6 → warstwa standardowa",
  c.resolutionTierFor("claude-sonnet-4-6"),
  "standard",
);

for (const bad of [
  [0, 100],
  [-5, 100],
  [NaN, 100],
  [100, 0],
  [Infinity, 100],
]) {
  const r = c.visualTokensFor(bad[0], bad[1], "high");
  checkTrue(
    `nieprawidłowe wymiary ${bad[0]}x${bad[1]} → najgorszy przypadek, nie zero`,
    r.tokens === c.TIER_LIMITS.high.maxVisualTokens,
    `otrzymano ${r.tokens}`,
  );
}

/* =========================================================================
 * fitToLongEdge — NIGDY nie powiększa
 * ========================================================================= */

check("fitToLongEdge: 2000x2000 → 768", c.fitToLongEdge(2000, 2000, 768), {
  widthPx: 768,
  heightPx: 768,
});
check("fitToLongEdge: 2000x1000 → 768 (dłuższy bok)", c.fitToLongEdge(2000, 1000, 768), {
  widthPx: 768,
  heightPx: 384,
});
check("fitToLongEdge: 1000x2000 → 768 (wysoki kadr)", c.fitToLongEdge(1000, 2000, 768), {
  widthPx: 384,
  heightPx: 768,
});
check(
  "fitToLongEdge: 400x300 NIE jest powiększane do 768",
  c.fitToLongEdge(400, 300, 768),
  { widthPx: 400, heightPx: 300 },
);
check(
  "fitToLongEdge: dokładnie 768 zostaje bez zmian",
  c.fitToLongEdge(768, 512, 768),
  { widthPx: 768, heightPx: 512 },
);

/* =========================================================================
 * ZMNIEJSZANIE REALNIE OBNIŻA KOSZT — sedno optymalizacji
 * ========================================================================= */
{
  // Typowe zdjęcie Allegro (sufit galerii to 2560x2560) na modelu domyślnym.
  const pelne = c.visualTokensFor(2000, 2000, "high").tokens;
  const male = c.visualTokensFor(768, 768, "high").tokens;
  check("2000x2000 na warstwie wysokiej = 4761 tokenów", pelne, 4761);
  check("768x768 = 784 tokeny", male, 784);
  checkTrue(
    "zmniejszenie do 768 px daje co najmniej 6x mniej tokenów wizyjnych",
    pelne / male >= 6,
    `stosunek ${(pelne / male).toFixed(2)}`,
  );

  // Ten sam plik na warstwie standardowej jest z definicji tańszy —
  // to uzasadnia, dlaczego domyślny `sonnet-5` jest najdroższym wyborem.
  const std = c.visualTokensFor(2000, 2000, "standard").tokens;
  checkTrue(
    "to samo zdjęcie kosztuje ~3x więcej tokenów na warstwie wysokiej",
    pelne / std > 3,
    `wysoka ${pelne} vs standard ${std}`,
  );
}

/* =========================================================================
 * KOSZT ZDJĘCIA I PRZEBIEGU
 * ========================================================================= */
{
  // Sonnet 5: $2/MTok wejście, $10/MTok wyjście.
  const r = c.estimateImageCost({
    modelId: "claude-sonnet-5",
    widthPx: 2000,
    heightPx: 2000,
    promptTokens: 2400,
    promptCached: true,
    outputTokens: 200,
  });
  check("koszt zdjęcia: tokeny wizyjne", r.visualTokens, 4761);
  checkClose("koszt zdjęcia: część wizyjna", r.visualUsd, 4761 * 2e-6, 1e-12);
  // Prompt z cache: 2400 * $2/MTok * 0,1
  checkClose("koszt zdjęcia: prompt z cache", r.promptUsd, 2400 * 2e-6 * 0.1, 1e-12);
  checkClose("koszt zdjęcia: odpowiedź", r.outputUsd, 200 * 10e-6, 1e-12);
  checkClose("koszt zdjęcia: suma ≈ $0,0120", r.totalUsd, 0.012002, 1e-6);
}
{
  // Zapis promptu do cache jest 12,5x droższy od odczytu (1,25 vs 0,1).
  const zapis = c.estimateImageCost({
    modelId: "claude-sonnet-5",
    widthPx: 768,
    heightPx: 768,
    promptTokens: 2400,
    promptCached: false,
    outputTokens: 200,
  });
  const odczyt = c.estimateImageCost({
    modelId: "claude-sonnet-5",
    widthPx: 768,
    heightPx: 768,
    promptTokens: 2400,
    promptCached: true,
    outputTokens: 200,
  });
  checkClose(
    "zapis promptu do cache = 12,5x koszt odczytu",
    zapis.promptUsd / odczyt.promptUsd,
    12.5,
    1e-9,
  );
  checkTrue("zapis promptu jest droższy niż odczyt", zapis.totalUsd > odczyt.totalUsd);
}
{
  // Batch API = -50% na wszystkich składnikach.
  const zwykly = c.estimateImageCost({
    modelId: "claude-haiku-4-5-20251001",
    widthPx: 768,
    heightPx: 768,
    promptTokens: 2400,
    promptCached: true,
    outputTokens: 200,
  });
  const wsadowy = c.estimateImageCost({
    modelId: "claude-haiku-4-5-20251001",
    widthPx: 768,
    heightPx: 768,
    promptTokens: 2400,
    promptCached: true,
    outputTokens: 200,
    batch: true,
  });
  checkClose("Batch API = dokładnie połowa ceny", wsadowy.totalUsd * 2, zwykly.totalUsd, 1e-12);
}

/* ---------- Koszt przebiegu i metryka „na 1000 zdjęć" ---------- */
{
  const images = Array.from({ length: 100 }, () => ({ widthPx: 2000, heightPx: 2000 }));

  const dzis = c.estimateRunCost({
    modelId: "claude-sonnet-5",
    images,
    promptTokens: 2400,
    imagesPerCall: 1, // stan obecny: jedno zdjęcie = jedno wywołanie
    outputTokensPerImage: 200,
  });
  check("przebieg 100 zdjęć bez grupowania = 100 wywołań", dzis.calls, 100);
  checkTrue(
    "stan obecny: ~$12 za 1000 zdjęć",
    dzis.usdPer1000Images > 11.5 && dzis.usdPer1000Images < 12.6,
    `otrzymano $${dzis.usdPer1000Images.toFixed(2)}`,
  );

  const male = Array.from({ length: 100 }, () => ({ widthPx: 768, heightPx: 768 }));
  const po = c.estimateRunCost({
    modelId: "claude-haiku-4-5-20251001",
    images: male,
    promptTokens: 2400,
    imagesPerCall: 6,
    outputTokensPerImage: 90,
  });
  check("przebieg 100 zdjęć grupowanych po 6 = 17 wywołań", po.calls, 17);
  checkTrue(
    "po optymalizacji: poniżej $2 za 1000 zdjęć",
    po.usdPer1000Images < 2,
    `otrzymano $${po.usdPer1000Images.toFixed(3)}`,
  );
  checkTrue(
    "optymalizacja daje co najmniej 6x oszczędności",
    dzis.usdPer1000Images / po.usdPer1000Images >= 6,
    `stosunek ${(dzis.usdPer1000Images / po.usdPer1000Images).toFixed(2)}`,
  );
}
{
  // Grupowanie amortyzuje prompt: ten sam zestaw zdjęć musi wyjść taniej.
  const images = Array.from({ length: 60 }, () => ({ widthPx: 768, heightPx: 768 }));
  const bez = c.estimateRunCost({
    modelId: "claude-sonnet-5",
    images,
    promptTokens: 2400,
    imagesPerCall: 1,
    outputTokensPerImage: 200,
  });
  const z = c.estimateRunCost({
    modelId: "claude-sonnet-5",
    images,
    promptTokens: 2400,
    imagesPerCall: 6,
    outputTokensPerImage: 200,
  });
  checkTrue(
    "grupowanie obniża koszt przy identycznych zdjęciach",
    z.totalUsd < bez.totalUsd,
    `grupowane $${z.totalUsd.toFixed(5)} vs pojedyncze $${bez.totalUsd.toFixed(5)}`,
  );
  check(
    "grupowanie NIE zmienia liczby tokenów wizyjnych",
    z.totalVisualTokens,
    bez.totalVisualTokens,
  );
}
{
  // Pusty przebieg nie może dzielić przez zero.
  const pusty = c.estimateRunCost({
    modelId: "claude-sonnet-5",
    images: [],
    promptTokens: 2400,
    imagesPerCall: 6,
    outputTokensPerImage: 200,
  });
  check("pusty przebieg: koszt 0, bez NaN", [pusty.totalUsd, pusty.usdPer1000Images, pusty.calls], [0, 0, 0]);
}

/* ---------- Podsumowanie ---------- */
console.log(`\nimage-cost: ${pass} testów przeszło`);
if (failures.length) {
  console.error(`\n${failures.length} NIEUDANYCH:\n`);
  for (const f of failures) console.error(`  ✗ ${f}\n`);
  process.exit(1);
}
