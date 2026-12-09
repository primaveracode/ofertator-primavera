"use client";

/**
 * Zakładka 08 · Poprawa miniatur — elementy widoku ETAPU 2 (propozycje
 * poprawek). Same widoki; sterowanie jest w components/thumbnail-fix.tsx.
 * Nic tu nie zapisuje w Allegro.
 */
import * as React from "react";
import { ArrowRight, ExternalLink, Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { allegroThumbnailUrl } from "@/lib/allegro-thumbnail";
import { FIX_PATH_LABEL, FIX_STATUS_LABEL, NEW_IMAGE, type FixStatus } from "@/lib/thumbnail-fix-plan";
import { ENGINE_LABEL } from "@/lib/thumbnail-process";
import { QC_LABEL } from "@/lib/thumbnail-qc";
import type { ScanFix } from "@/lib/thumbnail-report";

export const FIX_BADGE: Record<FixStatus | "PENDING", "success" | "warning" | "destructive" | "secondary" | "foil"> = {
  READY: "success",
  REVIEW: "warning",
  NEEDS_PHOTO: "destructive",
  NEEDS_DECISION: "foil",
  FAILED: "secondary",
  PENDING: "secondary",
};

function SmallImage({
  url,
  size,
  alt,
  highlight,
  full,
}: {
  url: string;
  size: number;
  alt: string;
  highlight?: boolean;
  /** Pełny rozmiar (np. URL obiektu z obróbki) zamiast miniatury z serwera Allegro. */
  full?: boolean;
}) {
  const [failed, setFailed] = React.useState(false);
  const src = full || failed ? url : allegroThumbnailUrl(url) ?? url;
  return (
    <div
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white ${
        highlight ? "ring-2 ring-champagne" : "ring-1 ring-hairline/70"
      }`}
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        width={size}
        height={size}
        className="h-full w-full object-contain"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function kb(bytes: number): string {
  return `${Math.round(bytes / 1024)} kB`;
}

/** Sekcja „Poprawka" na karcie oferty. */
export function FixSection({ fix, currentThumb }: { fix: ScanFix; currentThumb: string | null }) {
  const p = fix.processed;
  const proposed = fix.newImage === NEW_IMAGE ? p?.previewUrl ?? null : fix.newImage;
  /** W karcie mały podgląd (pełny plik 2560 px to ok. 26 MB pamięci na kartę); link otwiera pełny. */
  const proposedSmall = fix.newImage === NEW_IMAGE ? p?.smallUrl ?? proposed : proposed;
  return (
    <div className="mt-3 space-y-2.5 rounded-lg border border-hairline/70 bg-surface/50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="overline text-[11px] text-muted-foreground">Poprawka · etap 2</span>
        <Badge variant={FIX_BADGE[fix.status]}>
          {fix.status === "PENDING" ? (
            <>
              <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />w toku
            </>
          ) : (
            FIX_STATUS_LABEL[fix.status]
          )}
        </Badge>
        <span className="text-xs text-muted-foreground">{FIX_PATH_LABEL[fix.path]}</span>
        {fix.manualApproval && fix.status === "READY" && <Badge variant="warning">zatwierdzone ręcznie</Badge>}
        {fix.lowConfidence && fix.status === "READY" && !fix.manualApproval && <Badge variant="warning">niska pewność</Badge>}
      </div>

      {(currentThumb || proposed) && (
        <div className="flex flex-wrap items-center gap-3">
          {currentThumb && <SmallImage url={currentThumb} size={112} alt="Obecna miniatura" />}
          {proposed && (
            <>
              <ArrowRight className="h-4 w-4 text-muted-foreground" aria-label="proponowana" />
              <a
                href={proposed}
                target="_blank"
                rel="noopener noreferrer"
                title="Otwórz w pełnym rozmiarze"
                className="rounded-lg focus-visible:outline-none"
              >
                <SmallImage url={proposedSmall ?? proposed} size={160} alt="Proponowana miniatura" highlight full={!!p} />
              </a>
            </>
          )}
          {p && (
            <dl className="min-w-0 space-y-0.5 text-[12px] text-muted-foreground">
              <div>
                <dt className="inline">Silnik: </dt>
                <dd className="inline text-foreground">{ENGINE_LABEL[p.engine]}</dd>
                {p.tried.length > 1 && <dd className="inline"> (próbowano: {p.tried.map((e) => ENGINE_LABEL[e]).join(" → ")})</dd>}
              </div>
              <div>
                <dt className="inline">Plik: </dt>
                <dd className="inline font-mono">
                  {p.width}×{p.height} px · JPEG · {kb(p.bytes)}
                </dd>
              </div>
              <div>
                <dt className="inline">Czas: </dt>
                <dd className="inline">{p.fromCache ? "z pamięci sesji" : `${(p.ms / 1000).toFixed(1).replace(".", ",")} s`}</dd>
              </div>
              <div>
                <dt className="inline">Kontrola jakości: </dt>
                <dd className={`inline ${p.qcPassed ? "text-success-ink" : "text-warning-ink"}`}>
                  {p.qcPassed ? "przeszła" : "nie przeszła"}
                </dd>
              </div>
            </dl>
          )}
        </div>
      )}

      {fix.order && (
        <div>
          <p className="mb-1 text-[11px] text-muted-foreground">Proponowana kolejność galerii:</p>
          <div className="flex gap-1.5 overflow-x-auto pb-1" aria-label="Proponowana kolejność zdjęć">
            {fix.order.map((url, i) => (
              <figure key={`${url}-${i}`} className="w-[48px] shrink-0 space-y-0.5">
                {url === NEW_IMAGE ? (
                  p ? (
                    <SmallImage url={p.smallUrl ?? p.previewUrl} size={48} alt="Nowa miniatura" highlight full />
                  ) : (
                    <div className="h-12 w-12 rounded-lg bg-muted" />
                  )
                ) : (
                  <SmallImage url={url} size={48} alt={`Zdjęcie ${i + 1}`} highlight={i === 0} />
                )}
                <figcaption className="text-center text-[11px] text-muted-foreground">
                  {i + 1}
                  {url === NEW_IMAGE ? " nowa" : ""}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}

      {fix.catalog && (
        <p className="text-xs text-muted-foreground">
          Karta produktu: {fix.catalog.productName ?? fix.catalog.productId ?? "—"} · {fix.catalog.message}
          {fix.catalog.productId && (
            <a
              href={`https://allegro.pl/produkt/${encodeURIComponent(fix.catalog.productId)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-1 inline-flex items-center gap-0.5 hover:underline"
            >
              karta <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </p>
      )}

      {fix.catalog && fix.catalog.images.length > 0 && fix.status === "PENDING" && (
        <div className="flex gap-1.5 overflow-x-auto pb-1" aria-label="Zdjęcia karty produktu">
          {fix.catalog.images.map((img, i) => (
            <SmallImage key={`${img.url}-${i}`} url={img.url} size={48} alt={`Karta: zdjęcie ${i + 1}`} />
          ))}
        </div>
      )}

      {p && (p.failures.length > 0 || p.warnings.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {p.failures.map((f, i) => (
            <Badge key={`f${i}`} variant="warning" title={f.message}>
              {QC_LABEL[f.code as keyof typeof QC_LABEL] ?? f.code}
            </Badge>
          ))}
          {p.warnings.map((w, i) => (
            <Badge key={`w${i}`} variant="secondary" title={w.message}>
              {QC_LABEL[w.code as keyof typeof QC_LABEL] ?? w.code}
            </Badge>
          ))}
        </div>
      )}

      {fix.reasons.length > 0 && (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {fix.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
