/**
 * „Poprawa miniatur" — klasyfikacja galerii przez model (SERVER-ONLY, płatne).
 *
 * Kontrakt (prompt, parser) jest w czystym lib/thumbnail-contract.ts; tu jest
 * kontakt z Anthropic (wspólny `callModel` z lib/image-analysis.ts: ponowienia
 * 429/5xx, telemetria `usage`) i cache ocen.
 *
 * Zasady kosztowe (zasada domu nr 4):
 *  - cała galeria JEDNYM wywołaniem, zdjęcia w wariancie /s512/ (361 tokenów),
 *  - zdjęcia z cache (pHash + tytuł + model) w ogóle nie idą do modelu —
 *    kopie tej samej oferty na innych kontach są darmowe,
 *  - model z białej listy (walidacja w trasie), myślenie wyłączone tam,
 *    gdzie model domyślnie myśli.
 *
 * 🔴 AWARIA NIE UDAJE WYNIKU: zdjęcie bez oceny dostaje `null` + komunikat,
 * a werdykt (lib/thumbnail-verdict.ts) nie zrobi z niego kandydata.
 */
import { createHash } from "node:crypto";

import {
  BatchFailure,
  callModel,
  looksLikeRefusal,
  type TokenUsage,
} from "@/lib/image-analysis";
import { ratesFor } from "@/lib/image-cost";
import { resizedAllegroImageUrl } from "@/lib/image-infographic";
import { readJsonMany, writeJsonMany } from "@/lib/storage";
import { CLASSIFY_IMAGE_PX } from "@/lib/thumbnail-config";
import {
  buildClassifySystemPrompt,
  buildClassifyUserInstruction,
  classifyCacheSource,
  classifyImageLabel,
  classifyMaxTokens,
  CLASSIFY_IMAGES_PER_CALL,
  encodeImageClass,
  parseClassifyAnswer,
  parseImageCode,
  type AiImageClass,
} from "@/lib/thumbnail-contract";

/** Ile razy wolno poprosić model o poprawienie odpowiedzi (łącznie). */
const CONTRACT_ATTEMPTS = 2;
/** Oceny w cache żyją 180 dni (potem ewentualna powtórka kosztuje grosze). */
const CACHE_TTL_SECONDS = 180 * 24 * 3600;

export interface ClassifyImageInput {
  url: string;
  /** pHash policzony w przeglądarce (16 hex) — klucz cache po treści zdjęcia. */
  phash?: string | null;
}

export interface ClassifiedImage {
  url: string;
  ai: AiImageClass | null;
  /** Skąd ocena: z modelu teraz, z cache, albo awaria. */
  source: "model" | "cache" | "failed";
  error?: string;
}

export interface ClassifyGalleryResult {
  images: ClassifiedImage[];
  usage: TokenUsage;
  /** Koszt tego wywołania w USD (z `usage` i cennika modelu). */
  costUsd: number;
}

export function emptyUsage(): TokenUsage {
  return { requests: 0, cacheWriteTokens: 0, cacheReadTokens: 0, uncachedInputTokens: 0, outputTokens: 0 };
}

/** Koszt z faktycznego zużycia tokenów (nie z szacunku). */
export function usageCostUsd(usage: TokenUsage, model: string): number {
  const r = ratesFor(model);
  const input =
    usage.uncachedInputTokens + usage.cacheWriteTokens * 1.25 + usage.cacheReadTokens * 0.1;
  return (input * r.inputPerMTok + usage.outputTokens * r.outputPerMTok) / 1_000_000;
}

/** Sonnet 5 bez pola `thinking` myśli (płatnie) — przy kodzie 6 znaków to czysty koszt. */
function thinkingOffFor(model: string): { type: "disabled" } | undefined {
  return model === "claude-sonnet-5" ? { type: "disabled" } : undefined;
}

function cacheKeyFor(source: string): string {
  return `thumb-cls.${createHash("sha256").update(source).digest("hex").slice(0, 32)}`;
}

interface Item {
  url: string;
  sendUrl: string;
}

/** Jedno wywołanie dla paczki zdjęć z ponowieniem kontraktu. */
async function classifyBatch(
  items: Item[],
  title: string,
  model: string,
  apiKey: string,
  usage: TokenUsage,
): Promise<AiImageClass[]> {
  const content: unknown[] = [];
  items.forEach((item, i) => {
    content.push({ type: "text", text: classifyImageLabel(i) });
    content.push({ type: "image", source: { type: "url", url: item.sendUrl } });
  });
  content.push({ type: "text", text: buildClassifyUserInstruction(title, items.length) });
  const messages: Array<{ role: string; content: unknown }> = [{ role: "user", content }];
  let lastError = "";

  for (let attempt = 0; attempt < CONTRACT_ATTEMPTS; attempt++) {
    let text: string;
    try {
      text = await callModel(model, messages, apiKey, usage, {
        // Bez `cache_control`: prompt (~700 tokenów) jest poniżej progu
        // cache'owania modeli z listy i leci raz na ofertę.
        system: buildClassifySystemPrompt(),
        maxTokens: classifyMaxTokens(items.length, attempt),
        thinking: thinkingOffFor(model),
      });
    } catch (err) {
      if (err instanceof BatchFailure && err.kind === "truncated" && attempt + 1 < CONTRACT_ATTEMPTS) {
        lastError = err.message;
        continue;
      }
      throw err;
    }
    if (looksLikeRefusal(text)) {
      throw new BatchFailure("Model odmówił oceny (polityka treści).", "refusal");
    }
    const parsed = parseClassifyAnswer(text, items.length);
    if (parsed.ok) return parsed.images;
    lastError = `${parsed.code}: ${parsed.message}`;
    console.error("[thumbnails] odpowiedź niezgodna z kontraktem", {
      model,
      attempt: attempt + 1,
      code: parsed.code,
      message: parsed.message,
      textPreview: text.slice(0, 300),
    });
    if (attempt + 1 < CONTRACT_ATTEMPTS) {
      messages.push({ role: "assistant", content: text });
      messages.push({
        role: "user",
        content: `Twoja odpowiedź jest nieprawidłowa: ${parsed.message}\n${parsed.retryHint}\nOdpowiedz jeszcze raz, wyłącznie poprawnym obiektem JSON.`,
      });
    }
  }
  throw new BatchFailure(`Model nie zwrócił odpowiedzi zgodnej z kontraktem (${lastError}).`, "failed");
}

