"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  Image as ImageIcon,
  Loader2,
  Save,
  Upload,
} from "lucide-react";

import { RichText } from "@/components/description-visual-editor";
import { useWhiteBackgroundChoice } from "@/components/white-background-choice";
import { DescriptionPreview } from "@/components/description-preview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PanelHeader, SubPanel } from "@/components/ui/section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BLOCK_TYPE_LABELS,
  MAX_BLOCK_CONTENT_CHARS,
  POSITION_LABELS,
  blockNeedsImage,
  blockNeedsText,
  buildBlockSection,
  validateBlockDraft,
} from "@/lib/content-blocks";
import { descriptionHtmlToText } from "@/lib/allegro-description-html";
import type {
  ApiErrorBody,
  BlockImageUploadResponse,
  BlockPosition,
  BlockSaveResponse,
  ContentBlockType,
  ContentBlockWithCounts,
} from "@/types";

/**
 * Edytor bloku treści.
 *
 * Pole tekstowe to `RichText` z `components/description-visual-editor.tsx` —
 * TEN SAM komponent, którego używa edytor opisów. Ma cztery udokumentowane
 * pułapki (CLAUDE.md sekcja 7) i skopiowanie go tutaj znaczyłoby, że każda
 * przyszła poprawka musi trafić w dwa miejsca. Każda zmiana w polu przechodzi
 * przez `normalizeDescriptionHtml`, więc z edytora NIE MA JAK wyjść HTML poza
 * podzbiorem Allegro.
 *
 * Podgląd po prawej renderuje `DescriptionPreview` — ten sam komponent, którym
 * zakładka „Edycja opisów" pokazuje układ Allegro. Dzięki temu „zdjęcie po
 * lewej, tekst po prawej" nie jest obietnicą, tylko tym samym kodem, który
 * rysuje realne opisy.
 */

/** Limit rozmiaru pliku — musi zgadzać się z `MAX_BLOCK_SOURCE_BYTES` na serwerze. */
const MAX_IMAGE_BYTES = 700_000;

