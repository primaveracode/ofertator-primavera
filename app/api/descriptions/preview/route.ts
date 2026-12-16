import { NextRequest, NextResponse } from "next/server";

import { isAllowedDescriptionModel } from "@/config/models";
import { AllegroError, getConnectionStatus } from "@/lib/allegro";
import { normalizeDescriptionHtml } from "@/lib/allegro-description-html";
import { AnthropicError } from "@/lib/anthropic";
import {
  editDescriptionWithAi,
  resolveDescriptionModel,
  usageOfFailure,
} from "@/lib/description-ai";
import { diffDescriptions, hasChanges } from "@/lib/description-diff";
import {
  applyDescriptionOperations,
  collectHeadingTexts,
  collectProtectedPhrases,
  DEFAULT_PROTECTION,
  findLostPhrases,
} from "@/lib/description-edit";
import {
  LAYOUT_ORDER,
  resizeTexts,
  validateTemplate,
} from "@/lib/description-template";
import { descriptionFingerprint } from "@/lib/description-fingerprint";
import {
  collectImageUrls,
  countDescription,
  getOfferDescription,
  validateDescriptionPayload,
} from "@/lib/offer-description";
import type {
  AllegroDescription,
  ApiErrorBody,
  DescriptionOperation,
  DescriptionPreviewItem,
  DescriptionPreviewRequest,
  DescriptionPreviewResponse,
  DescriptionProtection,
  DescriptionTemplate,
  TemplateSection,
} from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Ile ofert na jedno żądanie. UI woła po jednej — daje to dokładny progres,
 * możliwość przerwania i (w trybie AI) kontrolę kosztu w trakcie.
 */
const MAX_OFFERS_PER_REQUEST = 5;

/** Limit polecenia dla modelu — leci przy KAŻDEJ ofercie, więc mnoży koszt. */
const MAX_INSTRUCTION_CHARS = 4000;

/** Budżet czasu pod `maxDuration` — oferty bez czasu: „nie podjęto próby". */
const TIME_BUDGET_MS = 250_000;

/**
 * POST /api/descriptions/preview
 *
 * Liczy proponowaną wersję opisu dla wskazanych ofert i NIC nie zapisuje.
 * To jest tryb próbny (dry-run) całej funkcji: pobieramy opisy z Allegro,
 * stosujemy zmianę, walidujemy format i zwracamy „przed → po" do zatwierdzenia.
 * Zapis odbywa się osobnym żądaniem (`/api/descriptions/apply`) — dopiero po
 * akceptacji przez użytkownika.
 */
