/**
 * Uniwersalny magazyn danych JSON PO STRONIE SERWERA.
 *
 *  - Jeśli ustawiono UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
 *    → używa Upstash Redis (działa na hostingu serverless, np. Vercel,
 *    i jest WSPÓLNY dla całego zespołu).
 *  - W przeciwnym razie → zapis do plików w katalogu .data/ (tryb lokalny
 *    lub własny serwer z trwałym dyskiem).
 *
 * Dzięki temu ten sam kod działa lokalnie (bez konfiguracji) i w chmurze.
 */
import { promises as fs } from "fs";
import path from "path";
import { Redis } from "@upstash/redis";

const hasRedis = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN,
);

let redisClient: Redis | null = null;
function getRedis(): Redis {
  if (!redisClient) redisClient = Redis.fromEnv();
  return redisClient;
}

const DATA_DIR = path.join(process.cwd(), ".data");
const REDIS_PREFIX = "ofertator:";

function isServerless(): boolean {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

export async function readJson<T>(key: string): Promise<T | null> {
  if (hasRedis) {
    const value = await getRedis().get<T>(REDIS_PREFIX + key);
    return value ?? null;
  }
  try {
    const raw = await fs.readFile(path.join(DATA_DIR, `${key}.json`), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeJson(key: string, value: unknown): Promise<void> {
  if (hasRedis) {
    await getRedis().set(REDIS_PREFIX + key, value);
    return;
  }
  if (isServerless()) {
    throw new Error(
      "Brak trwalego magazynu danych. Na hostingu serverless (np. Vercel) skonfiguruj Upstash Redis (UPSTASH_REDIS_REST_URL i UPSTASH_REDIS_REST_TOKEN). Szczegoly w README, sekcja Wdrozenie.",
    );
  }
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(
    path.join(DATA_DIR, `${key}.json`),
    JSON.stringify(value, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );
}

export async function deleteKey(key: string): Promise<void> {
  if (hasRedis) {
    await getRedis().del(REDIS_PREFIX + key);
    return;
  }
  try {
    await fs.unlink(path.join(DATA_DIR, `${key}.json`));
  } catch {
    // brak pliku — nic do zrobienia
  }
}
