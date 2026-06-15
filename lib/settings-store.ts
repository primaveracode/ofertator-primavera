/**
 * Przechowywanie ustawień aplikacji PO STRONIE SERWERA.
 * Tu trafia m.in. klucz Anthropic wpisany w UI — dzięki temu klucz nigdy nie
 * jest trzymany w przeglądarce. Backend (pliki .data/ lub Redis) wybiera
 * automatycznie lib/storage.ts.
 */
import { readJson, writeJson } from "@/lib/storage";

interface AppSettings {
  anthropicApiKey?: string;
}

const STORE_KEY = "settings";

async function readSettings(): Promise<AppSettings> {
  return (await readJson<AppSettings>(STORE_KEY)) ?? {};
}

async function writeSettings(settings: AppSettings): Promise<void> {
  await writeJson(STORE_KEY, settings);
}

export async function getStoredAnthropicKey(): Promise<string | undefined> {
  const settings = await readSettings();
  const key = settings.anthropicApiKey?.trim();
  return key || undefined;
}

export async function setStoredAnthropicKey(key: string): Promise<void> {
  const settings = await readSettings();
  settings.anthropicApiKey = key.trim();
  await writeSettings(settings);
}

export async function clearStoredAnthropicKey(): Promise<void> {
  const settings = await readSettings();
  delete settings.anthropicApiKey;
  await writeSettings(settings);
}
