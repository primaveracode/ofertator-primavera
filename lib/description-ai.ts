/**
 * Edycja opisów MODELEM ANTHROPIC — WYWOŁYWANA WYŁĄCZNIE PO STRONIE SERWERA.
 *
 * Po co tryb z API: tylko model potrafi zrozumieć polecenie w rodzaju „skróć
 * akapit o wysyłce i dopisz zdanie o próbkach", jednocześnie ROZPOZNAJĄC nazwę
 * produktu, linię i kolor i zostawiając je w spokoju. Tryb bez API robi to
 * mechanicznie, wg reguł.
 *
 * TRZY BARIERY, które model musi przejść (żadna nie jest po stronie promptu):
 *
 *  1. STRUKTURA — model nie dostaje obrazów ani sekcji do przestawiania. Widzi
 *     wyłącznie ponumerowane elementy TEXT i może zwrócić nowy HTML dla
 *     wybranych numerów. Nie ma więc technicznej możliwości usunięcia obrazu,
 *     przestawienia sekcji ani zmiany kolejności.
 *  2. FORMAT — każdy zwrócony HTML przechodzi przez normalizację do podzbioru
 *     Allegro (`normalizeDescriptionHtml`), a potem przez walidację przed
 *     zapisem. Model nie może wprowadzić `<div>`, `style=` ani linku.
 *  3. WARIANTY — chronione frazy (nazwa, linia, kolor) są weryfikowane po
 *     edycji (`findLostPhrases` w warstwie API). Zniknięcie frazy = odrzucenie
 *     oferty, nie „ciche" zapisanie.
 *
 * Klucz API czytamy z konfiguracji (`resolveApiKey`) — nigdy z kodu.
 */
import {
  acceptsTemperature,
  DEFAULT_DESCRIPTION_MODEL_ID,
  isAllowedDescriptionModel,
  thinkingParams,
} from "@/config/models";
import { normalizeDescriptionHtml } from "@/lib/allegro-description-html";
import { AnthropicError, resolveApiKey } from "@/lib/anthropic";
import type { AllegroDescription } from "@/types";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

const MAX_RETRIES = 3;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 529]);
/** Opis bywa długi — limit z zapasem, żeby odpowiedź nie została obcięta. */
const MAX_TOKENS = 8192;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Zwraca model do użycia: wskazany z UI, o ile jest na białej liście.
 * Nie ufamy identyfikatorowi z przeglądarki — inaczej dałoby się wymusić
 * dowolny, znacznie droższy model.
 */
export function resolveDescriptionModel(requested?: string): string {
  const id = requested?.trim();
  return id && isAllowedDescriptionModel(id) ? id : DEFAULT_DESCRIPTION_MODEL_ID;
}

// ---- Prompt ------------------------------------------------------------------

const HTML_RULES = `DOZWOLONY HTML — to jedyne znaczniki, jakie Allegro przyjmuje w opisie:
<h1>, <h2>, <p>, <b>, <ul>, <ol>, <li>, <br>

ZABRONIONE (odrzucenie całego opisu przez Allegro):
- <strong> (używaj <b>), <em>, <i>, <u>, <span>, <div>, <table>, <a>, <img>,
- JAKIEKOLWIEK atrybuty: style, class, id, href, target,
- style inline, kolory, czcionki, obrazki w treści tekstu.

ZASADY BUDOWY TREŚCI:
- Cały tekst musi być w blokach: <p>, <h1>, <h2>, <ul>, <ol>. Nie zostawiaj
  tekstu „luzem", poza blokiem.
- W <ul>/<ol> mogą być wyłącznie elementy <li>.
- <b> i <br> mogą wystąpić tylko wewnątrz <p>, <h1>, <h2> lub <li>.
- Nie dodawaj białych znaków ani wcięć między znacznikami.`;

const VARIANT_RULES = `OCHRONA WARIANTÓW — NAJWAŻNIEJSZA ZASADA:
Te oferty to bardzo często TEN SAM produkt w różnych kolorach i liniach. Różni
je wyłącznie nazwa produktu, linia i kolor. Masowa edycja NIE MOŻE ich ujednolicić.

Dlatego:
- NIE zmieniaj, NIE tłumacz i NIE ujednolicaj nazwy produktu, nazwy linii ani
  nazwy koloru. Przepisz je znak w znak, w tej samej odmianie.
- NIE zmieniaj treści nagłówków <h1> i <h2>, jeśli zawierają nazwę, linię lub kolor.
- NIE podmieniaj pojemności, gramatury, indeksów ani kodów produktu.
- Jeśli polecenie użytkownika kolidowałoby z powyższym (np. „ustaw wszędzie
  nazwę X"), zastosuj je do POZOSTAŁEJ treści, a nazwę/linię/kolor zostaw bez zmian,
  i napisz o tym w polu "uwagi".`;