export async function POST(req: NextRequest) {
  let body: DescriptionPreviewRequest;
  try {
    body = (await req.json()) as DescriptionPreviewRequest;
  } catch {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieprawidłowe dane wejściowe (oczekiwano JSON)." },
      { status: 400 },
    );
  }

  const offerIds = Array.from(
    new Set(
      (Array.isArray(body?.offerIds) ? body.offerIds : [])
        .map((s) => String(s).trim())
        .filter((s) => /^\d+$/.test(s)),
    ),
  );

  if (offerIds.length > MAX_OFFERS_PER_REQUEST) {
    // Ciche ucięcie wyglądałoby jak podgląd wszystkich ofert (zasada domu nr 5).
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Za dużo ofert w jednym żądaniu (${offerIds.length}, limit ${MAX_OFFERS_PER_REQUEST}) — wyślij je paczkami.`,
        code: "too_many_offers",
      },
      { status: 400 },
    );
  }

  if (offerIds.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Brak prawidłowych ID ofert." },
      { status: 400 },
    );
  }

  const mode = body?.mode === "ai" ? "ai" : "manual";
  const operations = sanitizeOperations(body?.operations);
  const instruction = String(body?.instruction ?? "").trim();
  const protection: DescriptionProtection = {
    ...DEFAULT_PROTECTION,
    ...(body?.protection ?? {}),
    frozenPhrases: cleanList(body?.protection?.frozenPhrases),
    frozenRegexes: cleanList(body?.protection?.frozenRegexes),
  };

  if (mode === "manual" && operations.length === 0) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Nie zdefiniowano żadnej zmiany (dodaj regułę zamiany lub treść sekcji)." },
      { status: 400 },
    );
  }

  // Szablon sprawdzamy RAZ, przed pobraniem czegokolwiek z Allegro — inaczej
  // ten sam problem powtarzałby się w raporcie każdej oferty.
  const layoutOp = operations.find((op) => op.type === "layoutTemplate");
  if (layoutOp?.template) {
    const problems = validateTemplate(layoutOp.template);
    if (problems.length > 0) {
      return NextResponse.json<ApiErrorBody>(
        {
          error: `Szablon wymaga poprawek: ${problems.slice(0, 3).join(" • ")}`,
          code: "invalid_template",
        },
        { status: 400 },
      );
    }
  }
  if (instruction.length > MAX_INSTRUCTION_CHARS) {
    return NextResponse.json<ApiErrorBody>(
      {
        error: `Polecenie dla modelu ma ${instruction.length} znaków (limit ${MAX_INSTRUCTION_CHARS}) — skróć je.`,
        code: "instruction_too_long",
      },
      { status: 400 },
    );
  }
  if (mode === "ai" && instruction.length < 5) {
    return NextResponse.json<ApiErrorBody>(
      { error: "Opisz polecenie dla modelu (co dokładnie zmienić w opisach)." },
      { status: 400 },
    );
  }

  try {
    let accountId = body.accountId;
    if (!accountId) {
      const status = await getConnectionStatus();
      accountId = status.activeId ?? undefined;
    }
    if (!accountId) {
      return NextResponse.json<ApiErrorBody>(
        { error: "Nie wybrano konta Allegro.", code: "no_account" },
        { status: 400 },
      );
    }

    const items: DescriptionPreviewItem[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    // Model spoza białej listy = odmowa, nie cicha podmiana na domyślny (audyt 10.12, D8; jak 04 i 08).
    const requestedModel = String(body?.model ?? "").trim();
    if (mode === "ai" && requestedModel && !isAllowedDescriptionModel(requestedModel)) {
      return NextResponse.json<ApiErrorBody>(
        { error: `Model „${requestedModel.slice(0, 80)}” nie jest dozwolony do edycji opisów.`, code: "model_not_allowed" },
        { status: 400 },
      );
    }
    const model = mode === "ai" ? resolveDescriptionModel(body.model) : undefined;

    const deadline = Date.now() + TIME_BUDGET_MS;
    for (const offerId of offerIds) {
      if (Date.now() > deadline) {
        items.push({
          offerId,
          name: "",
          ok: false,
          changed: false,
          original: null,
          proposed: null,
          diffs: [],
          textItems: 0,
          imageItems: 0,
          protectedPhrases: [],
          lostPhrases: [],
          okIfPhraseLossAccepted: false,
          warnings: [],
          error: "Nie podjęto próby (limit czasu żądania) — przygotuj podgląd tej oferty ponownie.",
        });
        continue;
      }
      try {
        items.push(
          await previewOne({
            accountId,
            offerId,
            mode,
            operations,
            instruction,
            protection,
            model,
            normalizeUntouched: body?.normalizeUntouched === true,
            onUsage: (input, output) => {
              inputTokens += input;
              outputTokens += output;
            },
          }),
        );
      } catch (err) {
        // Wywołanie było płatne mimo błędu (odmowa, zły JSON) — doliczamy tokeny.
        const paid = usageOfFailure(err);
        if (paid) {
          inputTokens += paid.inputTokens;
          outputTokens += paid.outputTokens;
        }
        // Jedna oferta nie może zatrzymać pozostałych — raport per oferta.
        items.push({
          offerId,
          name: "",
          ok: false,
          changed: false,
          original: null,
          proposed: null,
          diffs: [],
          textItems: 0,
          imageItems: 0,
          protectedPhrases: [],
          lostPhrases: [],
          okIfPhraseLossAccepted: false,
          warnings: [],
          error:
            err instanceof AllegroError || err instanceof AnthropicError
              ? err.message
              : "Nie udało się przygotować zmiany dla tej oferty.",
        });
      }
    }

    return NextResponse.json<DescriptionPreviewResponse>({
      items,
      mode,
      model,
      inputTokens,
      outputTokens,
    });
  } catch (err) {
    if (err instanceof AllegroError || err instanceof AnthropicError) {
      return NextResponse.json<ApiErrorBody>(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return NextResponse.json<ApiErrorBody>(
      { error: "Nieoczekiwany błąd podczas przygotowania podglądu zmian." },
      { status: 500 },
    );
  }
}

interface PreviewOneArgs {
  accountId: string;
  offerId: string;
  mode: "manual" | "ai";
  operations: DescriptionOperation[];
  instruction: string;
  protection: DescriptionProtection;
  model?: string;
  normalizeUntouched: boolean;
  onUsage: (inputTokens: number, outputTokens: number) => void;
}

/** Przygotowuje propozycję zmiany dla JEDNEJ oferty (bez zapisu). */
async function previewOne(args: PreviewOneArgs): Promise<DescriptionPreviewItem> {
  const info = await getOfferDescription(args.accountId, args.offerId);
  const counts = countDescription(info.description);
  const base: Omit<
    DescriptionPreviewItem,
    "ok" | "changed" | "okIfPhraseLossAccepted"
  > = {
    offerId: info.offerId,
    name: info.name,
    status: info.status,
    original: info.description,
    proposed: null,
    diffs: [],
    textItems: counts.textItems,
    imageItems: counts.imageItems,
    protectedPhrases: [],
    lostPhrases: [],
    warnings: [],
    // Odcisk opisu, na którym liczymy podgląd — zapis sprawdzi, czy w Allegro
    // nadal jest ten sam opis (inaczej nadpisałby zmianę zrobioną w międzyczasie).
    baseFingerprint: descriptionFingerprint(info.description),
  };

  if (info.unsupported) {
    return {
      ...base,
      ok: false,
      changed: false,
      okIfPhraseLossAccepted: false,
      error: info.unsupported,
    };
  }

  // Oferta bez opisu: da się go DODAĆ, ale tylko operacją, która tworzy treść.
  const createsContent = args.operations.some(
    (op) => op.type === "addSection" || op.type === "template",
  );
  let original = info.description;
  if (!original) {
    if (args.mode === "manual" && createsContent) {
      original = { sections: [] };
    } else {
      return {
        ...base,
        ok: false,
        changed: false,
        okIfPhraseLossAccepted: false,
        error: "Oferta nie ma opisu — nie ma czego zmieniać.",
      };
    }
  }

  const warnings: string[] = [];
  const protectedPhrases = collectProtectedPhrases(
    original,
    info.name,
    args.protection,
  );
  let proposed: AllegroDescription;
  let aiNote: string | undefined;

  if (args.mode === "ai") {
    // Model dostaje też teksty nagłówków — w trybie bez API są pomijane
    // strukturalnie, tu trzeba je wskazać wprost i potem zweryfikować.
    const aiProtected = Array.from(
      new Set([
        ...protectedPhrases,
        ...(args.protection.freezeHeadings ? collectHeadingTexts(original) : []),
      ]),
    );
    const out = await editDescriptionWithAi({
      description: original,
      offerName: info.name,
      instruction: args.instruction,
      model: args.model,
      protectedPhrases: aiProtected,
    });
    proposed = out.description;
    aiNote = out.note || undefined;
    warnings.push(...out.warnings);
    args.onUsage(out.inputTokens, out.outputTokens);
  } else {
    const out = applyDescriptionOperations({
      description: original,
      offerName: info.name,
      operations: args.operations,
      protection: args.protection,
    });
    proposed = out.description;
    warnings.push(...out.warnings);
  }

  // Opcjonalnie: napraw HTML również w sekcjach, których zmiana nie dotyczyła.
  // DOMYŚLNIE WYŁĄCZONE — bez tego nietknięte treści wracają do Allegro bajt
  // w bajt takie, jakie przyszły (zasada wierności round-trip).
  if (args.normalizeUntouched) {
    const fixed = normalizeUntouchedItems(proposed);
    proposed = fixed.description;
    if (fixed.fixedCount > 0) {
      warnings.push(
        `Poprawiono niezgodny z Allegro HTML w ${fixed.fixedCount} sekcjach, których zmiana nie dotyczyła.`,
      );
    }
  }

  const diffs = diffDescriptions(original, proposed);
  const changed = hasChanges(diffs);

  // Ochrona wariantów — sprawdzana ZAWSZE, blokuje zapis tylko gdy włączona.
  const lost = findLostPhrases(original, proposed, protectedPhrases);
  let ok = true;
  /**
   * To samo co `ok`, ale BEZ bramki utraty chronionych fraz. Rozdzielenie jest
   * potrzebne, żeby UI mógł zaproponować „zapisz mimo utraty frazy" dla jednej
   * oferty, nie osłabiając ochrony pozostałych. Bramki twarde (zmiana obrazów,
   * format Allegro) zerują OBA warunki — ich użytkownik nadpisać nie może,
   * a `/api/descriptions/apply` sprawdza je jeszcze raz po stronie serwera.
   */
  let okIgnoringPhraseLoss = true;
  if (lost.length > 0) {
    const msg = `Zmiana usunęła chronione fragmenty: ${lost.slice(0, 5).map((p) => `„${p}"`).join(", ")}${lost.length > 5 ? "…" : ""}.`;
    if (args.protection.verifyAfterEdit) {
      warnings.push(`${msg} Oferta NIE zostanie zapisana (weryfikacja ochrony wariantów).`);
      ok = false;
    } else {
      warnings.push(`${msg} Weryfikacja ochrony jest wyłączona — sprawdź podgląd ręcznie.`);
    }
  }

  // Obrazy muszą przejść przez edycję bez zmian (liczba i kolejność).
  const beforeImages = collectImageUrls(original);
  const afterImages = collectImageUrls(proposed);
  if (
    beforeImages.length !== afterImages.length ||
    beforeImages.some((u, i) => u !== afterImages[i])
  ) {
    warnings.push("Propozycja zmienia obrazy w opisie — zapis zablokowany.");
    ok = false;
    okIgnoringPhraseLoss = false;
  }

  // Walidacja formatu Allegro — ostatnia bramka przed pokazaniem „można zapisać".
  if (changed) {
    const problems = validateDescriptionPayload(proposed, beforeImages);
    if (problems.length > 0) {
      warnings.push(...problems.slice(0, 5).map((p) => `Format Allegro: ${p}`));
      ok = false;
      okIgnoringPhraseLoss = false;
    }
  }

  const proposedCounts = countDescription(proposed);
  return {
    ...base,
    original,
    proposed,
    diffs,
    changed,
    ok: ok && changed,
    okIfPhraseLossAccepted: okIgnoringPhraseLoss && changed,
    textItems: proposedCounts.textItems,
    imageItems: proposedCounts.imageItems,
    protectedPhrases,
    lostPhrases: lost,
    warnings,
    aiNote,
  };
}

/** Kanonizuje HTML wszystkich elementów TEXT (tryb „napraw też nietknięte"). */
function normalizeUntouchedItems(description: AllegroDescription): {
  description: AllegroDescription;
  fixedCount: number;
} {
  let fixedCount = 0;
  const sections = description.sections.map((section) => ({
    items: section.items.map((item) => {
      if (item.type !== "TEXT") return item;
      const { html } = normalizeDescriptionHtml(item.content);
      if (!html || html === item.content) return item;
      fixedCount++;
      return { type: "TEXT" as const, content: html };
    }),
  }));
  return { description: { sections }, fixedCount };
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => String(v ?? "").trim())
    .filter((v) => v.length > 0)
    .slice(0, 50);
}

/** Odsiewa operacje bez sensownej treści (UI może przysłać puste wiersze formularza). */
function sanitizeOperations(value: unknown): DescriptionOperation[] {
  if (!Array.isArray(value)) return [];
  const out: DescriptionOperation[] = [];
  for (const raw of value.slice(0, 20)) {
    const op = (raw ?? {}) as DescriptionOperation;
    switch (op.type) {
      case "replace":
        if (String(op.find ?? "").length > 0) {
          out.push({
            type: "replace",
            find: String(op.find),
            replaceWith: String(op.replaceWith ?? ""),
            useRegex: op.useRegex === true,
            caseSensitive: op.caseSensitive === true,
            wholeWord: op.wholeWord === true,
          });
        }
        break;
      case "addSection":
        if (String(op.html ?? "").trim().length > 0) {
          out.push({
            type: "addSection",
            html: String(op.html),
            position: op.position === "start" ? "start" : "end",
          });
        }
        break;
      case "replaceSection":
        if (
          String(op.html ?? "").trim().length > 0 &&
          String(op.matchPhrase ?? "").trim().length > 0
        ) {
          out.push({
            type: "replaceSection",
            html: String(op.html),
            matchPhrase: String(op.matchPhrase),
          });
        }
        break;
      case "template":
        if (String(op.html ?? "").trim().length > 0) {
          out.push({ type: "template", html: String(op.html) });
        }
        break;
      case "layoutTemplate": {
        const template = sanitizeTemplate(op.template);
        if (template) out.push({ type: "layoutTemplate", template });
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * Przepisuje szablon z przeglądarki na zaufaną strukturę: dozwolone układy,
 * właściwa liczba slotów tekstowych, rozsądny limit sekcji. Treść HTML jest
 * normalizowana dopiero przy zastosowaniu szablonu.
 */
function sanitizeTemplate(value: unknown): DescriptionTemplate | null {
  const sections = (value as DescriptionTemplate | undefined)?.sections;
  if (!Array.isArray(sections) || sections.length === 0) return null;

  const out: TemplateSection[] = [];
  for (const raw of sections.slice(0, 40)) {
    const section = (raw ?? {}) as Partial<TemplateSection>;
    const layout =
      section.layout && LAYOUT_ORDER.includes(section.layout)
        ? section.layout
        : "TEXT";
    const texts = Array.isArray(section.texts)
      ? section.texts.map((t) => String(t ?? ""))
      : [];
    out.push({
      key: String(section.key ?? out.length),
      layout,
      texts: resizeTexts(texts, layout),
    });
  }
  return out.length > 0 ? { sections: out } : null;
}
