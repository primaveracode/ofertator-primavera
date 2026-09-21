#!/usr/bin/env node
/**
 * POMIAR BAZOWY kosztu analizy zdjęć — etap 0 audytu `ANALIZA-ZASMIECONE.md`.
 *
 * ===========================================================================
 * PO CO TO JEST
 * ===========================================================================
 * Do 2026-09-21 koszt analizy szacowano stałą „~1400 tokenów wizualnych na
 * zdjęcie" (`config/models.ts`). Ta stała nie zna ROZDZIELCZOŚCI, a to ona
 * decyduje o rachunku: model widzi obraz w kafelkach 28×28 px i płacimy za
 * każdy kafelek. Zdjęcie 2000×2000 na `claude-sonnet-5` to 4761 tokenów, nie
 * 1400. Dopóki nie znamy ROZKŁADU WYMIARÓW zdjęć na koncie, każda liczba
 * w dialogu kosztu jest zgadywana.
 *
 * Ten skrypt mierzy ten rozkład i przelicza go na pieniądze.
 *
 * ===========================================================================
 * CO ROBI, A CZEGO NIE ROBI
 * ===========================================================================
 * ✅ Czyta wymiary zdjęć z NAGŁÓWKÓW plików (JPEG/PNG/WebP/GIF) — pobiera
 *    tylko pierwsze kilkadziesiąt kilobajtów każdego pliku, nie cały obraz.
 * ✅ Liczy tokeny wizyjne i koszt dla każdego modelu z listy, w wariancie
 *    dzisiejszym i po zmniejszeniu obrazu.
 * ✅ Zapisuje raport JSON do dalszej analizy.
 * 🔴 **NIE WYWOŁUJE PŁATNEGO API.** Ani razu. Koszt uruchomienia: 0 USD.
 * 🔴 Do Allegro wysyła wyłącznie ODCZYTY (`GET /sale/product-offers/{id}`),
 *    i tylko w trybie `--offers`. Nic nie zapisuje.
 * 🔴 Nie modyfikuje żadnego pliku poza raportem wskazanym w `--out`.
 *
 * Opcjonalnie (`--count-tokens`) potwierdza warstwę rozdzielczości modelu
 * przez `POST /v1/messages/count_tokens`. Ten endpoint też **nie zużywa
 * tokenów i nie kosztuje nic** — ale wymaga klucza API, więc jest domyślnie
 * wyłączony.
 *
 * ===========================================================================
 * JAK URUCHOMIĆ
 * ===========================================================================
 * A) Z listy adresów zdjęć (nie dotyka Allegro w ogóle — najbezpieczniejsze):
 *      npx tsc -p tests/tsconfig.json
 *      node scripts/measure-vision-tokens.mjs --urls-file=zdjecia.txt
 *
 * B) Z ofert na koncie (odczyt z Allegro):
 *      npx tsc -p tests/tsconfig.json
 *      npx tsc -p tests/tsconfig.server.json
 *      node --env-file=.env.local scripts/measure-vision-tokens.mjs \
 *        --account=<ID_KONTA> --offers=1818481194,1234567890
 *
 *    ⚠️ `.env.local` wskazuje na PRODUKCYJNY Redis, więc tryb B pracuje na
 *       prawdziwych kontach. Jest to wyłącznie odczyt — zgodnie z zasadą
 *       z CLAUDE.md („lokalnie wyłącznie odczyt i dry-run").
 *
 * Przydatne flagi:
 *   --limit=N          zmierz najwyżej N zdjęć (domyślnie 200)
 *   --target=768       docelowy dłuższy bok przy symulacji zmniejszenia
 *   --out=plik.json    gdzie zapisać raport (domyślnie measure-vision.json)
 *   --count-tokens     dodatkowo potwierdź warstwę modelu przez count_tokens
 */
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const OUT_PURE = path.join(ROOT, "tests", "out", "lib");
const OUT_SERVER = path.join(ROOT, "tests", "out-server");

const require_ = Module.createRequire(import.meta.url);

