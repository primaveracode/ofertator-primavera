"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
} from "lucide-react";

import { useSettings } from "@/components/settings-provider";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CopyOfferFields, CopyOfferResult } from "@/types";

const FIELD_DEFS: { key: keyof CopyOfferFields; label: string }[] = [
  { key: "images", label: "Obrazy" },
  { key: "description", label: "Opis" },
  { key: "parameters", label: "Parametry" },
  { key: "delivery", label: "Dostawa" },
  { key: "returns", label: "Zwroty" },
  { key: "warranty", label: "Gwarancja" },
  { key: "price", label: "Cena" },
  { key: "quantity", label: "Ilość" },
];

const ALL_TRUE: CopyOfferFields = {
  images: true,
  description: true,
  parameters: true,
  delivery: true,
  returns: true,
  warranty: true,
  price: true,
  quantity: true,
};

export function OfferCopy() {
  const { allegro } = useSettings();
  const accounts = React.useMemo(() => allegro?.accounts ?? [], [allegro]);

  const [offerId, setOfferId] = React.useState("");
  const [sourceId, setSourceId] = React.useState("");
  const [targetId, setTargetId] = React.useState("");
  const [publish, setPublish] = React.useState(true);
  const [fields, setFields] = React.useState<CopyOfferFields>(ALL_TRUE);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [result, setResult] = React.useState<CopyOfferResult | null>(null);

  // domyślne konto źródłowe = aktywne
  React.useEffect(() => {
    if (accounts.length > 0 && !sourceId) {
      setSourceId(allegro?.activeId ?? accounts[0].id);
    }
  }, [accounts, allegro?.activeId, sourceId]);

  const toggleField = (key: keyof CopyOfferFields) =>
    setFields((f) => ({ ...f, [key]: !f[key] }));

  const sourceLabel = accounts.find((a) => a.id === sourceId)?.label ?? "—";
  const targetLabel = accounts.find((a) => a.id === targetId)?.label ?? "—";
  const selectedFields = FIELD_DEFS.filter((d) => fields[d.key]).map((d) => d.label);

  const canCopy =
    Boolean(allegro?.connected) &&
    offerId.trim().length > 0 &&
    sourceId.length > 0 &&
    targetId.length > 0 &&
    sourceId !== targetId &&
    selectedFields.length > 0 &&
    !loading;

  const handleConfirmCopy = async () => {
    setConfirmOpen(false);
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch("/api/allegro/copy", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          offerId: offerId.trim(),
          sourceAccountId: sourceId,
          targetAccountId: targetId,
          publish,
          fields,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data?.error || "Nie udało się skopiować oferty.");
        setResult({
          ok: false,
          copied: [],
          skipped: [],
          warnings: [],
          status: "error",
          message: data?.error,
        });
        return;
      }
      const r = data as CopyOfferResult;
      setResult(r);
      if (r.ok && r.status === "ACTIVE") toast.success("Ofertę skopiowano i opublikowano.");
      else if (r.ok) toast.success("Ofertę skopiowano jako szkic.");
      else toast.error("Nie udało się utworzyć oferty.");
    } catch {
      toast.error("Błąd połączenia. Spróbuj ponownie.");
    } finally {
      setLoading(false);
    }
  };

  // --- Allegro niepodłączone ---
  if (!allegro?.configured) {
    return (
      <Card className="border-dashed">
        <CardContent className="flex items-start gap-3 py-4 text-sm">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
          <p className="text-muted-foreground">
            Kopiowanie ofert wymaga połączenia z Allegro. Skonfiguruj integrację
            i zaloguj konta (szczegóły w README / ⚙️ Ustawienia).
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Kopiowanie ofert</CardTitle>
          <CardDescription>
            Skopiuj istniejącą ofertę z jednego konta Allegro na inne. Zaznacz,
            co przenieść. Obrazy są przeładowywane na konto docelowe, a
            dostawa/zwroty/gwarancja dopasowywane po nazwie.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {accounts.length < 2 && (
            <p className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
              Aby kopiować między kontami, zaloguj co najmniej 2 konta Allegro
              (górny pasek „Konto" → „Zaloguj kolejne konto").
            </p>
          )}

          {/* ID oferty */}
          <div className="space-y-1.5">
            <Label htmlFor="copy-offer-id">ID oferty do skopiowania</Label>
            <Input
              id="copy-offer-id"
              value={offerId}
              onChange={(e) => setOfferId(e.target.value.replace(/\D/g, ""))}
              placeholder="np. 18467972677"
              inputMode="numeric"
              className="font-mono"
            />
          </div>

          {/* Konta źródło -> cel */}
          <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
            <div className="space-y-1.5">
              <Label>Konto źródłowe (skąd)</Label>
              <Select value={sourceId} onValueChange={setSourceId}>
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz konto" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <ArrowRight className="mx-auto mb-2.5 hidden h-4 w-4 text-muted-foreground sm:block" />
            <div className="space-y-1.5">
              <Label>Konto docelowe (dokąd)</Label>
              <Select value={targetId} onValueChange={setTargetId}>
                <SelectTrigger>
                  <SelectValue placeholder="Wybierz konto" />
                </SelectTrigger>
                <SelectContent>
                  {accounts
                    .filter((a) => a.id !== sourceId)
                    .map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.label}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* Checkboxy pól */}
          <div className="space-y-2">
            <Label>Co skopiować?</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {FIELD_DEFS.map((d) => (
                <label
                  key={d.key}
                  className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm"
                >
                  <Checkbox
                    checked={fields[d.key]}
                    onCheckedChange={() => toggleField(d.key)}
                  />
                  {d.label}
                </label>
              ))}
            </div>
          </div>

          {/* Publikacja */}
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={publish}
              onCheckedChange={(v) => setPublish(v === true)}
            />
            Opublikuj od razu (aktywna oferta). Odznacz, by utworzyć szkic.
          </label>

          <div className="flex justify-end">
            <Button onClick={() => setConfirmOpen(true)} disabled={!canCopy}>
              {loading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Copy className="mr-1.5 h-4 w-4" />
              )}
              Kopiuj ofertę
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Wynik */}
      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              Wynik kopiowania
              {result.ok && result.status === "ACTIVE" && (
                <Badge variant="success">Opublikowano</Badge>
              )}
              {result.ok && result.status !== "ACTIVE" && (
                <Badge variant="warning">Utworzono jako szkic</Badge>
              )}
              {!result.ok && <Badge variant="destructive">Błąd</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {result.newOfferId && (
              <p>
                Nowa oferta:{" "}
                <span className="font-mono">{result.newOfferId}</span>{" "}
                {result.editUrl && (
                  <a
                    href={result.editUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                  >
                    otwórz <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </p>
            )}

            {result.copied.length > 0 && (
              <div>
                <p className="font-medium text-success">Skopiowano:</p>
                <p className="flex flex-wrap gap-1.5 pt-1">
                  {result.copied.map((c, i) => (
                    <Badge key={i} variant="success" className="font-normal">
                      <CheckCircle2 className="mr-1 h-3 w-3" />
                      {c}
                    </Badge>
                  ))}
                </p>
              </div>
            )}

            {result.skipped.length > 0 && (
              <div>
                <p className="font-medium text-warning">Pominięto:</p>
                <ul className="list-inside list-disc pt-1 text-muted-foreground">
                  {result.skipped.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </div>
            )}

            {result.warnings.length > 0 && (
              <div>
                <p className="font-medium text-warning">
                  Uwagi Allegro (do uzupełnienia w ofercie):
                </p>
                <ul className="list-inside list-disc pt-1 text-muted-foreground">
                  {result.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {result.message && (
              <p className="text-destructive">{result.message}</p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Potwierdzenie */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Skopiować ofertę?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  Oferta <span className="font-mono">{offerId}</span> zostanie
                  skopiowana z konta <strong>{sourceLabel}</strong> na{" "}
                  <strong>{targetLabel}</strong>.
                </p>
                <p>
                  Pola: {selectedFields.join(", ")}.
                </p>
                {publish ? (
                  <p className="font-medium text-destructive">
                    Nowa oferta zostanie od razu OPUBLIKOWANA (aktywna), o ile
                    Allegro nie zgłosi braków.
                  </p>
                ) : (
                  <p>Nowa oferta powstanie jako szkic (nieaktywna).</p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>
          <Separator />
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Anuluj
            </Button>
            <Button onClick={handleConfirmCopy}>
              <Copy className="mr-1.5 h-4 w-4" />
              Kopiuj
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
