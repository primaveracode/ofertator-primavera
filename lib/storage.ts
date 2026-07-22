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

// ---- Blokady (serializacja zapisów współdzielonego stanu) -------------------

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Mutex w pamięci procesu — używany w trybie plikowym (lokalny dev), gdzie nie
// ma Redisa, ale serwer dev i tak może obsługiwać żądania równolegle.
const localChains = new Map<string, Promise<unknown>>();
function withLocalLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const prev = localChains.get(name) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  // Łańcuch nigdy nie odrzuca, więc kolejni czekający nie „dziedziczą" błędu.
  localChains.set(
    name,
    run.then(
      () => {},
      () => {},
    ),
  );
  return run;
}

/**
 * Wykonuje `fn` w sekcji krytycznej chronionej blokadą o nazwie `name`.
 *  - Z Redisem: rozproszona blokada (SET NX PX + atomowe zwolnienie skryptem
 *    Lua), dzięki czemu równoległe lambdy (np. na Vercel) nie nadpisują sobie
 *    nawzajem zapisanego stanu.
 *  - Bez Redisa: mutex w pamięci procesu.
 * Po przekroczeniu czasu oczekiwania `fn` wykonuje się mimo wszystko — lepsze
 * to niż zawieszenie żądania; pojedyncza kolizja i tak jest samonaprawialna.
 */
export async function withLock<T>(
  name: string,
  fn: () => Promise<T>,
  opts: { ttlMs?: number; waitMs?: number } = {},
): Promise<T> {
  if (!hasRedis) return withLocalLock(name, fn);
  const redis = getRedis();
  const key = REDIS_PREFIX + "lock:" + name;
  const token = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const ttlMs = opts.ttlMs ?? 15_000;
  const deadline = Date.now() + (opts.waitMs ?? 8_000);

  let acquired = false;
  while (Date.now() < deadline) {
    const ok = await redis.set(key, token, { nx: true, px: ttlMs });
    if (ok === "OK") {
      acquired = true;
      break;
    }
    await delay(120);
  }

  try {
    return await fn();
  } finally {
    if (acquired) {
      try {
        // Zwolnij tylko własną blokadę (atomowo) — nie skasuj cudzej po TTL.
        await redis.eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          [key],
          [token],
        );
      } catch {
        // Trudno — blokada i tak wygaśnie po TTL.
      }
    }
  }
}