const OUTPUT_RULES = `ODPOWIADAJ WYŁĄCZNIE obiektem JSON — bez wstępu, bez komentarzy, bez bloku kodu:
{
  "elementy": [ { "i": <numer elementu>, "html": "<nowa treść HTML tego elementu>" } ],
  "nowe_sekcje": [ "<html nowej sekcji>" ],
  "uwagi": "jedno–dwa zdania po polsku: co zmieniono i czego nie ruszono"
}

Zasady wypełniania:
- W "elementy" umieść TYLKO te elementy, które faktycznie zmieniasz. Elementy
  niewymienione zostaną zachowane bez zmian — to jest pożądane.
- "html" to PEŁNA nowa treść danego elementu (nie fragment, nie różnica).
- "nowe_sekcje" wypełniaj tylko wtedy, gdy użytkownik prosi o DODANIE nowej
  treści, której nie da się wpleść w istniejące elementy. Zwykle pusta tablica.
- Jeśli polecenie nie dotyczy tej oferty (nie ma czego zmienić), zwróć puste
  "elementy" i puste "nowe_sekcje" oraz wyjaśnienie w "uwagi". To poprawna odpowiedź.
- Nie zmieniaj niczego, o co użytkownik nie prosił. Nie „poprawiaj" stylu,
  interpunkcji ani kolejności treści z własnej inicjatywy.`;

function buildSystemPrompt(protectedPhrases: string[]): string {
  const frozen = protectedPhrases.length
    ? `FRAZY BEZWZGLĘDNIE CHRONIONE w tej ofercie (muszą wystąpić w wyniku dokładnie tak jak teraz):
${protectedPhrases.map((p) => `- „${p}"`).join("\n")}`
    : `Dla tej oferty nie wskazano konkretnych fraz chronionych — tym uważniej sam
rozpoznaj nazwę produktu, linię i kolor i zostaw je bez zmian.`;

  return `Jesteś redaktorem opisów ofert Allegro dla sklepu z perfumami i kosmetykami.
Twoim zadaniem jest wprowadzić DOKŁADNIE tę zmianę, o którą prosi użytkownik —
i nic więcej.

${VARIANT_RULES}

${frozen}

${HTML_RULES}

${OUTPUT_RULES}`;
}

// ---- Wywołanie modelu --------------------------------------------------------

interface AiEditPayload {
  elementy: Array<{ i: number; html: string }>;
  nowe_sekcje: string[];
  uwagi: string;
}

/** Rozpoznaje odmowę modelu — musi trafić do UI jako BŁĄD, nie jako „brak zmian". */
function looksLikeRefusal(text: string): boolean {
  const t = text.toLowerCase();
  return [
    "nie mogę",
    "nie moge",
    "i can't",
    "i cannot",
    "i'm unable",
    "i am unable",
    "unable to help",
    "unable to assist",
    "nie jestem w stanie",
    "odmawiam",
    "acceptable use",
  ].some((needle) => t.includes(needle));
}

function parseAiPayload(text: string): AiEditPayload | null {
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  const candidates = [cleaned];
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(cleaned.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const data = JSON.parse(candidate) as Record<string, unknown>;
      const rawItems = Array.isArray(data.elementy) ? data.elementy : [];
      const elementy: AiEditPayload["elementy"] = [];
      for (const raw of rawItems) {
        const entry = (raw ?? {}) as { i?: unknown; html?: unknown };
        const index = Number(entry.i);
        if (!Number.isInteger(index) || index < 0) continue;
        if (typeof entry.html !== "string") continue;
        elementy.push({ i: index, html: entry.html });
      }
      const nowe = Array.isArray(data.nowe_sekcje)
        ? data.nowe_sekcje.filter((s): s is string => typeof s === "string")
        : [];
      return {
        elementy,
        nowe_sekcje: nowe,
        uwagi: typeof data.uwagi === "string" ? data.uwagi : "",
      };
    } catch {
      // spróbuj następnego kandydata
    }
  }
  return null;
}

export interface AiEditInput {
  description: AllegroDescription;
  offerName: string;
  instruction: string;
  model?: string;
  protectedPhrases: string[];
}

