/**
 * Checker dubli na żywo (Etap 3 audytu, `docs/DUPLICATES_AUDIT.md`).
 *
 * Plan Vercel Hobby pozwala na cron raz na dobę, więc w ciągu dnia checker
 * uruchamia otwarta karta ofertatora (decyzja użytkownika 05.11) — serwer
 * dopuszcza jeden krok naraz, więc kilka kart nie dubluje pracy.
 */

/** Co ile otwarta karta prosi serwer o krok checkera. */
export const DUP_WATCH_INTERVAL_MS = 10 * 60 * 1000;

/** Ile zdarzeń „nowy dubel” trzymamy (najstarsze przejrzane wypadają pierwsze). */
export const DUP_WATCH_MAX_EVENTS = 500;