export function BlockEditor({
  block,
  accountId,
  onSaved,
  onBack,
}: {
  /** `null` = nowy blok. */
  block: ContentBlockWithCounts | null;
  accountId: string;
  onSaved: (block: ContentBlockWithCounts) => void;
  onBack: () => void;
}) {
  const [name, setName] = React.useState(block?.name ?? "");
  const [type, setType] = React.useState<ContentBlockType>(
    block?.type ?? "IMAGE_TEXT",
  );
  const [contentHtml, setContentHtml] = React.useState(block?.contentHtml ?? "");
  const [position, setPosition] = React.useState<BlockPosition>(
    block?.defaultPosition ?? "BOTTOM",
  );
  const [expiresAt, setExpiresAt] = React.useState(block?.expiresAt ?? "");
  const [imageUrl, setImageUrl] = React.useState(block?.imageUrl ?? "");
  const [sourceName, setSourceName] = React.useState(block?.sourceName ?? "");

  const [saving, setSaving] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);
  /**
   * Etap 3 „Poprawy miniatur” (21.10): wybrany plik czeka tu, aż rozpoznamy jego
   * tło. Białe tło → wgrywamy od razu (jak dotąd). Inne → propozycja wersji na
   * białym (zmieszczona w limicie 700 kB) i użytkownik wybiera, co wgrać.
   */
  const [pendingFile, setPendingFile] = React.useState<File | null>(null);
  const whiteChoice = useWhiteBackgroundChoice(pendingFile, {
    preferWhite: false,
    maxBytes: MAX_IMAGE_BYTES,
  });

  /** Id bloku po pierwszym zapisie — zdjęcie da się wgrać dopiero do istniejącego. */
  const [blockId, setBlockId] = React.useState(block?.id ?? "");

  const draft = React.useMemo(
    () => ({
      id: blockId || undefined,
      accountId,
      name,
      type,
      imageUrl: imageUrl || undefined,
      contentHtml,
      defaultPosition: position,
      expiresAt: expiresAt || undefined,
    }),
    [blockId, accountId, name, type, imageUrl, contentHtml, position, expiresAt],
  );

  const problems = React.useMemo(() => validateBlockDraft(draft), [draft]);
  const previewSection = React.useMemo(
    () => buildBlockSection({ type, imageUrl, contentHtml }),
    [type, imageUrl, contentHtml],
  );
  const textLength = React.useMemo(
    () => descriptionHtmlToText(contentHtml).length,
    [contentHtml],
  );

  const staleCount = block?.counts.stale ?? 0;
  const activeCount = block?.counts.active ?? 0;

  /** Zapisuje blok i zwraca jego postać z serwera (albo `null` przy błędzie). */
  const save = React.useCallback(async (): Promise<ContentBlockWithCounts | null> => {
    setSaving(true);
    try {
      const res = await fetch("/api/blocks/library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error((data as ApiErrorBody)?.error ?? `Błąd ${res.status}`);
      }
      const saved = (data as BlockSaveResponse).block;
      setBlockId(saved.id);
      for (const w of (data as BlockSaveResponse).warnings) toast.warning(w);
      return saved;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Nie udało się zapisać bloku.");
      return null;
    } finally {
      setSaving(false);
    }
  }, [draft]);

  /**
   * Wgranie zdjęcia wymaga istniejącego bloku (plik ląduje pod jego kluczem),
   * więc nowy blok zapisujemy najpierw — użytkownik nie powinien musieć
   * pamiętać o kolejności.
   */
  const handleFile = (file: File) => {
    setPendingFile(file);
  };

  // Tło białe (albo nierozpoznane) — bez wyboru, wgrywamy od razu.
  React.useEffect(() => {
    if (!pendingFile || !whiteChoice.checked || whiteChoice.needsChoice) return;
    const file = pendingFile;
    setPendingFile(null);
    void uploadFile(file);
    // uploadFile zależy od stanu formularza; efekt ma reagować tylko na wynik rozpoznania.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingFile, whiteChoice.checked, whiteChoice.needsChoice]);

  const uploadChosen = () => {
    const file = whiteChoice.chosenFile;
    setPendingFile(null);
    if (file) void uploadFile(file);
  };

  const uploadFile = async (file: File) => {
    if (file.size > MAX_IMAGE_BYTES) {
      toast.error(
        `Plik waży ${(file.size / 1024).toFixed(0)} kB — limit to ${Math.round(MAX_IMAGE_BYTES / 1024)} kB. Oryginał musi zmieścić się w magazynie, żeby dało się go wgrać ponownie, gdy Allegro skasuje nieużywane zdjęcie.`,
      );
      return;
    }

    let id = blockId;
    if (!id) {
      if (!name.trim()) {
        toast.error("Najpierw nadaj blokowi nazwę — zdjęcie zapisuje się razem z nim.");
        return;
      }
      const saved = await save();
      if (!saved) return;
      id = saved.id;
    }

    setUploading(true);
    try {
      const form = new FormData();
      form.append("blockId", id);
      form.append("accountId", accountId);
      form.append("image", file);
      const res = await fetch("/api/blocks/image", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) {
        throw new Error((data as ApiErrorBody)?.error ?? `Błąd ${res.status}`);
      }
      const out = data as BlockImageUploadResponse;
      setImageUrl(out.imageUrl);
      setSourceName(file.name);
      for (const w of out.warnings) toast.warning(w);
      toast.success("Zdjęcie wgrane do Allegro.");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Nie udało się wgrać zdjęcia.",
      );
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleSave = async () => {
    const saved = await save();
    if (saved) {
      toast.success("Blok zapisany.");
      onSaved(saved);
    }
  };

  return (
    <Card>
      <CardHeader>
        <PanelHeader
          step="2"
          title={block ? "Edycja bloku" : "Nowy blok"}
          description="Blok to JEDNA sekcja opisu. Doklei się na początku albo na końcu opisu każdej wybranej oferty — reszta treści zostaje nietknięta."
          actions={
            <Button type="button" variant="outline" onClick={onBack}>
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Wróć do biblioteki
            </Button>
          }
        />
      </CardHeader>

      <CardContent className="space-y-5">
        {staleCount > 0 && (
          <div className="flex items-start gap-3 rounded-[12px] border border-warning/40 bg-warning/10 p-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" />
            <div className="space-y-1 text-[13px] leading-relaxed text-warning-ink">
              <p className="font-semibold">
                Ten blok wisi w {staleCount} {staleCount === 1 ? "ofercie" : "ofertach"} z POPRZEDNIĄ treścią.
              </p>
              <p>
                Po zapisaniu zmian otwórz „Zastosowania” i kliknij „Zaktualizuj
                w ofertach” — w opisach podmieni się wyłącznie sekcja tego bloku.
                Dopóki nie zaktualizujesz ofert, bloku nie da się dodać do nowych:
                w sklepie wisiałyby dwie różne wersje tego samego akapitu.
              </p>
            </div>
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          {/* ---------- Formularz ---------- */}
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="blok-nazwa">Nazwa robocza</Label>
              <Input
                id="blok-nazwa"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="np. Ekologiczne pakowanie — kartonik"
              />
              <p className="text-[11.5px] text-muted-foreground">
                Widoczna tylko tutaj. Kupujący jej nie zobaczy.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Układ bloku</Label>
                <Select
                  value={type}
                  onValueChange={(v) => setType(v as ContentBlockType)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(
                      Object.keys(BLOCK_TYPE_LABELS) as ContentBlockType[]
                    ).map((t) => (
                      <SelectItem key={t} value={t}>
                        {BLOCK_TYPE_LABELS[t]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Pozycja domyślna</Label>
                <Select
                  value={position}
                  onValueChange={(v) => setPosition(v as BlockPosition)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="TOP">{POSITION_LABELS.TOP}</SelectItem>
                    <SelectItem value="BOTTOM">{POSITION_LABELS.BOTTOM}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {blockNeedsImage(type) && (
              <SubPanel title="Zdjęcie bloku" icon={ImageIcon}>
                <div className="space-y-3">
                  {imageUrl ? (
                    <div className="flex items-start gap-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={imageUrl}
                        alt=""
                        className="h-20 w-20 rounded-[8px] border border-hairline/60 object-contain"
                      />
                      <div className="min-w-0 space-y-1 text-[12px] text-muted-foreground">
                        <p className="font-medium text-foreground">
                          {sourceName || "Zdjęcie wgrane"}
                        </p>
                        <p className="break-all font-mono text-[11px]">{imageUrl}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-muted-foreground">
                      Ten układ wymaga zdjęcia. Bez niego blok zapisze się
                      w bibliotece, ale nie da się go zastosować do ofert.
                    </p>
                  )}

                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleFile(file);
                    }}
                  />
                  {pendingFile && whiteChoice.panel && (
                    <div className="space-y-2">
                      {whiteChoice.panel}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={whiteChoice.busy || uploading || saving}
                          onClick={uploadChosen}
                        >
                          <Upload className="mr-1.5 h-4 w-4" />
                          Wgraj wybraną wersję
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setPendingFile(null);
                            if (fileRef.current) fileRef.current.value = "";
                          }}
                        >
                          Anuluj
                        </Button>
                      </div>
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={uploading || saving || Boolean(pendingFile)}
                    onClick={() => fileRef.current?.click()}
                  >
                    {uploading ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="mr-1.5 h-4 w-4" />
                    )}
                    {imageUrl ? "Podmień zdjęcie" : "Wgraj zdjęcie"}
                  </Button>
                  <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                    JPEG, PNG albo WEBP, do {Math.round(MAX_IMAGE_BYTES / 1024)} kB.
                    Plik trafia od razu do Allegro, a jego oryginał zostaje
                    u nas — Allegro kasuje zdjęcia, które przez dłuższy czas nie
                    trafiły do żadnej oferty, więc bez kopii blok mógłby
                    z czasem stracić obrazek.
                  </p>
                </div>
              </SubPanel>
            )}

            {blockNeedsText(type) && (
              <div className="space-y-1.5">
                <div className="flex items-end justify-between gap-3">
                  <Label>Treść</Label>
                  <span className="num text-[11.5px] text-muted-foreground">
                    {textLength} / {MAX_BLOCK_CONTENT_CHARS} znaków
                  </span>
                </div>
                <RichText
                  value={contentHtml}
                  onChange={setContentHtml}
                  placeholder="Nagłówek pogrubiony, pod nim 2–3 krótkie akapity…"
                />
                <p className="text-[11.5px] text-muted-foreground">
                  Allegro przyjmuje tylko nagłówki, akapity, listy i pogrubienie.
                  Wszystko inne pasek formatowania i tak odrzuci.
                </p>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="blok-wygasa">Data wygaśnięcia (opcjonalnie)</Label>
              <Input
                id="blok-wygasa"
                type="date"
                value={expiresAt}
                onChange={(e) => setExpiresAt(e.target.value)}
                className="max-w-[12rem]"
              />
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                Po tej dacie blok dostanie w bibliotece pieczątkę „do wycofania".
                Nic nie zniknie samo — wycofanie zawsze uruchamiasz świadomie.
              </p>
            </div>
          </div>

          {/* ---------- Podgląd ---------- */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="overline text-champagne-ink">Podgląd jak na Allegro</p>
              {activeCount > 0 && (
                <Badge variant="success">aktywny w {activeCount}</Badge>
              )}
            </div>
            <DescriptionPreview
              description={
                previewSection.items.length > 0
                  ? { sections: [previewSection] }
                  : null
              }
              emptyLabel="Uzupełnij treść albo wgraj zdjęcie, żeby zobaczyć podgląd."
            />
            <p className="text-[11.5px] leading-relaxed text-muted-foreground">
              Tak samo renderuje to zakładka „Edycja opisów" — przy układzie
              „zdjęcie i tekst" Allegro ustawia zdjęcie po lewej, a tekst po
              prawej.
            </p>
          </div>
        </div>

        {problems.length > 0 && (
          <ul className="space-y-1 rounded-[12px] border border-warning/40 bg-warning/10 p-4 text-[12.5px] text-warning-ink">
            {problems.slice(0, 5).map((p, i) => (
              <li key={i}>• {p}</li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving || uploading || problems.length > 0}
          >
            {saving ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-4 w-4" />
            )}
            Zapisz blok
          </Button>
          <Button type="button" variant="outline" onClick={onBack}>
            Anuluj
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