export interface AiEditOutput {
  description: AllegroDescription;
  warnings: string[];
  note: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  changedItems: number;
}

/**
 * Przepuszcza opis jednej oferty przez model i składa nową wersję.
 * Rzuca `AnthropicError`, gdy nie da się uzyskać wiarygodnego wyniku — awaria
 * NIGDY nie może udawać „brak zmian" (to była realna pułapka w analizie zdjęć).
 */
/**
 * Błąd PO opłaconym wywołaniu (odmowa, obcięcie, zły JSON) — tokeny zostały
 * zużyte i UI ma je doliczyć do kosztu, inaczej licznik zaniżał rachunek.
 */
export interface PaidFailureUsage {
  inputTokens: number;
  outputTokens: number;
}
export function usageOfFailure(err: unknown): PaidFailureUsage | null {
  const u = (err as { paidUsage?: PaidFailureUsage })?.paidUsage;
  return u && typeof u.inputTokens === "number" ? u : null;
}
function withUsage<E extends Error>(err: E, inputTokens: number, outputTokens: number): E {
  (err as unknown as { paidUsage: PaidFailureUsage }).paidUsage = { inputTokens, outputTokens };
  return err;
}

export async function editDescriptionWithAi(
  input: AiEditInput,
): Promise<AiEditOutput> {
  const apiKey = await resolveApiKey();
  const model = resolveDescriptionModel(input.model);
  const warnings: string[] = [];

  // Model widzi TYLKO elementy tekstowe — numeracja jest globalna i stabilna,
  // bo indeksujemy wszystkie itemy opisu (obrazy zajmują swoje numery, ale ich
  // nie pokazujemy, więc nie da się ich „przypadkiem" nadpisać).
  const flat: Array<{ index: number; sectionIndex: number; itemIndex: number; content: string }> = [];
  let counter = 0;
  input.description.sections.forEach((section, si) => {
    section.items.forEach((item, ii) => {
      const index = counter++;
      if (item.type === "TEXT") {
        flat.push({ index, sectionIndex: si, itemIndex: ii, content: item.content });
      }
    });
  });

  if (flat.length === 0) {
    return {
      description: input.description,
      warnings: ["Opis nie ma elementów tekstowych — model nie miał czego zmieniać."],
      note: "",
      model,
      inputTokens: 0,
      outputTokens: 0,
      changedItems: 0,
    };
  }

  const elementsForModel = flat.map((f) => ({ i: f.index, html: f.content }));
  const userMessage = `NAZWA OFERTY (nie zmieniaj jej, służy do rozpoznania produktu, linii i koloru):
${input.offerName || "(brak nazwy)"}

POLECENIE UŻYTKOWNIKA (wykonaj dokładnie to i tylko to):
${input.instruction}

ELEMENTY TEKSTOWE OPISU (JSON, „i" to numer elementu, „html" to jego aktualna treść):
${JSON.stringify(elementsForModel, null, 1)}

Zwróć wyłącznie obiekt JSON w ustalonym formacie.`;

  // Prompt caching świadomie POMINIĘTY: prompt systemowy ma tu ~700–900 tokenów,
  // czyli poniżej progu cache'owania, a treść (opis) jest inna dla każdej oferty.
  const payload = {
    model,
    max_tokens: MAX_TOKENS,
    // Sonnet 5 i Opus 4.8 z listy odrzucają niedomyślne `temperature` (400).
    ...(acceptsTemperature(model) ? { temperature: 0.2 } : {}),
    // Myślenie wyłączone (Haiku 5.5, Sonnet 5/5.5) albo najniższy wysiłek (Opus 5.5) — patrz config/models.ts.
    ...thinkingParams(model),
    system: buildSystemPrompt(input.protectedPhrases),
    messages: [{ role: "user", content: userMessage }],
  };

  let attempt = 0;
  while (true) {
    let res: Response;
    try {
      res = await fetch(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
        },
        body: JSON.stringify(payload),
      });
    } catch {
      if (attempt < MAX_RETRIES) {
        attempt++;
        await sleep(500 * attempt);
        continue;
      }
      throw new AnthropicError(
        "Błąd połączenia z Anthropic API przy edycji opisu.",
        502,
        "network_error",
      );
    }

    if (res.ok) {
      const data = await res.json();
      const parts: unknown[] = Array.isArray(data?.content) ? data.content : [];
      const stopReason = String(data?.stop_reason ?? "");
      const inputTokens = Number(data?.usage?.input_tokens ?? 0);
      const outputTokens = Number(data?.usage?.output_tokens ?? 0);
      const text = parts
        .filter(
          (p): p is { type: string; text: string } =>
            !!p &&
            typeof p === "object" &&
            (p as { type?: string }).type === "text" &&
            typeof (p as { text?: unknown }).text === "string",
        )
        .map((p) => p.text)
        .join("\n");

      const parsed = parseAiPayload(text);
      if (!parsed) {
        console.error("[description-ai] Brak poprawnego JSON-a od modelu", {
          model,
          stopReason,
          textPreview: text.slice(0, 400),
        });
        if (stopReason === "refusal" || looksLikeRefusal(text)) {
          throw withUsage(
            new AnthropicError(
              "Model odmówił edycji tego opisu (polityka treści). Wymaga ręcznej zmiany.",
              422,
              "model_refusal",
            ),
            inputTokens,
            outputTokens,
          );
        }
        if (stopReason === "max_tokens") {
          throw withUsage(
            new AnthropicError(
              "Odpowiedź modelu została obcięta (limit tokenów) — opis jest za długi na jedno wywołanie.",
              502,
              "truncated_output",
            ),
            inputTokens,
            outputTokens,
          );
        }
        throw withUsage(
          new AnthropicError(
            text.trim()
              ? `Model nie zwrócił poprawnego JSON-a: „${text.slice(0, 120)}…"`
              : "Model nie zwrócił treści z nową wersją opisu.",
            502,
            "bad_model_output",
          ),
          inputTokens,
          outputTokens,
        );
      }

      return {
        ...applyAiPayload(input.description, flat, parsed, warnings),
        note: parsed.uwagi,
        model,
        inputTokens,
        outputTokens,
      };
    }

    if (RETRYABLE_STATUS.has(res.status) && attempt < MAX_RETRIES) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter, 30) * 1000
          : 800 * (attempt + 1);
      attempt++;
      await sleep(waitMs);
      continue;
    }

    let detail = res.statusText;
    try {
      const err = await res.json();
      detail = (err as { error?: { message?: string } })?.error?.message || detail;
    } catch {
      // zostaje statusText
    }
    throw new AnthropicError(
      `Błąd Anthropic API (${res.status}) przy edycji opisu: ${detail}`,
      res.status,
      "anthropic_error",
    );
  }
}