type Outcome = { ok: true; ai: AiImageClass } | { ok: false; error: string };

/**
 * Paczka z dwoma ograniczonymi wyjściami awaryjnymi (jak w trybie infografik):
 * wariant 512 px niedostępny → jedna powtórka z oryginałami; odmowa albo
 * nieczytelny plik w paczce wielu zdjęć → ocena pojedynczo (winne zdjęcie
 * dostaje „bez oceny", reszta normalną ocenę). Najgorzej 1 + 1 + N wywołań.
 */
async function classifyChunk(
  items: Item[],
  title: string,
  model: string,
  apiKey: string,
  usage: TokenUsage,
): Promise<Outcome[]> {
  try {
    const out = await classifyBatch(items, title, model, apiKey, usage);
    return out.map((ai) => ({ ok: true, ai }));
  } catch (err) {
    const failure =
      err instanceof BatchFailure
        ? err
        : new BatchFailure(err instanceof Error ? err.message : "Nieznany błąd klasyfikacji.", "failed");
    if (failure.kind === "image_unavailable" && items.some((i) => i.sendUrl !== i.url)) {
      console.warn("[thumbnails] wariant 512 px niedostępny, ponawiam z oryginałami", { count: items.length });
      return classifyChunk(items.map((i) => ({ url: i.url, sendUrl: i.url })), title, model, apiKey, usage);
    }
    if (items.length > 1 && (failure.kind === "image_unavailable" || failure.kind === "refusal")) {
      const out: Outcome[] = [];
      for (const item of items) out.push(...(await classifyChunk([item], title, model, apiKey, usage)));
      return out;
    }
    return items.map(() => ({ ok: false, error: failure.message }));
  }
}

/**
 * Ocenia galerię jednej oferty. Zdjęcia z cache nie idą do modelu; reszta —
 * jednym wywołaniem (do 16 zdjęć). Kolejność wyniku = kolejność wejścia.
 */
export async function classifyGallery(opts: {
  title: string;
  images: ClassifyImageInput[];
  model: string;
  apiKey: string;
}): Promise<ClassifyGalleryResult> {
  const { title, images, model, apiKey } = opts;
  const usage = emptyUsage();
  const keys = images.map((img) =>
    cacheKeyFor(classifyCacheSource({ phash: img.phash, url: img.url, title, model })),
  );

  let cached: Array<{ c?: string } | null> = images.map(() => null);
  try {
    cached = await readJsonMany<{ c?: string }>(keys);
  } catch {
    // Cache jest optymalizacją — bez niego płacimy, ale działamy.
  }

  const result: ClassifiedImage[] = new Array(images.length);
  const pending: Array<Item & { index: number }> = [];
  images.forEach((img, index) => {
    const hit = cached[index]?.c ? parseImageCode(String(cached[index]?.c)) : null;
    if (hit) {
      result[index] = { url: img.url, ai: hit, source: "cache" };
      return;
    }
    pending.push({ index, url: img.url, sendUrl: resizedAllegroImageUrl(img.url, CLASSIFY_IMAGE_PX) ?? img.url });
  });

  const fresh: Array<{ key: string; value: unknown }> = [];
  for (let i = 0; i < pending.length; i += CLASSIFY_IMAGES_PER_CALL) {
    const chunk = pending.slice(i, i + CLASSIFY_IMAGES_PER_CALL);
    const outcomes = await classifyChunk(chunk, title, model, apiKey, usage);
    chunk.forEach((item, j) => {
      const o = outcomes[j];
      if (o.ok) {
        result[item.index] = { url: item.url, ai: o.ai, source: "model" };
        fresh.push({ key: keys[item.index], value: { c: encodeImageClass(o.ai), t: Date.now() } });
      } else {
        result[item.index] = { url: item.url, ai: null, source: "failed", error: o.error };
      }
    });
  }

  if (fresh.length > 0) {
    try {
      await writeJsonMany(fresh, CACHE_TTL_SECONDS);
    } catch {
      // brak zapisu cache nie może wywrócić klasyfikacji
    }
  }

  const costUsd = usageCostUsd(usage, model);
  if (usage.requests > 0) {
    console.log("[thumbnails] zużycie tokenów", {
      model,
      images: images.length,
      fromCache: images.length - pending.length,
      sent: pending.length,
      requests: usage.requests,
      uncachedInputTokens: usage.uncachedInputTokens,
      outputTokens: usage.outputTokens,
      costUsd: Number(costUsd.toFixed(5)),
    });
  }
  return { images: result, usage, costUsd };
}