if (!fs.existsSync(path.join(OUT_PURE, "image-cost.js"))) {
  console.error(
    "Brak skompilowanego modelu kosztu. Uruchom najpierw:\n" +
      "  npx tsc -p tests/tsconfig.json",
  );
  process.exit(1);
}
const cost = require_(path.join(OUT_PURE, "image-cost.js"));
const dims = require_(path.join(OUT_PURE, "image-dimensions.js"));

// ---- Argumenty --------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const has = (name) => args.includes(`--${name}`);

const ACCOUNT_ID = flag("account");
const OFFERS = (flag("offers") ?? "")
  .split(/[,\s]+/)
  .map((s) => s.trim())
  .filter((s) => /^\d+$/.test(s));
const OFFERS_FILE = flag("offers-file");
const URLS_FILE = flag("urls-file");
const LIMIT = Number.parseInt(flag("limit", "200"), 10);
const TARGET_LONG_EDGE = Number.parseInt(flag("target", "768"), 10);
const OUT_FILE = flag("out", "measure-vision.json");
const COUNT_TOKENS = has("count-tokens");

// ---- Odczyt wymiarów z nagłówka pliku --------------------------------------
//
// Parser mieszka w `lib/image-dimensions.ts` i jest pokryty testami
// (`tests/image-dimensions.test.js`) na syntetycznych nagłówkach JPEG/PNG/
// WebP/GIF. Świadomie NIE trzymamy tu drugiej kopii: wymiary sterują
// kosztem, więc błąd o jeden bajt daje fałszywy rachunek, a nie awarię.

