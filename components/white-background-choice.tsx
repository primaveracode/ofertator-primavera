"use client";

/**
 * „Poprawa miniatur” — ETAP 3: zdjęcia dodawane RĘCZNIE (21.10).
 *
 * Ten sam potok co w zakładce 08 (wykrywacz tła + Worker wymiany tła z kontrolą
 * jakości), podpięty tam, gdzie użytkownik sam wgrywa zdjęcie:
 *  - 04 · podmiana zdjęcia w galerii i w opisie,
 *  - 07 · zdjęcie bloku.
 *
 * Gdy plik ma tło przezroczyste, ciemne, kolorowe, szare albo scenę, ofertator
 * przygotowuje wersję na białym tle i pokazuje podgląd PRZED → PO. Użytkownik
 * wybiera, którą wersję zapisać — nic nie dzieje się samo. Obróbka działa
 * w przeglądarce (Worker), za darmo; model segmentacji (sceny, cienie) pobiera
 * się dopiero po kliknięciu (jednorazowo ~205 MB), jak w 08/09.
 *
 * Zasady obróbki (bez zmian względem 08): produkt piksel w piksel, tło 255,
 * nic nie jest generowane; nieudana kontrola jakości = zostaje oryginał.
 */
import * as React from "react";
import { Loader2, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { HEURISTICS_CONFIG } from "@/lib/thumbnail-config";
import type { FixJob, FixWorkerOut } from "@/lib/thumbnail-fix-worker";
import { BACKGROUND_LABEL, analyzeBackground, type BackgroundClass } from "@/lib/thumbnail-heuristics";
import { ENGINE_LABEL } from "@/lib/thumbnail-process";
import { QC_LABEL } from "@/lib/thumbnail-qc";
import { shrinkToBytes } from "@/lib/upload-blob";

type WhiteState =
  | { state: "idle" }
  | { state: "working"; withModel: boolean }
  | { state: "ok"; file: File; url: string; engine: string; warnings: string[] }
  | { state: "failed"; error: string; needsModel: boolean };

/** Klasa tła na podglądzie 128 px — tak skalibrowano wykrywacz z zakładki 08. */
async function backgroundOfFile(file: File): Promise<BackgroundClass | null> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext("2d", { willReadFrequently: true });
      if (!g) return null;
      g.imageSmoothingQuality = "high";
      g.drawImage(bitmap, 0, 0, w, h);
      const d = g.getImageData(0, 0, w, h);
      return analyzeBackground({ data: d.data, width: w, height: h }, HEURISTICS_CONFIG).bgClass;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

function jpgName(name: string): string {
  return `${name.replace(/\.[a-z0-9]+$/i, "") || "zdjecie"}-biale-tlo.jpg`;
}

export interface WhiteBackgroundChoice {
  /** Plik do wysłania: wersja na białym tle (gdy wybrana i gotowa) albo oryginał. */
  chosenFile: File | null;
  /** Podgląd wybranej wersji (adres obiektu) — `null` = oryginał. */
  chosenPreview: string | null;
  /** Trwa rozpoznawanie albo obróbka — zapis powinien poczekać. */
  busy: boolean;
  /** Rozpoznanie tła BIEŻĄCEGO pliku zakończone. */
  checked: boolean;
  /** Tło niebiałe — użytkownik powinien wybrać wersję (panel widoczny). */
  needsChoice: boolean;
  /** Panel do wstawienia w okno (pusty, gdy tło jest białe). */
  panel: React.ReactNode;
}

/**
 * @param file        plik wybrany przez użytkownika (`null` = brak)
 * @param preferWhite domyślny wybór, gdy wersja na białym wyjdzie (np. miniatura = tak)
 * @param maxBytes    limit rozmiaru wersji na białym (np. 700 kB zdjęcia bloku)
 * @param minSide     minimum dłuższego boku wersji na białym (04: 500 px jak dla
 *                    pliku z dysku); mniejszej nie proponujemy — zostaje oryginał
 */
export function useWhiteBackgroundChoice(
  file: File | null,
  opts: { preferWhite: boolean; maxBytes?: number; minSide?: number },
): WhiteBackgroundChoice {
  const [bg, setBg] = React.useState<BackgroundClass | null>(null);
  /** Plik, dla którego zakończono rozpoznanie tła (chroni przed wyścigiem przy zmianie pliku). */
  const [checkedFile, setCheckedFile] = React.useState<File | null>(null);
  const [detecting, setDetecting] = React.useState(false);
  const [white, setWhite] = React.useState<WhiteState>({ state: "idle" });
  const [useWhite, setUseWhite] = React.useState(opts.preferWhite);
  const [modelCached, setModelCached] = React.useState(false);
  const workerRef = React.useRef<Worker | null>(null);
  const fileUrlRef = React.useRef<string | null>(null);
  const jobRef = React.useRef<string | null>(null);
  /** Bieżący plik i limit — Worker (tworzony raz) czyta je w chwili odpowiedzi. */
  const fileRef = React.useRef<File | null>(file);
  fileRef.current = file;
  const maxBytesRef = React.useRef<number | undefined>(opts.maxBytes);
  maxBytesRef.current = opts.maxBytes;
  const minSideRef = React.useRef<number | undefined>(opts.minSide);
  minSideRef.current = opts.minSide;
  const { preferWhite } = opts;

  // Worker tylko na czas życia komponentu (model w Cache Storage zostaje).
  React.useEffect(
    () => () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      if (fileUrlRef.current) URL.revokeObjectURL(fileUrlRef.current);
    },
    [],
  );

  const getWorker = React.useCallback((): Worker => {
    if (workerRef.current) return workerRef.current;
    const worker = new Worker(new URL("../lib/thumbnail-fix-worker.ts", import.meta.url));
    worker.onmessage = async (event: MessageEvent<FixWorkerOut>) => {
      const msg = event.data;
      if (msg.type === "model-status") {
        setModelCached(msg.cached);
        return;
      }
      if (msg.type !== "processed" || msg.id !== jobRef.current) return;
      if (!msg.ok) {
        setWhite({ state: "failed", error: msg.error, needsModel: /model/i.test(msg.error) });
        return;
      }
      const r = msg.result;
      const failures = [...r.qc.failures, ...r.encoded.failures];
      if (!r.qc.passed || r.encoded.failures.length > 0) {
        setWhite({
          state: "failed",
          error:
            (failures.length
              ? failures.map((f) => QC_LABEL[f.code as keyof typeof QC_LABEL] ?? f.message).join(", ")
              : "kontrola jakości nie przeszła") + (r.modelSkipped ? ` — ${r.modelSkipped}` : ""),
          needsModel: !!r.modelSkipped,
        });
        return;
      }
      try {
        const name = jpgName(fileRef.current?.name ?? "zdjecie");
        const limit = maxBytesRef.current;
        const blob = limit ? await shrinkToBytes(r.blob, limit, name) : r.blob;
        const minSide = minSideRef.current;
        if (minSide) {
          const bmp = await createImageBitmap(blob);
          const longer = Math.max(bmp.width, bmp.height);
          bmp.close();
          if (longer < minSide) {
            setWhite({
              state: "failed",
              error: `wersja na białym ma ${longer} px na dłuższym boku, a wymagane jest min. ${minSide} px (produkt na zdjęciu jest mały)`,
              needsModel: false,
            });
            return;
          }
        }
        const out = new File([blob], name, { type: "image/jpeg" });
        setWhite({
          state: "ok",
          file: out,
          url: URL.createObjectURL(out),
          engine: ENGINE_LABEL[r.engine],
          warnings: r.qc.warnings.map((w) => QC_LABEL[w.code as keyof typeof QC_LABEL] ?? w.message),
        });
      } catch (err) {
        setWhite({ state: "failed", error: err instanceof Error ? err.message : String(err), needsModel: false });
      }
    };
    workerRef.current = worker;
    worker.postMessage({ type: "model-status" });
    return worker;
  }, []);

  const start = React.useCallback(
    (withModel: boolean) => {
      if (!fileUrlRef.current) return;
      const id = `reczne#${Date.now()}`;
      jobRef.current = id;
      setWhite({ state: "working", withModel });
      const job: FixJob = {
        id,
        url: fileUrlRef.current,
        engine: "auto",
        allowModel: withModel,
        candidateHasOverlay: false,
      };
      getWorker().postMessage({ type: "process", job });
    },
    [getWorker],
  );

  // Nowy plik: rozpoznanie tła i — przy tle niebiałym — od razu obróbka bez modelu.
  React.useEffect(() => {
    let cancelled = false;
    if (fileUrlRef.current) URL.revokeObjectURL(fileUrlRef.current);
    fileUrlRef.current = file ? URL.createObjectURL(file) : null;
    jobRef.current = null;
    setWhite({ state: "idle" });
    setUseWhite(preferWhite);
    setBg(null);
    if (!file) return;
    setDetecting(true);
    void backgroundOfFile(file).then((cls) => {
      if (cancelled) return;
      setDetecting(false);
      setBg(cls);
      setCheckedFile(file);
      if (cls && cls !== "white") start(modelCached && cls === "mixed");
    });
    return () => {
      cancelled = true;
    };
    // `modelCached` celowo poza zależnościami — zmiana stanu modelu nie restartuje obróbki.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, preferWhite, start]);

  // Sprzątanie adresu obiektu wersji na białym.
  React.useEffect(() => {
    const url = white.state === "ok" ? white.url : null;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [white]);

  const busy = detecting || white.state === "working";
  const whiteReady = white.state === "ok";
  const chosenFile = file ? (useWhite && whiteReady ? white.file : file) : null;
  const chosenPreview = useWhite && whiteReady ? white.url : null;

  const panel =
    !file || (!detecting && (bg === null || bg === "white")) ? null : (
      <div className="space-y-2 rounded-[10px] border border-champagne/35 bg-champagne/8 p-3 text-xs">
        {detecting ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Sprawdzam tło zdjęcia…
          </p>
        ) : (
          <>
            <p>
              <Sparkles className="mr-1 inline h-3.5 w-3.5 text-champagne-ink" />
              Tło zdjęcia: <strong>{bg ? BACKGROUND_LABEL[bg] : "nieznane"}</strong>. Allegro wymaga białego tła na
              miniaturze — proponuję wersję na białym (produkt bez zmian, tło 255; nic nie jest dorysowywane).
            </p>
            {white.state === "working" && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Przygotowuję wersję na białym tle{white.withModel ? " (model segmentacji)" : ""}…
              </p>
            )}
            {white.state === "failed" && (
              <div className="space-y-1.5">
                <p className="text-warning-ink">Wersja na białym nie wyszła: {white.error.replace(/[.\s]+$/, "")}. Zostaje oryginał.</p>
                {white.needsModel && (
                  <Button type="button" size="sm" variant="outline" onClick={() => start(true)}>
                    Spróbuj z modelem segmentacji{modelCached ? "" : " (jednorazowo ~205 MB)"}
                  </Button>
                )}
              </div>
            )}
            {white.state === "ok" && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      [false, "Oryginał", fileUrlRef.current],
                      [true, "Białe tło", white.url],
                    ] as const
                  ).map(([isWhite, label, src]) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setUseWhite(isWhite)}
                      className={`space-y-1 rounded-[8px] border p-1.5 text-left ${
                        useWhite === isWhite ? "border-champagne ring-1 ring-champagne" : "border-hairline/60"
                      }`}
                      aria-pressed={useWhite === isWhite}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={src ?? ""} alt="" className="aspect-square w-full rounded-[6px] bg-white object-contain" />
                      <span className="block text-[11px] font-medium">
                        {useWhite === isWhite ? "✓ " : ""}
                        {label}
                      </span>
                    </button>
                  ))}
                </div>
                <p className="text-muted-foreground">
                  Kontrola jakości przeszła ({white.engine}
                  {white.warnings.length ? `; uwagi: ${white.warnings.join(", ")}` : ""}). Zapisana zostanie wersja
                  zaznaczona powyżej.
                </p>
              </>
            )}
          </>
        )}
      </div>
    );

  const checked = file !== null && checkedFile === file && !detecting;
  const needsChoice = checked && bg !== null && bg !== "white";
  return { chosenFile, chosenPreview, busy, checked, needsChoice, panel };
}
