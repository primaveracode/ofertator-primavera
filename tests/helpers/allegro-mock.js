/**
 * ATRAPA API ALLEGRO — na potrzeby testów ścieżki ZAMYKANIA ofert.
 *
 * Dlaczego istnieje: adres API był zaszyty na stałe w `getAllegroConfig`, więc
 * jedynym sposobem sprawdzenia, czy raport mówi prawdę, był przebieg na żywym
 * koncie. Dokładnie ta luka pozwoliła fałszywemu sukcesowi dojechać na produkcję.
 *
 * Atrapa odtwarza to, co w API Allegro jest istotne dla tej funkcji:
 *  - `GET  /sale/product-offers/{id}`                       — stan oferty,
 *  - `GET  /sale/products?phrase=…&mode=GTIN`, `/sale/products/{id}` — katalog (options.products),
 *  - `PUT  /sale/offer-publication-commands/{uuid}`         — zlecenie polecenia,
 *  - `GET  /sale/offer-publication-commands/{uuid}`         — `taskCount`,
 *  - `GET  /sale/offer-publication-commands/{uuid}/tasks`   — WYNIK PER OFERTA.
 *
 * Kluczowa cecha: polecenie jest **asynchroniczne**, tak jak w Allegro. Oferta
 * zmienia `publication.status` dopiero wtedy, gdy scenariusz na to pozwoli —
 * dzięki temu da się odtworzyć „2xx, a oferta nadal aktywna".
 */
const http = require("node:http");

/**
 * @typedef {Object} OfferSpec
 * @property {string} id
 * @property {string} [name]
 * @property {string} [status]            publication.status (domyślnie ACTIVE)
 * @property {string} [ean]
 * @property {number} [price]
 * @property {string} [format]            sellingMode.format (domyślnie BUY_NOW)
 * @property {number} [httpStatus]        wymuszony kod odpowiedzi GET oferty
 * @property {boolean} [readFailAfterCommand] po poleceniu publikacji GET oferty zwraca 500 (zapis poszedł, odczyt pada)
 * @property {'SUCCESS'|'FAIL'|'PROCEEDING'} [taskStatus]  wynik zadania polecenia
 * @property {string} [taskMessage]
 * @property {'SUCCESS'|'FAIL'|'PROCEEDING'} [endTaskStatus] wynik zadania TYLKO w poleceniach publikacji
 *   (np. HARD_END: zerowanie stanu SUCCESS, a END nie — pakiet P3b); domyślnie = taskStatus
 * @property {boolean} [applyQuantity]   false = polecenie ilości „udane”, ale stan bez zmian
 * @property {boolean} [applyEnd]         czy END ma REALNIE zmienić status (domyślnie: taskStatus==='SUCCESS')
 * @property {string[]} [patchScript]     zachowanie KOLEJNYCH PATCH-y (po wyczerpaniu: "sync"):
 *   "sync"         — zapis od razu, 200,
 *   "ignore"       — 200, ale pole `images` NIE zostaje zapisane,
 *   "delayed"      — 202, zapis widoczny dopiero po `delayReads` odczytach (domyślnie 1),
 *   "503-applied"  — zapis WYKONANY, a odpowiedź 503 (Allegro zapisało i straciło połączenie),
 *   "503"          — 503 bez zapisu,
 *   "503-partial"  — 503, a zapis wykonany CZĘŚCIOWO (bez ostatniego wysłanego zdjęcia),
 *   "drop-applied" — zapis wykonany, połączenie zerwane bez odpowiedzi,
 *   "drop"         — połączenie zerwane, bez zapisu,
 *   "422"          — odmowa walidacji, bez zapisu,
 *   "reorder"      — zapis wykonany, ale w innej kolejności (pierwsze zdjęcie na koniec),
 *   "slug"         — zapis wykonany, wgrane pliki wracają z doklejoną nazwą (inny adres),
 *   "extra"        — zapis wykonany, Allegro dokłada zdjęcie spoza wysyłki (`extraImage`)
 * @property {number} [delayReads]
 * @property {number} [endVisibleAfterReads] END zastosowany, ale status ENDED widać dopiero od tego
 *   odczytu oferty (wcześniejsze odczyty pokazują ACTIVE) — odtwarza opóźnienie Allegro (D-29)
 * @property {string[]} [deadUrls]        adresy, których Allegro NIE przyjmie w PATCH-u (422)
 * @property {boolean|null} [republish]   `publication.republish` w pełnej ofercie (domyślnie false;
 *   `null` = pole pominięte w odpowiedzi)
 * @property {boolean} [descriptionImagesInGallery] REGUŁA ALLEGRO (09.11): każde zdjęcie z OPISU jest też
 *   w galerii — brakujące Allegro dokłada na koniec `images` (po pliku, nie po adresie). Domyślnie wyłączona,
 *   żeby nie zmieniać starszych scenariuszy; włącza ją też opcja atrapy o tej samej nazwie.
 */

/** Identyfikator pliku allegroimg (`ab1/cd1`) — jak `imageId` w `lib/ean-index.ts`. */
function mockImageKey(url) {
  const m = String(url ?? "").match(/^https?:\/\/[a-z0-9-]+\.allegroimg\.com\/(?:original|s\d+)\/([0-9a-z]+\/[0-9a-z]+)/i);
  return m ? m[1].toLowerCase() : String(url ?? "");
}

