import { NextRequest, NextResponse } from "next/server";

import { isAllowedVisionModel } from "@/config/models";
import { AllegroError } from "@/lib/allegro";
import { runWithConcurrency } from "@/lib/concurrency";
// Zakaz NIVEA (analysisExclusionFor) + zestawy (04.11) — lib/thumbnail-multipack.ts
import { thumbnailExclusionFor } from "@/lib/thumbnail-multipack";
import { AnthropicError, resolveApiKey } from "@/lib/anthropic";
import { classifyGallery, emptyUsage } from "@/lib/thumbnail-classify";
import { encodeImageClass } from "@/lib/thumbnail-contract";
import { isEroticaCategory, lookupCatalog, readOfferForThumbnails } from "@/lib/thumbnail-scan";
import type {
  ApiErrorBody,
  ThumbnailClassifyItem,
  ThumbnailClassifyRequest,
  ThumbnailClassifyResponse,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Ile ofert z jednego żądania przetwarzamy naraz (wcześniej jedna po drugiej). */
const OFFER_CONCURRENCY = 5;

/** Ofert na żądanie (UI wysyła paczki i pokazuje postęp oraz koszt). */
const MAX_OFFERS_PER_REQUEST = 5;
/**
 * Budżet czasu pod `maxDuration = 300` — sprawdzany przed KAŻDĄ ofertą. Audyt 07.12 (M8): oferta startująca
 * tuż przed 250. s (galeria do 16 zdjęć, ponowienia 429/5xx) mogła nie zdążyć — opłacona ocena przepadała.
 */
const TIME_BUDGET_MS = 180_000;
/** Pole `only` (etapowanie): galeria Allegro ma najwyżej 16 zdjęć — zapas na zmiany. */
const MAX_ONLY_URLS = 32;

/**
 * POST /api/thumbnails/classify  { accountId, model, offers: [{ offerId, hashes }] }
 * PŁATNE: ocena galerii modelem (zasada domu nr 4 — bramka kosztu jest w UI,
 * biała lista modeli tutaj). Allegro tylko czytamy.
 *
 * 🔴 Zakaz NIVEA (zasada domu nr 11) sprawdzamy TUTAJ, na tytule odczytanym
 * z Allegro — nie na tym, co przysłała przeglądarka.
 * Listę zdjęć bierzemy z odczytu serwera; `hashes` (pHash z przeglądarki)
 * służą wyłącznie za klucz cache — fałszywy hash najwyżej nie trafi w cache.
 * `source: "catalog"` (etap 2, ścieżka C): oceniamy zdjęcia karty produktu —
 * też ustalone przez serwer (lookupCatalog), z tytułem oferty.
 * `only` (etapowanie kosztu): oceniamy wyłącznie te zdjęcia galerii; pozostałe
 * wracają z `source: "skipped"` (nie oceniano — to NIE jest awaria).
 * `source: "thumb"` (03.11): tylko miniatura (zdjęcie 1 z odczytu serwera) —
 * tanie sprawdzenie treści białej miniatury; odpowiedź ma jedno zdjęcie i `erotica`.
 */
export async function POST(req: NextRequest) {
  let body: ThumbnailClassifyRequest;
  try {
    body = (await req.json()) as ThumbnailClassifyRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }
  const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
  if (!accountId) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie wskazano konta Allegro.", code: "no_account" },
      { status: 400 },
    );
  }
  const model = typeof body?.model === "string" ? body.model.trim() : "";
  if (!isAllowedVisionModel(model)) {
    return NextResponse.json<ApiErrorBody>(
      { error: `Model „${model}” nie jest dozwolony do analizy zdjęć.`, code: "model_not_allowed" },
      { status: 400 },
    );
  }
  const seen = new Set<string>();
  const offers = (Array.isArray(body?.offers) ? body.offers : [])
    .map((o) => ({
      offerId: String(o?.offerId ?? "").trim(),
      hashes: o?.hashes && typeof o.hashes === "object" ? (o.hashes as Record<string, string>) : {},
      source:
        o?.source === "catalog"
          ? ("catalog" as const)
          : o?.source === "thumb"
            ? ("thumb" as const)
            : ("gallery" as const),
      only: Array.isArray(o?.only)
        ? new Set(o.only.filter((u): u is string => typeof u === "string").slice(0, MAX_ONLY_URLS))
        : null,
    }))
    .filter((o) => /^\d+$/.test(o.offerId) && !seen.has(o.offerId) && seen.add(o.offerId));
  if (offers.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak prawidłowych ID ofert.", code: "no_offers" },
      { status: 400 },
    );
  }
  if (offers.length > MAX_OFFERS_PER_REQUEST) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu: ${offers.length}. Limit to ${MAX_OFFERS_PER_REQUEST}.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  let apiKey: string;
  try {
    apiKey = await resolveApiKey();
  } catch (err) {
    const e = err as AnthropicError;
    return NextResponse.json<ApiErrorBody>(
      { error: e.message, code: e.code ?? "missing_api_key" },
      { status: 400 },
    );
  }

  const startedAt = Date.now();
  const results: ThumbnailClassifyItem[] = [];
  const total = emptyUsage();
  let costUsd = 0;

  // Oferty z paczki oceniamy naraz (wcześniej jedna po drugiej) — koszt bez zmian.
  await runWithConcurrency(offers, OFFER_CONCURRENCY, async ({ offerId, hashes, source, only }) => {
    if (Date.now() - startedAt > TIME_BUDGET_MS) {
      results.push({ offerId, ok: false, notAttempted: true, error: "Nie podjęto próby (limit czasu żądania)." });
      return;
    }
    try {
      const data = await readOfferForThumbnails(accountId, offerId);
      const exclusion = thumbnailExclusionFor(data.title);
      if (exclusion) {
        results.push({ offerId, source, ok: true, excluded: exclusion.reason, title: data.title, images: [] });
        return;
      }
      let images = data.images;
      let erotica: boolean | null | undefined;
      if (source === "thumb") {
        if (data.images.length === 0) {
          results.push({
            offerId,
            source,
            ok: false,
            title: data.title,
            error: data.usesCatalogImages
              ? "Oferta nie ma własnych zdjęć — miniaturą jest zdjęcie z karty produktu."
              : "Oferta nie ma zdjęć.",
          });
          return;
        }
        // Tylko miniatura z odczytu serwera — przeglądarka nie wskazuje, co oceniamy.
        images = data.images.slice(0, 1);
        erotica = await isEroticaCategory(accountId, data.categoryId);
      } else if (source === "catalog") {
        const catalog = await lookupCatalog(accountId, data);
        if (catalog.status !== "found") {
          results.push({ offerId, source, ok: false, title: data.title, error: catalog.message });
          return;
        }
        images = catalog.images;
      } else if (data.images.length === 0) {
        results.push({
          offerId,
          ok: false,
          title: data.title,
          error: data.usesCatalogImages
            ? "Oferta nie ma własnych zdjęć — miniaturą jest zdjęcie z karty produktu."
            : "Oferta nie ma zdjęć.",
        });
        return;
      }
      // Etapowanie: tylko wskazane zdjęcia (listę i tak ustala serwer — adres spoza
      // galerii nic nie da). Reszta wraca jako „skipped”, bez kosztu.
      const selected = source === "gallery" && only ? images.filter((url) => only.has(url)) : images;
      const out =
        selected.length > 0
          ? await classifyGallery({
              title: data.title,
              images: selected.map((url) => ({ url, phash: hashes[url] ?? null })),
              model,
              apiKey,
            })
          : { images: [], usage: emptyUsage(), costUsd: 0 };
      total.requests += out.usage.requests;
      total.uncachedInputTokens += out.usage.uncachedInputTokens;
      total.cacheWriteTokens += out.usage.cacheWriteTokens;
      total.cacheReadTokens += out.usage.cacheReadTokens;
      total.outputTokens += out.usage.outputTokens;
      costUsd += out.costUsd;
      const byUrl = new Map(out.images.map((img) => [img.url, img]));
      results.push({
        offerId,
        source,
        ...(erotica !== undefined ? { erotica } : {}),
        ok: true,
        title: data.title,
        costUsd: out.costUsd,
        images: images.map((url) => {
          const img = byUrl.get(url);
          if (!img) return { url, code: null, source: "skipped" as const };
          return {
            url: img.url,
            code: img.ai ? encodeImageClass(img.ai) : null,
            source: img.source,
            ...(img.error ? { error: img.error } : {}),
          };
        }),
      });
    } catch (err) {
      results.push({
        offerId,
        ok: false,
        error:
          err instanceof AllegroError || err instanceof AnthropicError || err instanceof Error
            ? err.message
            : "Nieznany błąd klasyfikacji.",
      });
    }
  });

  // Raport w kolejności z żądania (oferty kończą się w dowolnej kolejności).
  const order = new Map(offers.map((o) => o.offerId).map((x, i) => [x, i]));
  results.sort((x, y) => (order.get(x.offerId) ?? 0) - (order.get(y.offerId) ?? 0));

  // Jeden wpis na żądanie (04.11): czy model faktycznie oceniał — bez niego z logów nie dało się
  // odróżnić oceny od pamięci ocen i od odrzuconego klucza („zużycie tokenów” jest tylko przy sukcesie).
  const zdjecia = { model: 0, pamiec: 0, bezOceny: 0, pominiete: 0 };
  let pierwszyBlad: string | undefined;
  for (const r of results) {
    if (!r.ok && !r.excluded && !pierwszyBlad) pierwszyBlad = r.error;
    for (const img of r.images ?? []) {
      if (img.source === "model") zdjecia.model++;
      else if (img.source === "cache") zdjecia.pamiec++;
      else if (img.source === "skipped") zdjecia.pominiete++;
      else {
        zdjecia.bezOceny++;
        pierwszyBlad ??= img.error;
      }
    }
  }
  console.log("[thumbnails] ocena", {
    model,
    zrodla: [...new Set(offers.map((o) => o.source))].join(","),
    oferty: offers.length,
    wykluczone: results.filter((r) => r.excluded).length,
    bledyOfert: results.filter((r) => !r.ok).length,
    zdjecia,
    zapytaniaModelu: total.requests,
    kosztUsd: Number(costUsd.toFixed(5)),
    ...(pierwszyBlad ? { pierwszyBlad: pierwszyBlad.slice(0, 300) } : {}),
  });

  return NextResponse.json<ThumbnailClassifyResponse>({
    results,
    model,
    costUsd,
    requests: total.requests,
    inputTokens: total.uncachedInputTokens + total.cacheWriteTokens + total.cacheReadTokens,
    outputTokens: total.outputTokens,
  });
}
