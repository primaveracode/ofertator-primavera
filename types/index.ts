import type { ModelOption } from "@/config/models";

export type { ModelOption };

/** Pojedynczy wiersz sparsowany z wklejonego tekstu. */
export interface ParsedRow {
  id: string; // ID oferty Allegro ("" jeśli nie podano / nieprawidłowe)
  originalTitle: string;
  lineNumber: number;
}

/** Status optymalizacji pojedynczego wiersza w UI. */
export type RowStatus = "idle" | "queued" | "loading" | "done" | "error";

/** Status zapisu pojedynczego wiersza na Allegro. */
export type AllegroSaveStatus = "none" | "saving" | "saved" | "pending" | "error";

// ---- /api/optimize ----------------------------------------------------------

export interface OptimizeRequestBody {
  title: string;
  model: string;
  systemPrompt?: string;
}

export interface OptimizeResponseBody {
  title: string; // zoptymalizowany tytuł
  charCount: number;
}

export interface ApiErrorBody {
  error: string;
  code?: string;
  retryAfter?: number; // sekundy do odczekania przy limicie zapytań (429)
}

// ---- /api/allegro -----------------------------------------------------------

export interface AllegroAccountInfo {
  id: string;
  label: string;
  active: boolean;
}

export interface AllegroStatusResponse {
  configured: boolean; // czy ustawiono zmienne środowiskowe
  connected: boolean; // czy jest aktywne, ważne konto
  env: "production" | "sandbox";
  accounts: AllegroAccountInfo[]; // konta zalogowane w bieżącym środowisku
  activeId: string | null;
  activeLabel?: string;
}

/** Status klucza Anthropic (bez ujawniania samego klucza). */
export interface AnthropicKeyStatus {
  configured: boolean;
  source: "stored" | "env" | "none"; // skąd pochodzi używany klucz
  masked?: string; // zamaskowany podgląd, np. "sk-ant-…ABCD"
}

// ---- Kopiowanie ofert między kontami ----------------------------------------

export interface CopyOfferFields {
  images: boolean;
  description: boolean;
  parameters: boolean;
  delivery: boolean;
  returns: boolean;
  warranty: boolean;
  price: boolean;
  quantity: boolean;
}

export interface CopyOfferRequest {
  offerId: string;
  sourceAccountId: string;
  targetAccountId: string;
  publish: boolean;
  fields: CopyOfferFields;
}

export interface CopyOfferResult {
  ok: boolean;
  newOfferId?: string;
  status?: string; // ACTIVE / INACTIVE (szkic) / error
  copied: string[];
  skipped: string[];
  warnings: string[];
  message?: string;
  editUrl?: string;
}

export interface AllegroSaveRequestItem {
  offerId: string;
  title: string;
}

export interface AllegroSaveRequestBody {
  items: AllegroSaveRequestItem[];
}

export interface AllegroSaveResultItem {
  offerId: string;
  status: "saved" | "pending" | "error";
  operationId?: string;
  message?: string;
}

export interface AllegroSaveResponseBody {
  results: AllegroSaveResultItem[];
}

// ---- Model wiersza w UI -----------------------------------------------------

export interface ResultRow {
  key: string; // stabilny, unikalny klucz wiersza
  id: string; // ID oferty Allegro
  originalTitle: string;
  newTitle: string; // edytowalny tytuł po optymalizacji
  status: RowStatus;
  error?: string;
  selected: boolean; // zaznaczony do zapisu na Allegro
  allegroStatus: AllegroSaveStatus;
  allegroMessage?: string;
}