/** Reguła Allegro: zdjęcia opisu, których nie ma w galerii, lądują na jej końcu (stan zapamiętany). */
function enforceDescriptionImages(spec) {
  if (!spec.descriptionImagesInGallery) return;
  const have = new Set((spec.images ?? []).map(mockImageKey));
  for (const s of spec.description?.sections ?? []) {
    for (const it of s.items ?? []) {
      if (String(it?.type).toUpperCase() !== "IMAGE" || !it.url) continue;
      const k = mockImageKey(it.url);
      if (have.has(k)) continue;
      have.add(k);
      spec.images = [...(spec.images ?? []), it.url];
    }
  }
}

function offerPayload(spec) {
  enforceDescriptionImages(spec);
  return {
    id: spec.id,
    name: spec.name ?? `Oferta ${spec.id}`,
    publication: {
      status: spec.status ?? "ACTIVE",
      startedAt: "2026-01-01T10:00:00Z",
      // Prawdziwe Allegro zwraca `republish` w pełnej ofercie (nie na liście ofert).
      ...(spec.republish === null ? {} : { republish: spec.republish ?? false }),
    },
    sellingMode: {
      format: spec.format ?? "BUY_NOW",
      price: { amount: String(spec.price ?? 49.99), currency: "PLN" },
    },
    // 🔴 CELOWO BEZ `stock.sold`, `stats` i `publication.startedAt`.
    // Prawdziwe `GET /sale/product-offers/{id}` ich nie zwraca — potwierdzone
    // na realnym koncie 2026-09-16. Gdyby atrapa je tu podawała, test
    // dociągania statystyk przechodziłby z fałszywych powodów.
    stock: { available: spec.stockAvailable ?? 5 },
    // Sygnatura sprzedawcy — prawdziwe Allegro zwraca ją też w pełnej ofercie.
    ...(spec.externalId ? { external: { id: spec.externalId } } : {}),
    // Data utworzenia oferty (pełna oferta ma `createdAt`) — raport „Duble na wszystkich kontach".
    ...(spec.createdAt ? { createdAt: spec.createdAt } : {}),
    parameters: spec.ean
      ? [{ id: "225693", name: "EAN (GTIN)", values: [spec.ean], options: { isGTIN: true } }]
      : [],
    // Galeria i opis to DWA NIEZALEŻNE pola — atrapa musi je rozróżniać,
    // inaczej test „zdjęcie bloku zostaje w galerii" nie miałby czego sprawdzać.
    images: (spec.images ?? []).map((url) => ({ url })),
    description: spec.description ?? { sections: [] },
    // „Poprawa miniatur": kategoria (Erotyka) i karta produktu z katalogu.
    ...(spec.categoryId ? { category: { id: spec.categoryId } } : {}),
    // `productTrustedPaths` (audyt 07.12, M2): karta z zaufanymi wartościami w samym wpisie oferty.
    ...(spec.productId || spec.productImages || spec.productTrustedPaths
      ? {
          productSet: [
            {
              product: {
                id: spec.productId ?? "prod-1",
                images: (spec.productImages ?? []).map((url) => ({ url })),
                ...(spec.productTrustedPaths ? { trustedContent: { paths: spec.productTrustedPaths } } : {}),
              },
            },
          ],
        }
      : {}),
  };
}

/**
 * @param {Object} options
 * @param {OfferSpec[]} options.offers
 * @param {Object} [options.command]  sterowanie odpowiedzią o STATUSIE polecenia
 * @param {boolean} [options.command.omitTaskCount]  zwróć `completedAt` BEZ `taskCount` (odtwarza „znikającą paczkę")
 * @param {number}  [options.command.putStatus]      kod odpowiedzi na PUT (domyślnie 202)
 * @param {boolean} [options.command.tasksUnavailable] `/tasks` zwraca 500
 * @param {number}  [options.command.statusDropFirstN]    pierwsze N odpytań o status polecenia zrywa połączenie
 * @param {number}  [options.command.statusGarbageFirstN] pierwsze N odpytań o status zwraca 200 z treścią nie-JSON
 * @param {number}  [options.command.tasksDropFirstN]     pierwsze N odczytów `/tasks` zrywa połączenie
 * @param {number}  [options.rateLimitFirstN]        pierwsze N żądań zwróci 429
 * @param {number}  [options.serverErrorFirstN]      pierwsze N żądań zwróci 503
 * @param {string[]} [options.unauthorizedTokens]    tokeny, którym KAŻDE żądanie zwróci 401 (unieważniony token)
 */
