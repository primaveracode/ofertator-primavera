/**
 * Web Worker „Poprawy miniatur": pobiera mały wariant zdjęcia z serwera
 * Allegro, dekoduje go i liczy heurystyki tła oraz pHash — POZA głównym
 * wątkiem przeglądarki (lekcja z Duplikatów: praca na 5000 ofert w głównym
 * wątku blokowała interfejs, docs/PERFORMANCE_AUDIT.md).
 *
 * `a.allegroimg.com` ma `Access-Control-Allow-Origin: *`, więc piksele da się
 * odczytać z canvasu (sprawdzone 2026-10-06).
 *
 * Protokół:
 *   → { type: "jobs", jobs: [{ id, url }] }   dokłada zadania do kolejki
 *   → { type: "cancel" }                      czyści kolejkę (trwające kończą się)
 *   ← { type: "result", id, ok: true, bg, whiteShare, phash }
 *   ← { type: "result", id, ok: false, error }
 */
import { perceptualHash } from "@/lib/image-phash";
import { HEURISTICS_CONFIG } from "@/lib/thumbnail-config";
import { analyzeBackground, type BackgroundClass } from "@/lib/thumbnail-heuristics";

export interface WorkerJob {
  id: string;
  url: string;
}

export type WorkerResult =
  | { type: "result"; id: string; ok: true; bg: BackgroundClass; whiteShare: number; phash: string }
  | { type: "result"; id: string; ok: false; error: string };

type Incoming = { type: "jobs"; jobs: WorkerJob[] } | { type: "cancel" };

/** Równoległe pobrania — małe pliki (2–8 kB), ograniczeniem jest sieć, nie CPU. */
const CONCURRENCY = 12;
const FETCH_TIMEOUT_MS = 20_000;

const ctx = self as unknown as {
  postMessage(message: WorkerResult): void;
  onmessage: ((event: MessageEvent<Incoming>) => void) | null;
};

const queue: WorkerJob[] = [];
let active = 0;

async function decode(url: string): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const res = await fetch(url, { mode: "cors", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g) throw new Error("brak kontekstu 2D");
    g.drawImage(bitmap, 0, 0);
    const img = g.getImageData(0, 0, bitmap.width, bitmap.height);
    return { data: img.data, width: img.width, height: img.height };
  } finally {
    bitmap.close();
  }
}

async function run(job: WorkerJob): Promise<void> {
  let lastError = "";
  // Jedna powtórka — chwilowy błąd sieci nie powinien dawać „nie sprawdzono".
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const img = await decode(job.url);
      const stats = analyzeBackground(img, HEURISTICS_CONFIG);
      ctx.postMessage({
        type: "result",
        id: job.id,
        ok: true,
        bg: stats.bgClass,
        whiteShare: stats.whiteShareOfBackground,
        phash: perceptualHash(img),
      });
      return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  ctx.postMessage({ type: "result", id: job.id, ok: false, error: `Nie udało się odczytać zdjęcia (${lastError}).` });
}

function pump(): void {
  while (active < CONCURRENCY && queue.length > 0) {
    const job = queue.shift() as WorkerJob;
    active++;
    void run(job).finally(() => {
      active--;
      pump();
    });
  }
}

ctx.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "cancel") {
    queue.length = 0;
    return;
  }
  if (msg.type === "jobs") {
    // 🔴 Pętla, NIE `queue.push(...msg.jobs)`: w wątku roboczym Chromium rozwinięcie
    // ≥ 65 000 argumentów rzuca „Maximum call stack size exceeded” (sprawdzone 2026-10-07,
    // Chrome 152). Tryb dokładny na koncie ~19 tys. ofert wysyłał 74 747 zdjęć galerii
    // naraz — wyjątek gubił całą paczkę i skan czekał bez końca na wyniki.
    for (const job of msg.jobs) queue.push(job);
    pump();
  }
};