/** Pobiera POCZĄTEK pliku i wyciąga z niego wymiary. */
async function measureUrl(url) {
  try {
    const res = await fetch(url, {
      headers: { range: `bytes=0-${dims.HEADER_BYTES_NEEDED - 1}` },
      redirect: "follow",
    });
    if (!res.ok && res.status !== 206) {
      return { url, error: `HTTP ${res.status}` };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const parsed = dims.readImageDimensions(bytes);
    if (!parsed) return { url, error: "nie rozpoznano formatu obrazu" };
    const fullSize = Number(res.headers.get("content-range")?.split("/")?.[1] ?? 0);
    return { url, ...parsed, bytes: fullSize || null };
  } catch (err) {
    return { url, error: err?.message ?? "błąd pobrania" };
  }
}

// ---- Zebranie adresów -------------------------------------------------------

async function collectUrls() {
  if (URLS_FILE) {
    /*
     * Przyjmujemy zarówno goły spis adresów (jeden na linię), jak i EKSPORT
     * CSV/TSV z zakładki „Analiza zaśmieconych ofert" — tam adres siedzi
     * w kolumnie „URL zdjęcia", otoczony przecinkami i cudzysłowami.
     * Dzięki temu nic nie trzeba przepisywać ręcznie: wystarczy w aplikacji
     * kliknąć „Wczytaj zdjęcia (bez analizy)" (koszt 0) i wyeksportować.
     */
    const raw = fs.readFileSync(URLS_FILE, "utf8");
    const found = raw.match(/https?:\/\/[^\s",;]+/g) ?? [];
    return [...new Set(found)];
  }

  let offerIds = OFFERS;
  if (OFFERS_FILE) {
    offerIds = fs
      .readFileSync(OFFERS_FILE, "utf8")
      .split(/[\r\n,;\t]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s));
  }
  if (offerIds.length === 0) {
    console.error(
      "Podaj źródło zdjęć:\n" +
        "  --urls-file=plik.txt          (adresy zdjęć, bez kontaktu z Allegro)\n" +
        "  --account=ID --offers=1,2,3   (odczyt ofert z konta)\n" +
        "  --account=ID --offers-file=plik.txt",
    );
    process.exit(1);
  }
  if (!fs.existsSync(OUT_SERVER)) {
    console.error(
      "Brak skompilowanej warstwy serwerowej. Uruchom:\n" +
        "  npx tsc -p tests/tsconfig.server.json",
    );
    process.exit(1);
  }

  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (typeof request === "string" && request.startsWith("@/")) {
      return originalResolve.call(this, path.join(OUT_SERVER, request.slice(2)), ...rest);
    }
    return originalResolve.call(this, request, ...rest);
  };
  const { getOfferImages, getConnectionStatus } = require_(
    path.join(OUT_SERVER, "lib", "allegro.js"),
  );

  /*
   * Bez `--account` bierzemy konto AKTYWNE — tak samo jak trasa
   * `/api/cleanup/analyze`. Nie ma powodu, żeby ktokolwiek musiał ręcznie
   * wyszukiwać wewnętrzne ID konta, skoro aplikacja i tak je zna.
   */
  let account = ACCOUNT_ID;
  if (!account) {
    const status = await getConnectionStatus();
    account = status.activeId ?? null;
    if (!account) {
      console.error(
        "Brak aktywnego konta Allegro w magazynie. To normalne na komputerze "
          + "bez skonfigurowanego Upstash — konta zyja wylacznie w magazynie "
          + "produkcyjnym. Uzyj wtedy trybu --urls-file, ktory przyjmuje eksport "
          + "CSV z zakladki Analiza zasmieconych ofert.",
      );
      process.exit(1);
    }
    console.error(`Konto aktywne: ${account}`);
  }

  const urls = [];
  for (const offerId of offerIds) {
    try {
      const info = await getOfferImages(account, offerId);
      // Interesuje nas WYŁĄCZNIE pole `images` — galeria oferty. Zdjęcia
      // katalogowe i te z opisu to inne pola i inna ścieżka (CLAUDE.md §5).
      info.images.forEach((u, index) => {
        urls.push({ url: u, offerId, position: index + 1 });
      });
      process.stderr.write(`  ${offerId}: ${info.images.length} zdjęć\n`);
    } catch (err) {
      process.stderr.write(`  ${offerId}: BŁĄD — ${err?.message ?? err}\n`);
    }
  }
  return urls;
}

// ---- Potwierdzenie warstwy przez count_tokens (opcjonalne, darmowe) --------

async function confirmTier(sampleUrl) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { skipped: "brak ANTHROPIC_API_KEY w środowisku" };
  }
  const models = Object.keys(cost.MODEL_RESOLUTION_TIER);
  const out = {};
  for (const model of models) {
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "user",
              content: [{ type: "image", source: { type: "url", url: sampleUrl } }],
            },
          ],
        }),
      });
      const data = await res.json();
      out[model] = res.ok
        ? { inputTokens: data?.input_tokens ?? null }
        : { error: data?.error?.message ?? `HTTP ${res.status}` };
    } catch (err) {
      out[model] = { error: err?.message ?? "błąd" };
    }
  }
  return out;
}

// ---- Główna część -----------------------------------------------------------