/**
 * Wstawia treści od modelu na właściwe miejsca. Zmienia WYŁĄCZNIE elementy TEXT
 * o numerach, które model zwrócił — struktura, kolejność i obrazy pozostają
 * dokładnie takie, jakie były.
 */
function applyAiPayload(
  original: AllegroDescription,
  flat: Array<{ index: number; sectionIndex: number; itemIndex: number }>,
  payload: AiEditPayload,
  warnings: string[],
): { description: AllegroDescription; warnings: string[]; changedItems: number } {
  const byIndex = new Map(flat.map((f) => [f.index, f]));
  const sections = original.sections.map((s) => ({ items: [...s.items] }));
  let changedItems = 0;

  for (const entry of payload.elementy) {
    const place = byIndex.get(entry.i);
    if (!place) {
      warnings.push(
        `Model zwrócił treść dla nieistniejącego elementu nr ${entry.i} — pominięto.`,
      );
      continue;
    }
    const target = sections[place.sectionIndex].items[place.itemIndex];
    if (!target || target.type !== "TEXT") {
      warnings.push(`Element nr ${entry.i} nie jest tekstem — pominięto.`);
      continue;
    }
    const { html, notes } = normalizeDescriptionHtml(entry.html);
    if (!html) {
      warnings.push(
        `Model zwrócił pustą treść dla elementu nr ${entry.i} — zachowano oryginał.`,
      );
      continue;
    }
    if (notes.length > 0) {
      warnings.push(
        `Element nr ${entry.i}: poprawiono HTML od modelu (${notes.slice(0, 2).join(" ")})`,
      );
    }
    if (html !== target.content) {
      sections[place.sectionIndex].items[place.itemIndex] = {
        type: "TEXT",
        content: html,
      };
      changedItems++;
    }
  }

  for (const raw of payload.nowe_sekcje) {
    const { html, notes } = normalizeDescriptionHtml(raw);
    if (!html) continue;
    if (notes.length > 0) {
      warnings.push(`Nowa sekcja: poprawiono HTML od modelu (${notes.slice(0, 2).join(" ")})`);
    }
    sections.push({ items: [{ type: "TEXT", content: html }] });
    changedItems++;
  }

  return { description: { sections }, warnings, changedItems };
}
