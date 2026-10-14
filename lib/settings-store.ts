/**
 * Przechowywanie ustawień aplikacji PO STRONIE SERWERA.
 * Tu trafia m.in. klucz Anthropic wpisany w UI — dzięki temu klucz nigdy nie
 * jest trzymany w przeglądarce. Backend (pliki .data/ lub Redis) wybiera
 * automatycznie lib/storage.ts.
 */
import { readJson, usesSharedStore, writeJson } from "@/lib/storage";

interface AppSettings {
  anthropicApiKey?: string;
}

const STORE_KEY = "settings";

/*
 * Pamięć odczytu (14.10, tylko przy Upstash): klucz Anthropic był czytany z bazy
 * przy KAŻDYM wywołaniu modelu (tysiące razy na przebieg analizy). Zmiana klucza
 * w Ustawieniach działa od razu na tej instancji, na pozostałych najpóźniej po
 * READ_CACHE_MS.
 */
const READ_CACHE_MS = 60_000;
let cached: { settings: AppSettings; at: number } | null = null;

async function readSettings(): Promise<AppSettings> {
  if (usesSharedStore() && cached && Date.now() - cached.at < READ_CACHE_MS) {
    return { ...cached.settings };
  }
  const settings = (await readJson<AppSettings>(STORE_KEY)) ?? {};
  if (usesSharedStore()) cached = { settings: { ...settings }, at: Date.now() };
  return settings;
}

async function writeSettings(settings: AppSettings): Promise<void> {
  await writeJson(STORE_KEY, settings);
  cached = { settings: { ...settings }, at: Date.now() };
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