async function startAllegroMock(options) {
  const offers = new Map();
  const descRule = options.descriptionImagesInGallery === true;
  for (const spec of options.offers ?? []) {
    // `status` ustawiamy JAWNIE, bo atrapa trzyma „prawde o marketplace"
    // i testy porownuja z nia raport.
    offers.set(String(spec.id), {
      ...(descRule ? { descriptionImagesInGallery: true } : {}),
      ...spec,
      id: String(spec.id),
      status: spec.status ?? "ACTIVE",
    });
  }
  const command = options.command ?? {};
  let statusDropLeft = command.statusDropFirstN ?? 0;
  let statusGarbageLeft = command.statusGarbageFirstN ?? 0;
  let tasksDropLeft = command.tasksDropFirstN ?? 0;
  /** Zdarzenia ofert (`GET /sale/offer-events`), w kolejności. */
  const offerEvents = [...(options.offerEvents ?? [])];
  const calls = [];
  /** Adresy, których nie da się wgrać ponownie (`POST /sale/images`). */
  const uploadFailUrls = new Set(options.uploadFailUrls ?? []);
  let uploadCounter = 0;
  /** Pliki wgrane binarnie: { token, bytes, type, location }. */
  const binaryUploads = [];
  let rateLimitLeft = options.rateLimitFirstN ?? 0;
  let serverErrorLeft = options.serverErrorFirstN ?? 0;
  /** commandId → lista ID ofert w poleceniu */
  const commands = new Map();
  const quantityLog = [];
  const createdOffers = [];
  /** Scenariusz kolejnych POST /sale/product-offers: "503" | "503-applied" | "drop-applied" | "422" (potem zwykłe 201). */
  const createScript = [...(options.createScript ?? [])];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);
    calls.push({ method: req.method, path: pathname });
    // Token konta z nagłówka — oferta z polem `token` należy tylko do tego konta
    // (cudze konto dostaje 403 przy odczycie i nie widzi jej na liście, jak w Allegro).
    const bearer = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const visible = (spec) => !spec.token || spec.token === bearer;

    const send = (status, body) => {
      const payload = JSON.stringify(body ?? {});
      res.writeHead(status, {
        "Content-Type": "application/vnd.allegro.public.v1+json",
        "Content-Length": Buffer.byteLength(payload),
      });
      res.end(payload);
    };

    if ((options.unauthorizedTokens ?? []).includes(bearer)) {
      return send(401, { error: "invalid_token", error_description: "Access token expired" });
    }
    if (rateLimitLeft > 0) {
      rateLimitLeft--;
      res.writeHead(429, { "retry-after": "1", "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    if (serverErrorLeft > 0) {
      serverErrorLeft--;
      send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
      return;
    }

    // ---- GET /sale/offers (LISTA) ----
    // 🔴 Odwzorowuje kluczową asymetrię prawdziwego Allegro: dane HANDLOWE
    // (stock.sold, stats.*, publication.startedAt) są TYLKO tutaj, a pełna
    // oferta ich nie zwraca. To właśnie ta asymetria sprawiała, że w raporcie
    // duplikatów sprzedaż pokazywała się jako „—".
    if (pathname === "/sale/offers" && req.method === "GET") {
      const wanted = url.searchParams.getAll("offer.id");
      if (options.listUnavailable) {
        return send(500, { errors: [{ userMessage: "Lista ofert niedostępna." }] });
      }
      let picked = (wanted.length ? wanted : [...offers.keys()])
        .map((id) => offers.get(String(id)))
        .filter(Boolean)
        .filter(visible);
      // Filtr `name` jak w Allegro: fragment tytułu, bez rozróżniania wielkości liter.
      const nameFilter = (url.searchParams.get("name") ?? "").trim().toLowerCase();
      if (nameFilter) {
        picked = picked.filter((spec) => String(spec.name ?? `Oferta ${spec.id}`).toLowerCase().includes(nameFilter));
      }
      // Opcjonalnie (indeks „Zmiany zdjęć po EAN"): filtr statusów i stronicowanie
      // jak w Allegro. Domyślnie wyłączone — starsze testy liczą na pełną listę.
      let listTotal = picked.length;
      if (options.listFiltersAndPages) {
        const statuses = url.searchParams.getAll("publication.status");
        if (statuses.length) picked = picked.filter((spec) => statuses.includes(spec.status ?? "ACTIVE"));
        listTotal = picked.length;
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Math.min(Number(url.searchParams.get("limit") ?? 20), options.maxListPage ?? 1000);
        picked = picked.slice(offset, offset + limit);
        // Lista urwana: od tego offsetu pusta strona, choć `totalCount` mówi, że ofert jest więcej.
        if (options.listEmptyFromOffset != null && offset >= options.listEmptyFromOffset) picked = [];
      }
      return send(200, {
        offers: picked.map((spec) => ({
          id: spec.id,
          name: spec.name ?? `Oferta ${spec.id}`,
          publication: {
            status: spec.status ?? "ACTIVE",
            startedAt: spec.startedAt ?? "2026-01-10T09:00:00Z",
          },
          sellingMode: { price: { amount: String(spec.price ?? 49.99), currency: "PLN" } },
          stock: { available: spec.stockAvailable ?? 5, sold: spec.sold ?? 0 },
          stats: {
            watchersCount: spec.watchersCount ?? 0,
            visitsCount: spec.visitsCount ?? 0,
          },
          external: { id: spec.externalId },
          ...(spec.images && spec.images[0] ? { primaryImage: { url: spec.images[0] } } : {}),
          ...(spec.categoryId ? { category: { id: spec.categoryId } } : {}),
        })),
        count: picked.length,
        totalCount: listTotal,
      });
    }

    // ---- GET /sale/offer-events ---- (zdarzenia od kursora `from`, options.offerEvents)
    if (pathname === "/sale/offer-events" && req.method === "GET") {
      const from = url.searchParams.get("from");
      const limit = Number(url.searchParams.get("limit") ?? 100);
      let start = 0;
      if (from) {
        const i = offerEvents.findIndex((e) => e.id === from);
        start = i >= 0 ? i + 1 : 0;
      }
      // Jak prawdziwe Allegro: tylko zdarzenia ofert sprzedawcy z tokenu (oferta bez
      // właściciela albo już usunięta z atrapy — widoczna dla wszystkich, jak dotąd).
      const own = (e) => {
        const owner = offers.get(String(e.offerId))?.token;
        return !owner || owner === bearer;
      };
      return send(200, {
        offerEvents: offerEvents.slice(start).filter(own).slice(0, limit).map((e) => ({
          id: e.id,
          type: e.type,
          occurredAt: "2026-10-09T10:00:00.000Z",
          offer: { id: e.offerId },
        })),
      });
    }

    // ---- GET /sale/products… ---- (katalog: options.products = { id: { name, images, gtins } })
    if (pathname === "/sale/products" && req.method === "GET") {
      if (options.productsForbidden) return send(403, { errors: [{ userMessage: "Brak uprawnień do katalogu." }] });
      const phrase = url.searchParams.get("phrase") ?? "";
      const mode = url.searchParams.get("mode");
      const found = Object.entries(options.products ?? {})
        .filter(([, p]) => mode === "GTIN" && (p.gtins ?? []).includes(phrase))
        .map(([id, p]) => ({ id, name: p.name, images: (p.images ?? []).map((u) => ({ url: u })) }));
      return send(200, { products: found });
    }
    const productMatch = pathname.match(/^\/sale\/products\/([^/]+)$/);
    if (productMatch && req.method === "GET") {
      if (options.productsForbidden) return send(403, { errors: [{ userMessage: "Brak uprawnień do katalogu." }] });
      const p = (options.products ?? {})[productMatch[1]];
      if (!p) return send(404, { errors: [{ userMessage: "Nie znaleziono produktu." }] });
      return send(200, {
        id: productMatch[1],
        name: p.name,
        images: (p.images ?? []).map((u) => ({ url: u })),
        // „Zaufane wartości" karty (od 07.2025): `trustedPaths: ["images", …]` → karta blokuje zdjęcia oferty.
        ...(p.trustedPaths ? { trustedContent: { paths: p.trustedPaths } } : {}),
      });
    }

    // ---- GET /sale/categories/{id} ---- (drzewo kategorii: options.categories)
    const catMatch = pathname.match(/^\/sale\/categories\/([^/]+)$/);
    if (catMatch && req.method === "GET") {
      const cat = (options.categories ?? {})[catMatch[1]];
      if (!cat) return send(404, { errors: [{ userMessage: "Nie znaleziono kategorii." }] });
      return send(200, { id: catMatch[1], name: cat.name, parent: cat.parent ? { id: cat.parent } : null });
    }

    // ---- Ustawienia konta (kopiowanie ofert): /sale/shipping-rates itd. ----
    // `options.accountSettings[token][kolekcja]` = [{ id, name }]; `options.settingsFail`
    // = lista kolekcji, które odpowiadają 503 (nieudany odczyt ≠ „konto nie ma").
    const settingsMatch = pathname.match(/^\/sale\/(shipping-rates|return-policies|warranties|implied-warranties)$/);
    if (settingsMatch && req.method === "GET") {
      const coll = settingsMatch[1];
      if ((options.settingsFail ?? []).includes(coll)) {
        return send(503, { errors: [{ userMessage: "Chwilowa awaria." }] });
      }
      const key = {
        "shipping-rates": "shippingRates",
        "return-policies": "returnPolicies",
        warranties: "warranties",
        "implied-warranties": "impliedWarranties",
      }[coll];
      const items = ((options.accountSettings ?? {})[bearer] ?? {})[key] ?? [];
      return send(200, { [key]: items });
    }

    // ---- POST /sale/product-offers ---- (kopiowanie: nowa oferta na koncie z tokenu)
    if (pathname === "/sale/product-offers" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let parsed = {};
        try {
          parsed = JSON.parse(body || "{}");
        } catch {
          /* puste ciało */
        }
        const cmode = createScript.shift() ?? "ok";
        // Odmowa (422) i błąd serwera BEZ skutku: oferta nie powstaje.
        if (cmode === "422") return send(422, { errors: [{ userMessage: "Brak wymaganego parametru." }] });
        if (cmode === "503") return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
        createdOffers.push({ token: bearer, payload: parsed });
        const id = String(90000000000 + createdOffers.length);
        // Nowa oferta powstaje NIEAKTYWNA (jak w Allegro bez kompletu danych) —
        // kopiowanie dobija ją poleceniem ACTIVATE.
        offers.set(id, { id, name: parsed.name, token: bearer, status: "INACTIVE" });
        // Oferta POWSTAŁA, ale klient się o tym nie dowiaduje: 503 albo zerwane połączenie.
        if (cmode === "503-applied") return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
        if (cmode === "drop-applied") {
          req.socket.destroy();
          return;
        }
        const status = options.createdStatus === null ? undefined : options.createdStatus ?? "INACTIVE";
        send(201, { id, name: parsed.name, ...(status ? { publication: { status } } : {}) });
      });
      return;
    }

    // ---- GET /sale/product-offers/{id}/operations/{opId} ---- (status zapisu tytułu)
    // `operationScript` oferty: kolejne odpowiedzi, np. ["429", "IN_PROGRESS", "SUCCESS"].
    const opMatch = pathname.match(/^\/sale\/product-offers\/([^/]+)\/operations\/([^/]+)$/);
    if (opMatch && req.method === "GET") {
      const spec = offers.get(opMatch[1]);
      if (!spec) return send(404, { errors: [{ userMessage: "Nie ma oferty." }] });
      const step = (spec.operationScript ?? []).shift() ?? "SUCCESS";
      if (step === "400-applied") {
        // Status operacji zgłasza błąd, choć tytuł FAKTYCZNIE się zapisał.
        if (spec.pendingName !== undefined) {
          spec.name = spec.pendingName;
          spec.pendingName = undefined;
        }
        return send(400, { errors: [{ userMessage: "Atrapa: operacja zgłasza błąd." }] });
      }
      if (/^\d{3}$/.test(step)) {
        return send(Number(step), { errors: [{ userMessage: `Atrapa: HTTP ${step}.` }] });
      }
      if (step === "SUCCESS" && spec.pendingName !== undefined) {
        spec.name = spec.pendingName;
        spec.pendingName = undefined;
      }
      return send(200, { id: opMatch[2], status: step });
    }

    // ---- GET /sale/product-offers/{id} ----
    const offerMatch = pathname.match(/^\/sale\/product-offers\/([^/]+)$/);
    if (offerMatch && req.method === "GET") {
      const spec = offers.get(offerMatch[1]);
      if (!spec) return send(404, { errors: [{ userMessage: "Nie znaleziono oferty." }] });
      if (!visible(spec)) return send(403, { errors: [{ userMessage: "Brak dostępu do oferty." }] });
      // Zapis „asynchroniczny": staje się widoczny po zadanej liczbie odczytów.
      if (spec.pendingImages) {
        if (spec.pendingReadsLeft > 0) {
          spec.pendingReadsLeft--;
        } else {
          spec.images = spec.pendingImages;
          spec.pendingImages = undefined;
        }
      }
      // END „asynchroniczny": status ENDED widać dopiero od zadanego odczytu.
      if (spec.pendingEndReads > 0) {
        spec.pendingEndReads--;
        if (spec.pendingEndReads === 0) spec.status = "ENDED";
      }
      if (spec.httpStatus && spec.httpStatus >= 400) {
        return send(spec.httpStatus, {
          errors: [{ userMessage: "Odczyt oferty odrzucony przez atrapę." }],
        });
      }
      return send(200, offerPayload(spec));
    }

    // ---- PATCH /sale/product-offers/{id} ----
    if (offerMatch && req.method === "PATCH") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const spec = offers.get(offerMatch[1]);
        if (!spec) return send(404, { errors: [{ userMessage: "Nie ma oferty." }] });
        let parsed = {};
        try {
          parsed = JSON.parse(body || "{}");
        } catch {
          /* puste ciało */
        }
        // Wznawianie Allegro (`publication.republish`) — 06 wyłącza je przed zakończeniem dubla.
        // Scenariusz `republishPatchScript`: "sync" (domyślnie), "ignore" (200 bez zapisu), "422", "503".
        if (parsed.publication && typeof parsed.publication.republish === "boolean") {
          spec.republishPatchLog = [...(spec.republishPatchLog ?? []), parsed.publication.republish];
          const rmode = (spec.republishPatchScript ?? []).shift() ?? "sync";
          if (rmode === "422") return send(422, { errors: [{ userMessage: "Walidacja odrzuciła zmianę wznawiania." }] });
          if (rmode === "503") return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
          if (rmode !== "ignore") spec.republish = parsed.publication.republish;
        }
        // Odmowa walidacji OPISU odrzuca CAŁY zapis — także `images` wysłane w tym samym PATCH-u.
        if (parsed.description && (spec.descriptionPatchScript ?? [])[0] === "422") {
          spec.descriptionPatchLog = [...(spec.descriptionPatchLog ?? []), parsed.description];
          spec.descriptionPatchScript.shift();
          return send(422, { errors: [{ userMessage: "Walidacja odrzuciła opis." }] });
        }
        // Allegro przyjmuje `images` jako tablicę STRINGÓW (CLAUDE.md sekcja 4).
        if (Array.isArray(parsed.images)) {
          const next = parsed.images.map((i) => (typeof i === "string" ? i : i?.url));
          spec.patchLog = [...(spec.patchLog ?? []), next];
          const mode = (spec.patchScript ?? []).shift() ?? "sync";
          const dead = next.filter((u) => (spec.deadUrls ?? []).includes(u));
          if (dead.length > 0 || mode === "422") {
            return send(422, {
              errors: [{ userMessage: dead.length ? `Nieprawidłowe zdjęcie: ${dead[0]}` : "Walidacja odrzuciła zmianę." }],
            });
          }
          if (mode === "503") {
            return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
          }
          if (mode === "503-partial") {
            spec.images = next.slice(0, -1);
            return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
          }
          if (mode === "drop") {
            req.socket.destroy();
            return;
          }
          if (mode === "ignore") return send(200, offerPayload(spec));
          if (mode === "delayed") {
            spec.pendingImages = next;
            spec.pendingReadsLeft = spec.delayReads ?? 1;
            return send(202, {});
          }
          if (mode === "slug") {
            // Zapis wykonany, ale Allegro oddaje wgrane pliki z doklejoną nazwą (inny adres, ten sam plik).
            spec.images = next.map((u) => (u.endsWith("/nowe") ? `${u}/Nazwa-z-tytulu` : u));
            return send(200, offerPayload(spec));
          }
          if (mode === "extra") {
            // Zapis wykonany, ale Allegro dołożyło zdjęcie, którego nie wysłano (12.10: plik był już w jego bazie).
            spec.images = [...next, spec.extraImage ?? "https://a.allegroimg.com/original/ee/ee99/dolozone"];
            return send(200, offerPayload(spec));
          }
          if (mode === "reorder") {
            // Zapis wykonany, ale Allegro ułożyło zdjęcia w innej kolejności (pierwsze na koniec).
            spec.images = [...next.slice(1), next[0]];
            return send(200, offerPayload(spec));
          }
          spec.images = next;
          if (mode === "503-applied") {
            return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
          }
          if (mode === "drop-applied") {
            req.socket.destroy();
            return;
          }
        }
        if (typeof parsed.name === "string") {
          // Zapis TYTUŁU: "sync" (200, od razu), "async" (202 + operacja; tytuł
          // zmienia się, gdy operacja zwróci SUCCESS), "ignore" (200 bez zapisu).
          spec.namePatchLog = [...(spec.namePatchLog ?? []), parsed.name];
          const nmode = (spec.namePatchScript ?? []).shift() ?? "sync";
          if (nmode === "async") {
            spec.pendingName = parsed.name;
            res.writeHead(202, {
              "content-type": "application/json",
              location: `/sale/product-offers/${spec.id}/operations/op-${spec.namePatchLog.length}`,
            });
            res.end("{}");
            return;
          }
          if (nmode !== "ignore") spec.name = parsed.name;
          return send(200, offerPayload(spec));
        }
        if (parsed.description) {
          // Zapis OPISU: osobny scenariusz (`descriptionPatchScript`), żeby dało się
          // odtworzyć „200, a opis bez zmian" (odczyt potwierdzający, zasada nr 1).
          spec.descriptionPatchLog = [...(spec.descriptionPatchLog ?? []), parsed.description];
          const dmode = (spec.descriptionPatchScript ?? []).shift() ?? "sync";
          if (dmode === "422") {
            return send(422, { errors: [{ userMessage: "Walidacja odrzuciła opis." }] });
          }
          // Stan nieznany (audyt H4): 503 bez zapisu / 503 po zapisie / zerwane połączenie po zapisie.
          if (dmode === "503") {
            return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
          }
          if (dmode === "503-applied") {
            spec.description = parsed.description;
            return send(503, { errors: [{ userMessage: "Chwilowy problem serwera." }] });
          }
          if (dmode === "drop-applied") {
            spec.description = parsed.description;
            req.socket.destroy();
            return;
          }
          if (dmode !== "ignore") spec.description = parsed.description;
        }
        send(200, offerPayload(spec));
      });
      return;
    }

    // ---- POST /sale/images (wgranie zdjęcia spod adresu) ----
    if (pathname === "/sale/images" && req.method === "POST") {
      // Wariant BINARNY (plik z dysku, domena upload): zapamiętujemy, na które konto (token) poszedł plik.
      const ctype = String(req.headers["content-type"] ?? "");
      if (ctype.startsWith("image/")) {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const bytes = Buffer.concat(chunks).length;
          if (options.uploadBinaryFail) {
            return send(422, { errors: [{ userMessage: "Serwer zdjęć odrzucił plik." }] });
          }
          uploadCounter++;
          const hex = uploadCounter.toString(16);
          const location = `https://a.allegroimg.com/original/ab${hex}/cd${hex}/nowe`;
          binaryUploads.push({ token: bearer, bytes, type: ctype, location });
          send(201, { location, expiresAt: "2026-12-31T00:00:00Z" });
        });
        return;
      }
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let url = "";
        try {
          url = String(JSON.parse(body || "{}").url ?? "");
        } catch {
          /* puste ciało */
        }
        if (!url || uploadFailUrls.has(url)) {
          return send(422, { errors: [{ userMessage: "Nie udało się pobrać zdjęcia spod adresu." }] });
        }
        uploadCounter++;
        send(201, {
          location: `https://a.allegroimg.com/original/reup/${uploadCounter}`,
          expiresAt: "2026-12-31T00:00:00Z",
        });
      });
      return;
    }

    // ---- PUT /sale/offer-publication-commands/{uuid} ----
    // To samo dla poleceń ILOŚCIOWYCH (HARD_END zeruje, RESTORE_STOCK przywraca stan).
    const cmdRaw = pathname.match(/^\/sale\/(offer-publication-commands|offer-quantity-change-commands)\/([^/]+)$/);
    const cmdMatch = cmdRaw ? [cmdRaw[0], cmdRaw[2]] : null;
    const isQuantityCmd = cmdRaw?.[1] === "offer-quantity-change-commands";
    if (cmdMatch && req.method === "PUT") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (!isQuantityCmd && options.activateThrows && body.includes("ACTIVATE")) {
          // Zerwane połączenie przy poleceniu aktywacji (wyjątek w kliencie).
          req.socket.destroy();
          return;
        }
        if (command.putStatus && command.putStatus >= 400) {
          return send(command.putStatus, {
            errors: [{ userMessage: "Polecenie odrzucone przez atrapę." }],
          });
        }
        let ids = [];
        let quantity = null;
        try {
          const parsed = JSON.parse(body || "{}");
          ids = (parsed.offerCriteria ?? [])
            .flatMap((c) => c.offers ?? [])
            .map((o) => String(o.id));
          if (isQuantityCmd) quantity = Number(parsed.modification?.value);
        } catch {
          /* puste ciało — zostawiamy pustą listę */
        }
        commands.set(cmdMatch[1], ids);
        if (isQuantityCmd) {
          quantityLog.push({ ids, value: quantity });
          for (const id of ids) {
            const spec = offers.get(id);
            // `applyQuantity: false` = zadanie SUCCESS, a stan bez zmian (rozbieżność do wykrycia odczytem).
            if (spec && Number.isFinite(quantity) && spec.applyQuantity !== false) spec.stockAvailable = quantity;
          }
          return send(202, { id: cmdMatch[1] });
        }
        // Polecenie ZASTOSOWANE: zmieniamy status tylko tym ofertom, którym
        // scenariusz na to pozwala. Reszta zostaje aktywna — i o to chodzi.
        for (const id of ids) {
          const spec = offers.get(id);
          if (!spec) continue;
          // Przy „znikającej paczce" polecenie nie robi NIC — bo taki jest sens
          // tego scenariusza: Allegro odpowiada, ale nie wykonuje.
          if (command.omitTaskCount) continue;
          const applies = spec.applyEnd ?? (spec.endTaskStatus ?? spec.taskStatus ?? "SUCCESS") === "SUCCESS";
          if (applies && !/"ACTIVATE"/.test(body) && spec.endVisibleAfterReads > 0) {
            spec.pendingEndReads = spec.endVisibleAfterReads;
          } else if (applies) spec.status = /"ACTIVATE"/.test(body) ? "ACTIVE" : "ENDED";
          if (spec.readFailAfterCommand) spec.httpStatus = 500;
        }
        send(202, { id: cmdMatch[1] });
      });
      return;
    }

    // ---- GET /sale/offer-publication-commands/{uuid} ----
    if (cmdMatch && req.method === "GET") {
      if (statusDropLeft > 0) {
        statusDropLeft--;
        req.socket.destroy();
        return;
      }
      if (statusGarbageLeft > 0) {
        statusGarbageLeft--;
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html>przeciążenie</html>");
        return;
      }
      const ids = commands.get(cmdMatch[1]) ?? [];
      if (command.omitTaskCount) {
        // 🔴 Odtwarza „znikającą paczkę": Allegro mówi, że skończyło,
        // ale nie rozpisało ani jednego zadania.
        return send(200, { id: cmdMatch[1], completedAt: "2026-09-16T10:00:00Z" });
      }
      let success = 0;
      let failed = 0;
      for (const id of ids) {
        const spec = offers.get(id);
        const st = (!isQuantityCmd && spec?.endTaskStatus) || spec?.taskStatus || "SUCCESS";
        if (st === "FAIL") failed++;
        else if (st === "SUCCESS") success++;
      }
      return send(200, {
        id: cmdMatch[1],
        completedAt: "2026-09-16T10:00:00Z",
        taskCount: { total: ids.length, success, failed },
      });
    }

    // ---- GET /sale/offer-publication-commands/{uuid}/tasks ----
    const tasksMatch = pathname.match(/^\/sale\/(?:offer-publication-commands|offer-quantity-change-commands)\/([^/]+)\/tasks$/);
    if (tasksMatch && req.method === "GET") {
      if (tasksDropLeft > 0) {
        tasksDropLeft--;
        req.socket.destroy();
        return;
      }
      if (command.tasksUnavailable) {
        return send(500, { errors: [{ userMessage: "Zadania niedostępne." }] });
      }
      if (command.omitTaskCount) {
        // Spójnie z odpowiedzią o statusie polecenia: skoro Allegro nie rozpisało
        // ani jednego zadania, to ich lista też jest pusta. To właśnie „znikająca
        // paczka" — polecenie wygląda na skończone, a nie zrobiło nic.
        return send(200, { tasks: [], count: 0, totalCount: 0 });
      }
      const ids = commands.get(tasksMatch[1]) ?? [];
      const tasksOfQuantity = pathname.startsWith("/sale/offer-quantity-change-commands/");
      const tasks = ids.map((id) => {
        const spec = offers.get(id);
        const status = (!tasksOfQuantity && spec?.endTaskStatus) || spec?.taskStatus || "SUCCESS";
        return {
          offer: { id },
          status,
          message: spec?.taskMessage,
          errors: spec?.taskMessage ? [{ userMessage: spec.taskMessage }] : undefined,
        };
      });
      return send(200, { tasks, count: tasks.length, totalCount: tasks.length });
    }

    send(404, { errors: [{ userMessage: `Atrapa nie zna ścieżki ${pathname}` }] });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  return {
    origin: `http://127.0.0.1:${port}`,
    calls,
    /** Aktualny stan oferty W ATRAPIE — „prawda o marketplace". */
    offerStatus: (id) => offers.get(String(id))?.status,
    /** Aktualna GALERIA oferty (pole `images`). */
    offerImages: (id) => offers.get(String(id))?.images ?? [],
    /** Wszystkie listy zdjęć wysłane PATCH-em do oferty (w kolejności). */
    patchLog: (id) => offers.get(String(id))?.patchLog ?? [],
    /** Podmienia galerię oferty „z zewnątrz" (np. sprzedawca dodał zdjęcie). */
    setOfferImages: (id, images) => {
      const spec = offers.get(String(id));
      if (spec) spec.images = [...images];
    },
    /** Dokłada scenariusz kolejnych PATCH-y oferty. */
    setPatchScript: (id, script) => {
      const spec = offers.get(String(id));
      if (spec) spec.patchScript = [...script];
    },
    /** Scenariusz PATCH-y TYTUŁU ("sync" | "async" | "ignore") i odpowiedzi statusu operacji. */
    setNameScript: (id, patchScript, operationScript = []) => {
      const spec = offers.get(String(id));
      if (spec) {
        spec.namePatchScript = [...patchScript];
        spec.operationScript = [...operationScript];
      }
    },
    offerName: (id) => offers.get(String(id))?.name,
    /** Oferty utworzone przez POST /sale/product-offers: { token, payload }. */
    createdOffers: () => [...createdOffers],
    /** Stan magazynowy oferty (`stock.available`). */
    offerStock: (id) => offers.get(String(id))?.stockAvailable ?? 5,
    /** Polecenia ilościowe (`offer-quantity-change-commands`): { ids, value }. */
    quantityLog: () => [...quantityLog],
    namePatchLog: (id) => [...(offers.get(String(id))?.namePatchLog ?? [])],
    /** Scenariusz kolejnych PATCH-y OPISU: "sync" | "ignore" (200 bez zapisu) | "422" | "503" | "503-applied" | "drop-applied". */
    setDescriptionPatchScript: (id, script) => {
      const spec = offers.get(String(id));
      if (spec) spec.descriptionPatchScript = [...script];
    },
    /** Opisy wysłane PATCH-em (w kolejności). */
    descriptionPatchLog: (id) => [...(offers.get(String(id))?.descriptionPatchLog ?? [])],
    /** Podmienia opis „w Allegro" (np. ktoś dodał blok po podglądzie). */
    setOfferDescription: (id, description) => {
      const spec = offers.get(String(id));
      if (spec) spec.description = description;
    },
    /** Ustawia adresy, których Allegro nie przyjmie w PATCH-u. */
    setDeadUrls: (id, urls) => {
      const spec = offers.get(String(id));
      if (spec) spec.deadUrls = [...urls];
    },
    /** Dokłada zdarzenie oferty (`GET /sale/offer-events`). */
    pushEvent: (type, offerId) => {
      offerEvents.push({ id: `ev-${offerEvents.length + 1}`, type, offerId: String(offerId) });
    },
    /** Dokłada albo podmienia ofertę „w Allegro". */
    putOffer: (spec) => {
      offers.set(String(spec.id), {
        ...(descRule ? { descriptionImagesInGallery: true } : {}),
        ...spec,
        id: String(spec.id),
        status: spec.status ?? "ACTIVE",
      });
    },
    removeOffer: (id) => offers.delete(String(id)),
    setOfferStatus: (id, status) => {
      const spec = offers.get(String(id));
      if (spec) spec.status = status;
    },
    /** Włącza / wyłącza wznawianie oferty (`publication.republish`). */
    setOfferRepublish: (id, republish) => {
      const spec = offers.get(String(id));
      if (spec) spec.republish = republish;
    },
    /** Aktualne wznawianie oferty (`publication.republish`; brak pola = false). */
    offerRepublish: (id) => offers.get(String(id))?.republish ?? false,
    /** Wartości `publication.republish` wysłane PATCH-em (w kolejności). */
    republishPatchLog: (id) => [...(offers.get(String(id))?.republishPatchLog ?? [])],
    /** Scenariusz kolejnych PATCH-y wznawiania: "sync" | "ignore" | "422" | "503". */
    setRepublishPatchScript: (id, script) => {
      const spec = offers.get(String(id));
      if (spec) spec.republishPatchScript = [...script];
    },
    /** Ustawia dowolne pola scenariusza oferty (np. `applyEnd`, `taskStatus`, `taskMessage`). */
    patchOfferSpec: (id, fields) => {
      const spec = offers.get(String(id));
      if (spec) Object.assign(spec, fields);
    },
    /** Pliki wgrane binarnie (`POST /sale/images` z Content-Type image/*). */
    binaryUploads: () => [...binaryUploads],
    /** Aktualny OPIS oferty (pole `description`). */
    offerDescription: (id) => offers.get(String(id))?.description,
    /** Kolejne N żądań zwróci 429 (włączane w trakcie testu). */
    setRateLimit: (n) => {
      rateLimitLeft = n;
    },
    countCalls: (methodAndPathFragment) =>
      calls.filter((c) => `${c.method} ${c.path}`.includes(methodAndPathFragment)).length,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

module.exports = { startAllegroMock, offerPayload };
