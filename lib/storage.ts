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

/**
 * Czy dane leżą we WSPÓLNYM magazynie (Upstash). Moduły trzymające krótką pamięć
 * odczytu (konta, ustawienia) włączają ją tylko wtedy — w trybie plikowym odczyt
 * jest lokalny i darmowy, a pamięć utrudniałaby testy podmieniające pliki.
 */
export function usesSharedStore(): boolean {
  return hasRedis;
}

let redisClient: Redis | null = null;
function getRedis(): Redis {
  if (!redisClient) redisClient = Redis.fromEnv();
  return redisClient;
}

const DATA_DIR = path.join(process.cwd(), ".data");

/**
 * Nazwa pliku klucza w trybie plikowym (`.data/`). Na Windowsie dwukropek w nazwie pliku
 * jest zabroniony (NTFS czyta go jako strumień danych), a klucze w rodzaju
 * `dedup-snapshot:{konto}:{oferta}` go mają — lokalnie zapis kopii oferty w 06 kończył się
 * błędem. Dlatego TYLKO na Windowsie `:` → `%3A`; na innych systemach nazwa bez zmian,
 * więc istniejące pliki `.data/` dalej się czytają. Upstash (produkcja) tego nie dotyczy.
 */
export function localFileName(key: string, platform: string = process.platform): string {
  return `${platform === "win32" ? key.replace(/:/g, "%3A") : key}.json`;
}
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
    const raw = await fs.readFile(path.join(DATA_DIR, localFileName(key)), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Zapis jednego klucza. `ttlSeconds` (pakiet P5) — czas życia w Redisie, żeby
 * kopie i historia nie rosły w nieskończoność; w trybie plikowym ignorowany.
 */
export async function writeJson(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
  if (hasRedis) {
    if (ttlSeconds && ttlSeconds > 0) await getRedis().set(REDIS_PREFIX + key, value, { ex: ttlSeconds });
    else await getRedis().set(REDIS_PREFIX + key, value);
    return;
  }
  if (isServerless()) {
    throw new Error(
      "Brak trwalego magazynu danych. Na hostingu serverless (np. Vercel) skonfiguruj Upstash Redis (UPSTASH_REDIS_REST_URL i UPSTASH_REDIS_REST_TOKEN). Szczegoly w README, sekcja Wdrozenie.",
    );
  }
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(
    path.join(DATA_DIR, localFileName(key)),
    JSON.stringify(value, null, 2),
    { encoding: "utf8", mode: 0o600 },
  );
}

/**
 * Odczyt wielu kluczy naraz (Redis: jedno MGET). Wynik w kolejności `keys`,
 * `null` dla brakujących. Dla cache rozproszonego po wielu małych kluczach —
 * zamiast jednego dużego dokumentu czytanego i nadpisywanego w całości.
 */
export async function readJsonMany<T>(keys: string[]): Promise<Array<T | null>> {
  if (keys.length === 0) return [];
  if (hasRedis) {
    const values = await getRedis().mget<Array<T | null>>(...keys.map((k) => REDIS_PREFIX + k));
    return keys.map((_, i) => values?.[i] ?? null);
  }
  return Promise.all(keys.map((k) => readJson<T>(k)));
}

/**
 * Zapis wielu kluczy naraz (Redis: jeden pipeline), opcjonalnie z czasem
 * życia w sekundach — cache nie rośnie wtedy w nieskończoność.
 * W trybie plikowym czas życia jest ignorowany (to tryb lokalny).
 */
export async function writeJsonMany(
  entries: Array<{ key: string; value: unknown }>,
  ttlSeconds?: number,
): Promise<void> {
  if (entries.length === 0) return;
  if (hasRedis) {
    const pipe = getRedis().pipeline();
    for (const { key, value } of entries) {
      if (ttlSeconds && ttlSeconds > 0) pipe.set(REDIS_PREFIX + key, value, { ex: ttlSeconds });
      else pipe.set(REDIS_PREFIX + key, value);
    }
    await pipe.exec();
    return;
  }
  for (const { key, value } of entries) await writeJson(key, value);
}

export async function deleteKey(key: string): Promise<void> {
  if (hasRedis) {
    await getRedis().del(REDIS_PREFIX + key);
    return;
  }
  try {
    await fs.unlink(path.join(DATA_DIR, localFileName(key)));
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
 * Wyjątek: `strict: true` — wtedy zamiast pracy bez blokady leci błąd
 * `lock_timeout` (dla zapisów „odczytaj i nadpisz", gdzie kolizja GUBI wpis;
 * wywołujący sam decyduje o ponowieniu).
 */
export async function withLock<T>(
  name: string,
  fn: () => Promise<T>,
  opts: { ttlMs?: number; waitMs?: number; strict?: boolean } = {},
): Promise<T> {
  if (!hasRedis) return withLocalLock(name, fn);
  const redis = getRedis();
  const key = REDIS_PREFIX + "lock:" + name;
  const token = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const ttlMs = opts.ttlMs ?? 15_000;
  const deadline = Date.now() + (opts.waitMs ?? 8_000);

  let acquired = false;
  // Odstęp wykładniczy 120 → 1000 ms (pakiet P5): stały odstęp 120 ms przy
  // długo zajętej blokadzie dawał do ~65 zapytań SET na jedno czekanie.
  let wait = 120;
  while (Date.now() < deadline) {
    const ok = await redis.set(key, token, { nx: true, px: ttlMs });
    if (ok === "OK") {
      acquired = true;
      break;
    }
    await delay(wait + Math.floor(Math.random() * 40));
    wait = Math.min(1000, Math.round(wait * 1.6));
  }
  if (!acquired && opts.strict) throw new Error("lock_timeout");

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

/**
 * Blokada „spróbuj zająć" — w odróżnieniu od `withLock` NIE czeka i NIE
 * wykonuje pracy mimo zajętej blokady. Dla zadań, których dwie kopie naraz
 * są szkodliwe (synchronizacja indeksu: cron i przeglądarka na tym samym
 * koncie zdublowałyby zapytania do Allegro i nadpisały sobie stan).
 * Zwraca funkcję zwalniającą albo `null`, gdy blokada jest zajęta.
 */
const localTryLocks = new Map<string, number>();

export async function tryLock(
  name: string,
  ttlMs: number,
): Promise<(() => Promise<void>) | null> {
  if (!hasRedis) {
    const now = Date.now();
    const until = localTryLocks.get(name) ?? 0;
    if (until > now) return null;
    const mine = now + ttlMs;
    localTryLocks.set(name, mine);
    return async () => {
      if (localTryLocks.get(name) === mine) localTryLocks.delete(name);
    };
  }
  const redis = getRedis();
  const key = REDIS_PREFIX + "lock:" + name;
  const token = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const ok = await redis.set(key, token, { nx: true, px: ttlMs });
  if (ok !== "OK") return null;
  return async () => {
    try {
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        [key],
        [token],
      );
    } catch {
      // Wygaśnie po TTL.
    }
  };
}

/** Usuwa wiele kluczy naraz (Redis: jedno DEL). Brakujące klucze są pomijane. */
export async function deleteKeys(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  if (hasRedis) {
    for (let i = 0; i < keys.length; i += 500) {
      await getRedis().del(...keys.slice(i, i + 500).map((k) => REDIS_PREFIX + k));
    }
    return;
  }
  for (const k of keys) await deleteKey(k);
}

// ---- Liczniki, których błąd odczytu nie może udawać zera (S-B, dzienny limit AI) ----

export type Counters = Record<string, number>;

/** Uszkodzony zapis = wyjątek (nie „brak danych”). */
function validCounters(value: unknown): Counters {
  const ok =
    value !== null &&
    typeof value === "object" &&
    Object.values(value).length > 0 &&
    Object.values(value).every((n) => Number.isSafeInteger(n) && n >= 0);
  if (!ok) throw new Error("invalid_counters");
  return value as Counters;
}

async function readCounterFile(key: string): Promise<Counters | null> {
  // Pliki są osobne dla każdej instancji — na Vercelu taki licznik nic by nie liczył.
  if (isServerless() || process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview") {
    throw new Error("shared_counters_required");
  }
  try {
    return validCounters(JSON.parse(await fs.readFile(path.join(DATA_DIR, key + ".json"), "utf8")));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Odczyt liczników; `null` = jeszcze nie istnieją, awaria magazynu = wyjątek. */
export async function readCounters(key: string): Promise<Counters | null> {
  if (hasRedis) {
    const value = await getRedis().hgetall(REDIS_PREFIX + key);
    return value === null ? null : validCounters(value);
  }
  return withLocalLock("counters." + key, () => readCounterFile(key));
}

/** Atomowo dodaje do kilku liczników jednego klucza i zwraca ich nowe wartości. Awaria magazynu = wyjątek. */
export async function addCounters(key: string, ttlSeconds: number, delta: Counters): Promise<Counters> {
  const fields = Object.keys(delta);
  if (hasRedis) {
    const tx = getRedis().multi();
    for (const field of fields) tx.hincrby(REDIS_PREFIX + key, field, delta[field]);
    tx.expire(REDIS_PREFIX + key, ttlSeconds);
    const values = await tx.exec<number[]>();
    return validCounters(Object.fromEntries(fields.map((field, i) => [field, values[i]])));
  }
  return withLocalLock("counters." + key, async () => {
    const next: Counters = { ...(await readCounterFile(key)) };
    for (const field of fields) next[field] = (next[field] ?? 0) + delta[field];
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(path.join(DATA_DIR, key + ".json"), JSON.stringify(validCounters(next)), "utf8");
    return next;
  });
}
