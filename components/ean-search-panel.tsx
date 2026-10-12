"use client";

/**
 * Zakładka 09, krok 2 — wyszukiwanie w indeksie EAN.
 *
 *  - po ofercie / linku: oferta czytana na żywo, potem wszystkie oferty z tym
 *    samym EAN-em ze wszystkich kont; bez EAN-u — osobno „prawdopodobnie ten sam",
 *  - linia produktów: fraza (+ marka), wyniki pogrupowane po EAN, filtry.
 *
 * Z Allegro wyłącznie odczyt. Wyniki w stanie sesji (zmiana zakładki ich nie kasuje).
 */
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, Images, Layers, Loader2, RefreshCw, Search } from "lucide-react";

import { EDITOR_ANCHOR_ID, EDITOR_TARGET_KEY, type EditorOffer, type EditorTarget } from "@/components/ean-photo-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Stat, StatGrid, SubPanel } from "@/components/ui/section";
import {
  filterGroups,
  imageSets,
  thumbUrl,
  type ImageSet,
  type IndexedOffer,
  type LineGroup,
  type ProbableReason,
} from "@/lib/ean-search";
import { useSessionState } from "@/lib/session-state";

// ---- Typy odpowiedzi (lustrzane do lib/ean-index-search.ts — tamten moduł jest serwerowy) ----

interface Coverage {
  accounts: number;
  built: number;
  notBuilt: string[];
}

interface LookupSource extends IndexedOffer {
  eanRaw: string | null;
  eanCount: number;
  catImgs: number;
}

interface LookupResult {
  source: LookupSource;
  matchBy: "ean" | "none";
  same: IndexedOffer[];
  probable: Array<IndexedOffer & { reason: ProbableReason }>;
  sets: ImageSet[];
  coverage: Coverage;
}

interface LineResult {
  groups: LineGroup[];
  total: number;
  truncated: boolean;
  coverage: Coverage;
  phrase: string;
  brand: string;
}

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "aktywna",
  ACTIVATING: "aktywowana",
  INACTIVE: "szkic",
  ENDED: "zakończona",
};
const STATUS_FILTERS = ["ACTIVE", "ACTIVATING", "INACTIVE"] as const;
const GROUPS_PAGE = 30;
const REFRESH_CHUNK = 60;

function toEditorOffer(o: IndexedOffer, match: EditorOffer["match"], reason?: ProbableReason): EditorOffer {
  return { accountId: o.accountId, accountLabel: o.accountLabel, offerId: o.id, match, reason, ean: o.ean, title: o.t };
}

/** Przewija do kroku 3 po otwarciu edytora (render kroku 3 następuje po zmianie stanu). */
function scrollToEditor() {
  requestAnimationFrame(() => document.getElementById(EDITOR_ANCHOR_ID)?.scrollIntoView({ behavior: "smooth", block: "start" }));
}

function fmtNum(n: number): string {
  return n.toLocaleString("pl-PL");
}

