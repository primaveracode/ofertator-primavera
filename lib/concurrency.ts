/**
 * Uruchamia zadania równolegle z limitem współbieżności,
 * zachowując kolejność wyników zgodną z kolejnością wejścia.
 *
 * WAŻNE: `worker` nie powinien rzucać wyjątków — powinien sam łapać błędy
 * i zwracać wynik (np. obiekt ze statusem), aby jeden błąd nie przerwał puli.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;

  const runner = async (): Promise<void> => {
    while (cursor < items.length) {
      const current = cursor++;
      results[current] = await worker(items[current], current);
    }
  };

  const poolSize = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: poolSize }, () => runner()));
  return results;
}