function pct(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main() {
  console.log("Pomiar bazowy kosztu analizy zdjęć — 0 USD, wyłącznie odczyty.\n");

  const entries = (await collectUrls()).slice(0, LIMIT);
  const list = entries.map((e) => (typeof e === "string" ? { url: e } : e));
  if (list.length === 0) {
    console.error("Brak zdjęć do pomiaru.");
    process.exit(1);
  }

  console.log(`\nMierzę ${list.length} zdjęć…`);
  const measured = [];
  const CONCURRENCY = 8;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, list.length) }, async () => {
      while (cursor < list.length) {
        const item = list[cursor++];
        const r = await measureUrl(item.url);
        measured.push({ ...item, ...r });
      }
    }),
  );

  const ok = measured.filter((m) => m.width > 0 && m.height > 0);
  const bad = measured.filter((m) => m.error);

  console.log(`  rozpoznano: ${ok.length}   nieudane: ${bad.length}\n`);
  if (ok.length === 0) {
    console.error("Nie udało się odczytać wymiarów żadnego zdjęcia.");
    process.exit(1);
  }

  const longEdges = ok.map((m) => Math.max(m.width, m.height));
  console.log("ROZKŁAD DŁUŻSZEGO BOKU (px)");
  console.log(`  min ${Math.min(...longEdges)}   mediana ${pct(longEdges, 50)}   ` +
    `p90 ${pct(longEdges, 90)}   maks ${Math.max(...longEdges)}`);

  const PROMPT_TOKENS = 2400; // dzisiejszy prompt; etap 1 zmierzy dokładnie
  const OUTPUT_TOKENS = 200;

  console.log("\nKOSZT NA 1000 ZDJĘĆ — stan obecny (pełna rozdzielczość, 1 zdjęcie = 1 wywołanie)");
  const report = { measuredAt: new Date().toISOString(), images: ok.length, variants: [] };

  const variants = [];
  for (const model of Object.keys(cost.MODEL_RATES)) {
    if (model === "claude-opus-5" || model === "claude-haiku-4-5") continue; // aliasy/spoza listy vision
    variants.push({
      label: `${model} — dziś`,
      model,
      images: ok.map((m) => ({ widthPx: m.width, heightPx: m.height })),
      imagesPerCall: 1,
      outputTokensPerImage: OUTPUT_TOKENS,
    });
  }
  for (const model of ["claude-sonnet-5", "claude-haiku-4-5-20251001"]) {
    const shrunk = ok.map((m) => {
      const f = cost.fitToLongEdge(m.width, m.height, TARGET_LONG_EDGE);
      return { widthPx: f.widthPx, heightPx: f.heightPx };
    });
    variants.push({
      label: `${model} — ${TARGET_LONG_EDGE} px, grupowane po 6`,
      model,
      images: shrunk,
      imagesPerCall: 6,
      outputTokensPerImage: 90,
    });
    variants.push({
      label: `${model} — ${TARGET_LONG_EDGE} px, grupowane po 6, Batch API`,
      model,
      images: shrunk,
      imagesPerCall: 6,
      outputTokensPerImage: 90,
      batch: true,
    });
  }

  for (const v of variants) {
    const est = cost.estimateRunCost({
      modelId: v.model,
      images: v.images,
      promptTokens: PROMPT_TOKENS,
      imagesPerCall: v.imagesPerCall,
      outputTokensPerImage: v.outputTokensPerImage,
      batch: v.batch,
    });
    const avgVisual = Math.round(est.totalVisualTokens / est.imagesToModel);
    console.log(
      `  ${v.label.padEnd(58)} $${est.usdPer1000Images.toFixed(2).padStart(6)} / 1000` +
        `   (śr. ${avgVisual} tok. wizyjnych)`,
    );
    report.variants.push({
      label: v.label,
      model: v.model,
      usdPer1000Images: est.usdPer1000Images,
      avgVisualTokens: avgVisual,
      calls: est.calls,
    });
  }

  if (COUNT_TOKENS) {
    console.log("\nPOTWIERDZENIE WARSTWY ROZDZIELCZOŚCI (count_tokens — 0 USD)");
    const tiers = await confirmTier(ok[0].url);
    console.log(`  zdjęcie wzorcowe: ${ok[0].width}x${ok[0].height}`);
    for (const [model, r] of Object.entries(tiers)) {
      if (r?.inputTokens != null) {
        const tier = cost.resolutionTierFor(model);
        const expected = cost.visualTokensFor(ok[0].width, ok[0].height, tier).tokens;
        const zgoda = Math.abs(r.inputTokens - expected) <= 20 ? "ZGODNE" : "ROZJAZD";
        console.log(
          `  ${model.padEnd(30)} zmierzone ${String(r.inputTokens).padStart(5)}   ` +
            `oczekiwane ~${String(expected).padStart(5)} (${tier})   ${zgoda}`,
        );
      } else {
        console.log(`  ${model.padEnd(30)} ${r?.error ?? r?.skipped ?? "—"}`);
      }
    }
    report.tierCheck = tiers;
  }

  report.longEdge = {
    min: Math.min(...longEdges),
    median: pct(longEdges, 50),
    p90: pct(longEdges, 90),
    max: Math.max(...longEdges),
  };
  report.failures = bad.map((b) => ({ url: b.url, error: b.error }));
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2), "utf8");
  console.log(`\nRaport zapisany: ${OUT_FILE}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