function fmtAge(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function plOffersN(n: number): string {
  const last = n % 10;
  const last2 = n % 100;
  if (n === 1) return "1 oferta";
  if (last >= 2 && last <= 4 && (last2 < 12 || last2 > 14)) return `${n} oferty`;
  return `${n} ofert`;
}

function statusBadge(s: string) {
  const label = STATUS_LABEL[s] ?? s.toLowerCase();
  const variant = s === "ACTIVE" ? "success" : s === "ENDED" ? "destructive" : "secondary";
  return <Badge variant={variant}>{label}</Badge>;
}

// ---- Tabela ofert ------------------------------------------------------------------------------

const OffersTable = React.memo(function OffersTable({
  offers,
  sets,
  sourceKey,
  reasons,
}: {
  offers: IndexedOffer[];
  sets: ImageSet[];
  sourceKey?: string;
  reasons?: Map<string, ProbableReason>;
}) {
  const setOf = React.useMemo(() => new Map(sets.map((s) => [s.fp, s])), [sets]);
  const mixed = sets.length > 1;
  return (
    <div className="overflow-x-auto rounded-[12px] border border-hairline/60">
      <table className="w-full min-w-[760px] text-[13px]">
        <thead>
          <tr className="border-b border-hairline/60 text-left">
            {["Zdjęcie", "Konto", "Oferta", "Status", "Zdjęć", reasons ? "Dopasowanie" : "Zestaw zdjęć", "W indeksie"].map((h) => (
              <th key={h} className="overline px-3 py-2.5 font-medium text-muted-foreground">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {offers.map((o) => {
            const key = `${o.accountId}:${o.id}`;
            const set = setOf.get(o.fp);
            const th = thumbUrl(o.th, 128);
            const reason = reasons?.get(key);
            return (
              <tr key={key} className="border-b border-hairline/40 align-middle last:border-0">
                <td className="px-3 py-2">
                  {th ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={th} alt="" loading="lazy" className="h-12 w-12 rounded-[8px] bg-white object-contain" />
                  ) : (
                    <div className="flex h-12 w-12 items-center justify-center rounded-[8px] bg-surface-3 text-[10px] text-muted-foreground">
                      brak
                    </div>
                  )}
                </td>
                <td className="px-3 py-2 font-medium text-foreground">{o.accountLabel}</td>
                <td className="max-w-[420px] px-3 py-2">
                  <a
                    href={`https://allegro.pl/oferta/${o.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="num inline-flex items-center gap-1 text-[12px] text-champagne-ink hover:underline"
                  >
                    {o.id} <ExternalLink className="h-3 w-3" />
                  </a>
                  {key === sourceKey && (
                    <Badge variant="foil" className="ml-2">
                      wklejona
                    </Badge>
                  )}
                  <p className="mt-0.5 line-clamp-2 text-foreground/90">{o.t}</p>
                </td>
                <td className="px-3 py-2">{statusBadge(o.s)}</td>
                <td className="num px-3 py-2">{o.n}</td>
                <td className="px-3 py-2">
                  {reason ? (
                    <Badge variant="warning">{reason === "product" ? "ta sama karta produktu" : "ta sama sygnatura"}</Badge>
                  ) : set ? (
                    <Badge variant={!mixed ? "secondary" : set.label === "A" ? "success" : "warning"}>
                      {mixed ? (set.label === "A" ? `A — większość (${set.count})` : `${set.label} — inne zdjęcia`) : "wspólny"}
                    </Badge>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="px-3 py-2 text-muted-foreground">{fmtAge(o.at)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});

function CoverageNote({ coverage }: { coverage: Coverage }) {
  if (coverage.notBuilt.length === 0) return null;
  return (
    <p className="flex items-start gap-2 rounded-[10px] border border-warning/35 bg-warning/10 px-3 py-2 text-[12.5px] text-warning-ink">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      Indeks nie jest jeszcze zbudowany na kontach: {coverage.notBuilt.join(", ")} — wyniki z nich mogą być niepełne.
    </p>
  );
}

// ---- Panel ------------------------------------------------------------------------------------

export function EanSearchPanel() {
  const [mode, setMode] = useSessionState<"offer" | "line">("ean.search.mode", "offer");
  const [offerQuery, setOfferQuery] = useSessionState("ean.search.offerQuery", "");
  const [phrase, setPhrase] = useSessionState("ean.search.phrase", "");
  const [brand, setBrand] = useSessionState("ean.search.brand", "");
  const [lookup, setLookup] = useSessionState<LookupResult | null>("ean.search.lookup", null);
  const [line, setLine] = useSessionState<LineResult | null>("ean.search.line", null);
  const [error, setError] = useSessionState<string | null>("ean.search.error", null);
  const [busy, setBusy] = React.useState<"lookup" | "line" | "refresh" | null>(null);

  // Filtry widoku linii
  const [accFilter, setAccFilter] = useSessionState<string[]>("ean.search.acc", []);
  const [stFilter, setStFilter] = useSessionState<string[]>("ean.search.st", []);
  const [onlyMixed, setOnlyMixed] = useSessionState("ean.search.mixed", false);
  const [openGroups, setOpenGroups] = useSessionState<string[]>("ean.search.open", []);
  const [shown, setShown] = useSessionState("ean.search.shown", GROUPS_PAGE);
  const [, setEditorTarget] = useSessionState<EditorTarget | null>(EDITOR_TARGET_KEY, null);

  /** „Zmień zdjęcia" z wyniku po ofercie: ten sam EAN zaznaczony, „prawdopodobne" osobno. */
  const editLookup = () => {
    if (!lookup) return;
    const src = lookup.source;
    const same = lookup.matchBy === "ean" ? lookup.same : [src];
    setEditorTarget({
      id: `lookup:${src.accountId}:${src.id}:${Date.now()}`,
      title: lookup.matchBy === "ean" ? `EAN ${src.ean} — ${src.t}` : `Oferta ${src.id} (bez EAN-u) — ${src.t}`,
      ean: lookup.matchBy === "ean" ? src.ean : null,
      offers: [
        ...same.map((o) => toEditorOffer(o, "same")),
        ...lookup.probable.map((o) => toEditorOffer(o, "probable", o.reason)),
      ],
    });
    scrollToEditor();
  };

  /** „Zmień zdjęcia" z grupy linii: grupa po EAN-ie = „ten sam"; bez EAN-u = wszystko do ręcznej decyzji. */
  const editGroup = React.useCallback(
    (g: LineGroup) => {
      setEditorTarget({
        id: `group:${g.key}:${Date.now()}`,
        title: g.kind === "ean" ? `EAN ${g.ean} — ${g.label}` : `Bez EAN-u — ${g.label}`,
        ean: g.kind === "ean" ? g.ean : null,
        offers: g.offers.map((o) =>
          toEditorOffer(o, g.kind === "ean" ? "same" : "probable", g.kind === "product" ? "product" : undefined),
        ),
      });
      scrollToEditor();
    },
    [setEditorTarget],
  );

  const runLookup = async () => {
    setBusy("lookup");
    setError(null);
    try {
      const res = await fetch("/api/ean-index/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: offerQuery }),
      });
      const body = await res.json();
      if (!res.ok) {
        setLookup(null);
        setError(body?.error ?? `HTTP ${res.status}`);
        return;
      }
      setLookup(body as LookupResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const runLine = async () => {
    setBusy("line");
    setError(null);
    try {
      const qs = new URLSearchParams({ q: phrase, brand });
      const res = await fetch(`/api/ean-index/search?${qs.toString()}`, { cache: "no-store" });
      const body = await res.json();
      if (!res.ok) {
        setLine(null);
        setError(body?.error ?? `HTTP ${res.status}`);
        return;
      }
      setLine({ ...(body as Omit<LineResult, "phrase" | "brand">), phrase, brand });
      setOpenGroups([]);
      setShown(GROUPS_PAGE);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  /** „Odśwież z Allegro" — świeży odczyt listy ofert wyniku (paczki po 60). */
  const refreshLookup = async () => {
    if (!lookup) return;
    const all = [...lookup.same, ...lookup.probable];
    const refs = all.map((o) => ({ accountId: o.accountId, offerId: o.id }));
    setBusy("refresh");
    try {
      const fresh = new Map<string, IndexedOffer>();
      const gone = new Set<string>();
      let failed = 0;
      for (let i = 0; i < refs.length; i += REFRESH_CHUNK) {
        const res = await fetch("/api/ean-index/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refs: refs.slice(i, i + REFRESH_CHUNK) }),
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
        for (const o of body.offers as IndexedOffer[]) fresh.set(`${o.accountId}:${o.id}`, o);
        for (const g of body.gone as Array<{ accountId: string; offerId: string }>) gone.add(`${g.accountId}:${g.offerId}`);
        failed += (body.failed as unknown[]).length;
      }
      const sourceKey = `${lookup.source.accountId}:${lookup.source.id}`;
      const upd = <T extends IndexedOffer>(list: T[]): T[] =>
        list
          // Źródło zostaje zawsze (np. zakończona oferta wklejona celowo).
          .filter((o) => `${o.accountId}:${o.id}` === sourceKey || !gone.has(`${o.accountId}:${o.id}`))
          .map((o) => ({ ...o, ...(fresh.get(`${o.accountId}:${o.id}`) ?? {}) }));
      const same = upd(lookup.same);
      setLookup({ ...lookup, same, probable: upd(lookup.probable), sets: imageSets(same) });
      toast.success(
        `Odświeżono ${plOffersN(fresh.size)}${gone.size ? `; zniknęło z zakresu: ${gone.size}` : ""}${failed ? `; nie udało się: ${failed}` : ""}.`,
      );
    } catch (err) {
      toast.error(`Odświeżenie nie powiodło się: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const filtered = React.useMemo(
    () => (line ? filterGroups(line.groups, { accountIds: accFilter, statuses: stFilter, onlyMixed }) : []),
    [line, accFilter, stFilter, onlyMixed],
  );
  const lineAccounts = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const g of line?.groups ?? []) for (const o of g.offers) m.set(o.accountId, o.accountLabel);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], "pl"));
  }, [line]);

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const toggleGroup = React.useCallback(
    (key: string) => setOpenGroups((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key])),
    [setOpenGroups],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Rodzaj wyszukiwania">
        <Button type="button" role="radio" aria-checked={mode === "offer"} variant={mode === "offer" ? "default" : "outline"} onClick={() => setMode("offer")}>
          <Search /> Po ofercie lub linku
        </Button>
        <Button type="button" role="radio" aria-checked={mode === "line"} variant={mode === "line" ? "default" : "outline"} onClick={() => setMode("line")}>
          <Layers /> Linia produktów
        </Button>
      </div>

      {mode === "offer" ? (
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void runLookup();
          }}
        >
          <Label htmlFor="ean-offer" className="sr-only">
            Numer oferty albo link
          </Label>
          <Input
            id="ean-offer"
            value={offerQuery}
            onChange={(e) => setOfferQuery(e.target.value)}
            placeholder="Numer oferty albo link, np. https://allegro.pl/oferta/…-14000639513"
            autoComplete="off"
          />
          <Button type="submit" disabled={busy !== null || !offerQuery.trim()}>
            {busy === "lookup" ? <Loader2 className="animate-spin" /> : <Search />} Szukaj
          </Button>
        </form>
      ) : (
        <form
          className="grid gap-2 sm:grid-cols-[1fr_14rem_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            void runLine();
          }}
        >
          <Input value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="Fraza, np. Essence Poutline" aria-label="Fraza linii produktów" autoComplete="off" />
          <Input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Marka (opcjonalnie)" aria-label="Marka" autoComplete="off" />
          <Button type="submit" disabled={busy !== null || phrase.trim().length < 3}>
            {busy === "line" ? <Loader2 className="animate-spin" /> : <Search />} Szukaj
          </Button>
        </form>
      )}

      {error && (
        <p className="rounded-[10px] border border-destructive/35 bg-destructive/10 px-3 py-2 text-[13px] text-destructive-ink" role="alert">
          {error}
        </p>
      )}

      {/* ---------------- Wynik: po ofercie ---------------- */}
      {mode === "offer" && lookup && (
        <div className="space-y-4">
          <CoverageNote coverage={lookup.coverage} />
          <SubPanel title="Wklejona oferta" icon={Images} hint={`konto: ${lookup.source.accountLabel}`}>
            <div className="flex flex-wrap items-start gap-4">
              {thumbUrl(lookup.source.th, 360) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumbUrl(lookup.source.th, 360) ?? ""} alt="" className="h-24 w-24 rounded-[10px] bg-white object-contain" />
              )}
              <div className="min-w-0 flex-1 space-y-1.5 text-[13px]">
                <p className="font-medium text-foreground">{lookup.source.t}</p>
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  {statusBadge(lookup.source.s)}
                  <span>
                    EAN:{" "}
                    {lookup.source.ean ? (
                      <span className="num text-foreground">{lookup.source.ean}</span>
                    ) : lookup.source.eanRaw ? (
                      <span className="text-warning-ink">„{lookup.source.eanRaw}” — niepoprawny (cyfra kontrolna lub długość)</span>
                    ) : (
                      <span className="text-warning-ink">brak</span>
                    )}
                  </span>
                  {lookup.source.eanCount > 1 && <Badge variant="warning">{lookup.source.eanCount} kody EAN w ofercie</Badge>}
                  <span>· zdjęć: {lookup.source.n}</span>
                </div>
                {lookup.source.catImgs > 0 && (
                  <p className="text-[12.5px] text-warning-ink">
                    Galeria tej oferty zawiera też {lookup.source.catImgs} zdjęć z karty produktu Allegro — tych nie da się zmienić z poziomu oferty.
                  </p>
                )}
              </div>
            </div>
          </SubPanel>

          {lookup.matchBy === "ean" && (
            <>
              <StatGrid>
                <Stat label="Ofert z tym EAN-em" value={fmtNum(lookup.same.length)} tone="foil" />
                <Stat label="Kont" value={new Set(lookup.same.map((o) => o.accountId)).size} />
                <Stat
                  label="Zestawy zdjęć"
                  value={lookup.sets.length}
                  tone={lookup.sets.length > 1 ? "warning" : "success"}
                  hint={lookup.sets.length > 1 ? "oferty różnią się zdjęciami" : "wszędzie te same zdjęcia"}
                />
              </StatGrid>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void refreshLookup()} disabled={busy !== null}>
                  {busy === "refresh" ? <Loader2 className="animate-spin" /> : <RefreshCw />} Odśwież z Allegro
                </Button>
                <Button size="sm" onClick={editLookup} disabled={busy !== null}>
                  <Images /> Zmień zdjęcia
                </Button>
                <span className="text-[12px] text-muted-foreground">
                  Lista pochodzi z indeksu; „Odśwież” czyta te oferty na żywo z Allegro.
                </span>
              </div>
              <OffersTable offers={lookup.same} sets={lookup.sets} sourceKey={`${lookup.source.accountId}:${lookup.source.id}`} />
            </>
          )}

          {lookup.matchBy === "none" && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[13px] text-muted-foreground">
                Ta oferta nie ma poprawnego EAN-u, więc nie da się pewnie wskazać innych ofert tego produktu.
                {lookup.probable.length === 0 && " Nie znaleziono też ofert z tą samą kartą produktu ani sygnaturą."}
              </p>
              <Button size="sm" variant="outline" onClick={editLookup} disabled={busy !== null}>
                <Images /> Zmień zdjęcia tej oferty
              </Button>
            </div>
          )}

          {lookup.probable.length > 0 && (
            <SubPanel title="Prawdopodobnie ten sam produkt — sprawdź" icon={AlertTriangle} hint={plOffersN(lookup.probable.length)}>
              <p className="mb-3 text-[12.5px] text-muted-foreground">
                Te oferty nie mają EAN-u w Allegro, ale łączy je z wklejoną ta sama karta produktu albo ta sama sygnatura.
                Nie będą zaznaczane automatycznie — zdecydujesz o nich ręcznie.
              </p>
              <OffersTable
                offers={lookup.probable}
                sets={imageSets(lookup.probable)}
                reasons={new Map(lookup.probable.map((o) => [`${o.accountId}:${o.id}`, o.reason]))}
              />
            </SubPanel>
          )}
        </div>
      )}

      {/* ---------------- Wynik: linia ---------------- */}
      {mode === "line" && line && (
        <div className="space-y-4">
          <CoverageNote coverage={line.coverage} />
          {line.truncated ? (
            <p className="rounded-[10px] border border-warning/35 bg-warning/10 px-3 py-2 text-[13px] text-warning-ink">
              Fraza „{line.phrase}” pasuje do {fmtNum(line.total)} ofert — to za dużo, żeby pokazać pełne grupy. Dopisz słowo
              albo podaj markę.
            </p>
          ) : (
            <>
              <StatGrid>
                <Stat label="Wariantów (EAN)" value={fmtNum(line.groups.filter((g) => g.kind === "ean").length)} tone="foil" />
                <Stat label="Ofert" value={fmtNum(line.total)} />
                <Stat label="Z różnymi zdjęciami" value={fmtNum(line.groups.filter((g) => g.mixedImages).length)} tone="warning" hint="grupy, w których oferty mają inne zdjęcia" />
                <Stat label="Bez EAN-u" value={fmtNum(line.groups.filter((g) => g.kind !== "ean").reduce((s, g) => s + g.offers.length, 0))} hint="osobne grupy — do sprawdzenia" />
              </StatGrid>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-3 text-[12.5px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted-foreground">Konta:</span>
                  {lineAccounts.map(([id, label]) => (
                    <Button key={id} size="sm" variant={accFilter.includes(id) ? "default" : "outline"} onClick={() => setAccFilter(toggle(accFilter, id))}>
                      {label}
                    </Button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted-foreground">Status:</span>
                  {STATUS_FILTERS.map((s) => (
                    <Button key={s} size="sm" variant={stFilter.includes(s) ? "default" : "outline"} onClick={() => setStFilter(toggle(stFilter, s))}>
                      {STATUS_LABEL[s]}
                    </Button>
                  ))}
                </div>
                <label className="flex cursor-pointer items-center gap-2">
                  <Checkbox checked={onlyMixed} onCheckedChange={(v) => setOnlyMixed(v === true)} />
                  tylko grupy z różniącymi się zdjęciami
                </label>
              </div>

              {filtered.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">Brak grup dla wybranych filtrów.</p>
              ) : (
                <div className="space-y-2.5">
                  {filtered.slice(0, shown).map((g) => (
                    <GroupRow
                      key={g.key}
                      group={g}
                      open={openGroups.includes(g.key)}
                      onToggle={toggleGroup}
                      onEdit={editGroup}
                    />
                  ))}
                  {filtered.length > shown && (
                    <Button variant="outline" onClick={() => setShown(shown + GROUPS_PAGE)}>
                      Pokaż kolejne {Math.min(GROUPS_PAGE, filtered.length - shown)} (z {filtered.length - shown})
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const GroupRow = React.memo(function GroupRow({
  group: g,
  open,
  onToggle,
  onEdit,
}: {
  group: LineGroup;
  open: boolean;
  onToggle: (key: string) => void;
  onEdit: (g: LineGroup) => void;
}) {
  return (
    <div className="inset-surface overflow-hidden rounded-[12px]">
      <button
        type="button"
        onClick={() => onToggle(g.key)}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-left hover:bg-surface-3/40"
      >
        <span className="num text-[12.5px] text-champagne-ink">
          {g.kind === "ean" ? `EAN ${g.ean}` : g.kind === "product" ? "bez EAN-u · wspólna karta" : "bez EAN-u"}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-foreground">{g.label}</span>
        <span className="text-[12px] text-muted-foreground">
          {plOffersN(g.offers.length)} · kont: {g.accounts}
        </span>
        {g.mixedImages ? <Badge variant="warning">różne zdjęcia ({g.sets.length})</Badge> : <Badge variant="secondary">te same zdjęcia</Badge>}
        {g.kind !== "ean" && <Badge variant="warning">sprawdź</Badge>}
      </button>
      {open && (
        <div className="space-y-3 border-t border-hairline/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => onEdit(g)}>
              <Images /> Zmień zdjęcia w tej grupie
            </Button>
            {g.kind !== "ean" && (
              <span className="text-[12px] text-warning-ink">bez EAN-u — oferty nie zostaną zaznaczone automatycznie</span>
            )}
          </div>
          <OffersTable offers={g.offers} sets={g.sets} />
        </div>
      )}
    </div>
  );
});
