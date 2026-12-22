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
export type AllegroSaveStatus =
  | "none"
  | "saving"
  | "saved"
  | "pending"
  /** Allegro przyjęło zmianę, ale odczyt tytułu po zapisie jej nie potwierdził. */
  | "unconfirmed"
  | "error";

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
  /** Dzienny limit AI w USD; `null` = nie udało się odczytać. */
  budget?: { day: string; limit: number; settled: number; held: number; available: number } | null;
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

/**
 * Jedna pozycja ustawień konta: cennik dostawy, polityka zwrotów, gwarancja
 * albo rękojmia. Te obiekty **należą do konta** — ID z konta źródłowego jest
 * na koncie docelowym bezwartościowe, dlatego trzeba je podstawić.
 */
export interface AccountSettingOption {
  id: string;
  name: string;
}

/** Ustawienia konta docelowego do wyboru w UI (`GET /api/allegro/copy-settings`). */
export interface CopyTargetSettings {
  shippingRates: AccountSettingOption[];
  returnPolicies: AccountSettingOption[];
  warranties: AccountSettingOption[];
  impliedWarranties: AccountSettingOption[];
  /** Ostrzeżenia z pobierania (np. brak uprawnień do którejś kolekcji). */
  warnings: string[];
}

/**
 * WYMUSZONE ustawienia konta docelowego. Puste / brak = „dopasuj automatycznie".
 *
 * To jest obejście problemu różnych nazw: gdy konta nazwały cenniki inaczej,
 * dopasowanie po nazwie nie ma czego znaleźć, a zgadywanie byłoby groźne
 * (inny cennik = inne koszty dostawy na żywej ofercie). Wskazanie ID przez
 * użytkownika rozstrzyga to jednoznacznie i działa dla całej paczki.
 */
export interface CopyOverrides {
  shippingRatesId?: string;
  returnPolicyId?: string;
  warrantyId?: string;
  impliedWarrantyId?: string;
}

/** Jak ustalono konkretne ustawienie na koncie docelowym — do raportu. */
export interface ResolvedSetting {
  id?: string;
  name?: string;
  how:
    | "wymuszone" // użytkownik wskazał ID wprost
    | "po nazwie" // znaleziono odpowiednik o tej samej nazwie
    | "jedyne na koncie" // konto ma dokładnie jedną pozycję, więc nie ma czego zgadywać
    | "nie znaleziono"; // pole zostanie pominięte
  detail?: string;
}

export interface CopyResolvedSettings {
  shippingRates?: ResolvedSetting;
  returnPolicy?: ResolvedSetting;
  warranty?: ResolvedSetting;
  impliedWarranty?: ResolvedSetting;
}

export interface CopyOfferRequest {
  /** Lista ofert do skopiowania (kopiowanie jest masowe). */
  offerIds: string[];
  sourceAccountId: string;
  targetAccountId: string;
  publish: boolean;
  fields: CopyOfferFields;
  overrides?: CopyOverrides;
  /**
   * Tryb próbny. Serwer traktuje BRAK tego pola jak `true` — realne tworzenie
   * ofert wymaga jawnego `false`. Przy kopiowaniu masowym to istotne
   * zabezpieczenie: nadprogramowych ofert nie da się z Allegro usunąć,
   * można je tylko zakończyć.
   */
  dryRun?: boolean;
}

/** Wynik dla JEDNEJ kopiowanej oferty. */
export interface CopyOfferResultItem {
  /** ID oferty ŹRÓDŁOWEJ (klucz raportu). */
  offerId: string;
  ok: boolean;
  /**
   * ACTIVE / ACTIVATING / INACTIVE (szkic) / dry-run / error / uncertain.
   * `uncertain` (z `ok: false`) = Allegro nie odpowiedziało jednoznacznie na utworzenie
   * oferty — MOGŁA powstać; nie wolno jej ponawiać jak zwykłego błędu.
   */
  status?: string;
  newOfferId?: string;
  /** Przy `uncertain`: oferty konta docelowego o tej samej nazwie (odczyt kontrolny). */
  possibleOfferIds?: string[];
  /** Nazwa oferty — przy paczce kilkuset pozycji samo ID nic nie mówi. */
  name?: string;
  copied: string[];
  skipped: string[];
  warnings: string[];
  message?: string;
  editUrl?: string;
  /**
   * Status potwierdzony odczytem nowej oferty z konta docelowego (audyt 10.12, W8).
   * `false` = odczyt się nie udał — status to wtedy „UNKNOWN”, nigdy zgłoszone „ACTIVE”.
   */
  verified?: boolean;
}

export interface CopyOfferResponse {
  results: CopyOfferResultItem[];
  dryRun: boolean;
  /** Co podstawiono na koncie docelowym — ustalane RAZ dla całej paczki. */
  resolved: CopyResolvedSettings;
  /** Zapis numerów nowych ofert do dziennika kopii (checker dubli) — pomocniczy. */
  journal?: { saved: number; missing: number };
  /** Odczyt kontrolny nowych ofert (W8): odczytane, aktywne, rozbieżne, bez odczytu. */
  verification?: { read: number; active: number; mismatched: number; unread: number };
}

export interface AllegroSaveRequestItem {
  offerId: string;
  title: string;
}

export interface AllegroSaveRequestBody {
  items: AllegroSaveRequestItem[];
  /** Konto pokazane w oknie zapisu; brak = konto aktywne na początku żądania. */
  accountId?: string;
  /** Domyślnie tryb próbny — zapis wyłącznie przy jawnym `dryRun: false`. */
  dryRun?: boolean;
}

export interface AllegroSaveResultItem {
  offerId: string;
  /**
   * `saved` = zapis potwierdzony ODCZYTEM tytułu; `pending` = operacja Allegro
   * jeszcze w toku; `unconfirmed` = odczyt po zapisie pokazuje inny tytuł;
   * `dry-run` = tryb próbny (nic nie wysłano).
   */
  status: "saved" | "pending" | "unconfirmed" | "error" | "dry-run";
  operationId?: string;
  message?: string;
  /** Tytuł odczytany z Allegro (przed zapisem w trybie próbnym, po zapisie przy rozbieżności). */
  currentTitle?: string;
}

export interface AllegroSaveResponseBody {
  results: AllegroSaveResultItem[];
}

// ---- Wyłączanie / wznawianie ofert (publikacja) -----------------------------

/**
 * Oferta na liście wyboru (z GET /sale/offers).
 *
 * Pola od `sold30d` w dół są OPCJONALNE i dokładane wyłącznie dla zakładki
 * „Duplikaty ofert" (kontekst do ręcznej oceny, którą ofertę zachować).
 * Istniejące zakładki ich nie czytają — dopisek jest czysto addytywny.
 */
export interface OfferListItem {
  id: string;
  name: string;
  status: string; // ACTIVE / INACTIVE / ACTIVATING / ENDED
  price?: string; // sformatowana kwota
  currency?: string;
  stockAvailable?: number;
  /**
   * ⚠️ `stock.sold` z API Allegro to sprzedaż z OSTATNICH 30 DNI, nie z całego
   * życia oferty. Nazwa pola mówi to wprost, żeby nikt nie policzył tego jako
   * sprzedaży całkowitej (API Allegro jej w liście ofert nie udostępnia).
   */
  sold30d?: number;
  startedAt?: string; // publication.startedAt — faktyczna data publikacji (wiek oferty)
  watchersCount?: number; // stats.watchersCount
  visitsCount?: number; // stats.visitsCount
  externalId?: string; // external.id — własna sygnatura sprzedawcy (NIE jest to EAN)
  thumbnail?: string; // primaryImage.url — miniatura do wizualnego porównania duplikatów
  categoryId?: string; // category.id — „Poprawa miniatur" (Erotyka ma ostrzejsze zasady)
}

export interface ListOffersResponse {
  offers: OfferListItem[];
  count: number; // ile ofert zwrócono na tej stronie
  totalCount: number; // ile pasuje łącznie (do paginacji)
}

/** Akcja zmiany publikacji (payload Allegro): END = zakończ, ACTIVATE = przywróć. */
export type PublicationAction = "END" | "ACTIVATE";

/**
 * Akcja żądania z UI. Poza END/ACTIVATE obsługuje:
 *  - HARD_END — „twarde wyłączenie": zakończenie + wyzerowanie stanu (Allegro nie
 *    pozwala trwale usunąć wystawionej oferty),
 *  - RESTORE_STOCK — przywrócenie stanów magazynowych z kopii zapisanej PRZED
 *    zerowaniem. Bez tego „twarde wyłączenie" było nieodwracalne: ilości nie były
 *    nigdzie zapisywane, więc nie było z czego ich odtworzyć.
 */
export type PublicationRequestAction =
  | PublicationAction
  | "HARD_END"
  | "RESTORE_STOCK";

export interface PublicationRequest {
  accountId?: string; // gdy brak → konto aktywne
  offerIds: string[];
  action: PublicationRequestAction;
  /**
   * Tryb próbny. Serwer traktuje BRAK tego pola jak `true` — realna zmiana
   * publikacji wymaga jawnego `false`.
   */
  dryRun?: boolean;
}

export interface PublicationErrorItem {
  offerId: string;
  message: string;
  /** `rate_limited` = Allegro odrzuciło zapytania limitem (429) — do ponowienia po przerwie. */
  code?: string;
}

export interface PublicationResult {
  /**
   * `true` WYŁĄCZNIE wtedy, gdy Allegro potwierdziło operację dla KAŻDEJ
   * wysłanej oferty. Wcześniej wystarczyło, że nie było błędów — więc
   * polecenie, o którym Allegro nie powiedziało nic, wychodziło jako sukces
   * (sprawdzone na atrapie: `ok:true, success:0, failed:0` przy dwóch ofertach,
   * które pozostały aktywne).
   */
  ok: boolean;
  action: PublicationRequestAction;
  requested: number; // ile ID wysłano (po odsianiu pustych/duplikatów)
  /** Oferty POTWIERDZONE przez Allegro jako wykonane (status zadania SUCCESS). */
  success: number;
  failed: number;
  /**
   * Oferty, o których Allegro nie powiedziało nic rozstrzygającego: zadanie
   * w toku, brak zadania albo nieznany status. **To NIE jest sukces** i nigdy
   * nie wolno tego dodawać do `success`.
   */
  pending: number;
  errors: PublicationErrorItem[];
  message?: string; // ogólny komunikat (np. częściowe niepowodzenie)
  /** `true`, gdy nic nie zostało wysłane do Allegro (tryb próbny). */
  dryRun?: boolean;
  /**
   * Wynik zapisu kopii stanów magazynowych (tylko HARD_END).
   *
   * `missing > 0` znaczy, że dla części ofert NIE ma z czego przywrócić ilości —
   * i UI musi to powiedzieć wprost. Nieudana kopia NIGDY nie blokuje wyłączenia:
   * użytkownik oczekuje, że funkcja zadziała, więc brak kopii jest ostrzeżeniem,
   * nie odmową.
   */
  stockBackup?: {
    saved: number; // dla ilu ofert zapisano stan
    missing: number; // dla ilu nie udało się go odczytać / zapisać
  };
  /**
   * Wynik PER OFERTA (pakiet P3b) — do eksportu raportu i „Ponów nieudane”.
   * Dla HARD_END status dotyczy wyzerowania stanu (etapu kluczowego), a
   * `endConfirmed` mówi, czy Allegro potwierdziło także zakończenie (END).
   */
  offers?: PublicationOfferResult[];
  /**
   * Tylko HARD_END: dla ilu ofert Allegro NIE potwierdziło END. Wcześniej wynik
   * END był ignorowany — oferta z wyzerowanym stanem i niezakończona wyglądała
   * jak w pełni wyłączona.
   */
  endUnconfirmed?: number;
  /**
   * Odczyt kontrolny po END / ACTIVATE / HARD_END (audyt 10.12, K1): „ok” wymaga odczytu
   * oferty zgodnego z akcją. `mismatched` = Allegro zgłosiło wykonanie, a odczyt temu przeczy.
   */
  verification?: { read: number; confirmed: number; mismatched: number; unread: number };
  /** Zapis do historii operacji 03 (pomocniczy — `saved:false` nie cofa operacji). */
  history?: { saved: boolean };
  /** Tylko tryb próbny ACTIVATE: plan z odczytu ofert (co zostanie przywrócone). */
  preview?: {
    offers: { offerId: string; status?: string; available?: number; error?: string; plan: "activate" | "already_active" | "unknown" }[];
    toActivate: number;
    alreadyActive: number;
    unknown: number;
    zeroStock: number;
  };
  /** Tylko tryb próbny RESTORE_STOCK: z jakich kopii zostaną przywrócone ilości. */
  stockPreview?: StockRestorePreview;
  /** Tylko RESTORE_STOCK: znacznik „przywrócono” (K2) — pomocniczy, best-effort. */
  stockMark?: { saved: number; missing: number };
}

/** Wynik jednej oferty w raporcie zakładki 03. */
export interface PublicationOfferResult {
  offerId: string;
  /** ok = Allegro potwierdziło; error = odrzuciło / nie podjęto próby; pending = bez potwierdzenia. */
  status: "ok" | "error" | "pending";
  message?: string;
  /** Tylko HARD_END: czy Allegro potwierdziło zakończenie (END). */
  endConfirmed?: boolean;
  /** Tylko RESTORE_STOCK: ilość z kopii, którą ustawiamy (odczyt ma ją potwierdzić). */
  expectedStock?: number;
  /** Tylko RESTORE_STOCK: kiedy zapisano użytą kopię (ms). */
  backupAt?: number;
}

/** Podgląd „Przywróć stany magazynowe” (tryb próbny, sam odczyt kopii — K2, audyt 10.12). */
export interface StockRestorePreview {
  offers: { offerId: string; available?: number; backupAt?: number; source?: "offer" | "legacy" }[];
  /** Oferty z kopią (zostaną przywrócone). */
  withBackup: number;
  /** Oferty bez kopii (pominięte, opisane w wyniku). */
  withoutBackup: number;
  /** Oferty, których kopia ma 0 sztuk (wyprzedane przed wyłączeniem) — zostaną przy zerze. */
  zeroBackups: number;
  /** Najstarsza i najnowsza data użytych kopii (ms). */
  oldestAt?: number;
  newestAt?: number;
}

/**
 * Kopia stanu magazynowego oferty sprzed „twardego wyłączenia".
 * Bez niej zerowanie stanu (`FIXED 0`) jest nieodwracalne — Allegro nie
 * przechowuje historii ilości.
 */
export interface StockBackupEntry {
  offerId: string;
  accountId: string;
  available: number;
  timestamp: number;
}

// ---- Analiza zaśmieconych ofert ---------------------------------------------

/**
 * Klasyfikacja pojedynczego zdjęcia (ruleset v3 — patrz `lib/image-ruleset.ts`).
 *
 * 🔴 PIĘĆ STANÓW, TRZY ZNACZENIA — i nie wolno ich mieszać:
 *  - `CLEAN`      — model ocenił i nie widzi naruszenia,
 *  - `VIOLATION`  — model ocenił i widzi naruszenie regulaminu (jedyny stan,
 *                   który wolno policzyć jako naruszenie i zaproponować
 *                   do usunięcia),
 *  - `UNCERTAIN`  — model ocenił, ale NIE MA PEWNOŚCI. To NIE jest naruszenie:
 *                   nie liczy się do licznika naruszeń i nie jest zaznaczane
 *                   do usunięcia. Idzie na osobną listę do obejrzenia,
 *  - `ANALYSIS_FAILED`   — oceny NIE MA (awaria, odmowa modelu, odpowiedź
 *                   niezgodna z kontraktem po ponowieniu),
 *  - `IMAGE_UNAVAILABLE` — zdjęcia nie dało się pobrać lub odczytać.
 *
 * Dwa ostatnie to BRAK WYNIKU, nie wynik. Pokazanie ich jako „czyste" byłoby
 * tym samym błędem, który naprawiono w §6, §9 i §11 CLAUDE.md: awaria udająca
 * rezultat. Poprzednia wersja miała jeden stan `BLAD` i — co gorsza —
 * zamieniała nierozpoznaną odpowiedź modelu w `OK`.
 */
export type ImageVerdict =
  | "CLEAN"
  | "VIOLATION"
  | "UNCERTAIN"
  | "ANALYSIS_FAILED"
  | "IMAGE_UNAVAILABLE";

/** Kody kategorii naruszeń — pełne definicje w `lib/image-ruleset.ts`. */
export type ImageViolationCategory =
  | "INFOGRAPHIC"
  | "PROMO_TEXT_BADGE"
  | "SELLER_BRANDING"
  | "CONTACT_DATA"
  | "EXTERNAL_LINK"
  | "LOGISTICS_INFO"
  | "THIRD_PARTY_WATERMARK"
  | "COLLAGE_UNRELATED"
  | "MISLEADING_GRAPHIC"
  | "MAIN_NOT_WHITE_BG"
  | "MAIN_HAS_TEXT_OR_GRAPHICS"
  | "PROHIBITED_CONTENT";

/** Skąd wziął się werdykt — wymagane w raporcie kosztowym. */
export type VerdictSource = "cache" | "heuristic" | "ai" | "ai_escalated";

/** Czułość wykrywania — steruje progami i głębokością analizy. */
export type DetectionSensitivity = "low" | "medium" | "high";

/**
 * Kryteria, którymi użytkownik jest zainteresowany.
 *
 * 🔴 TO JEST FILTR WYŚWIETLANIA, NIE INSTRUKCJA DLA MODELU. Model ZAWSZE
 * ocenia pełnym zestawem kategorii; odznaczenie kryterium tylko ukrywa wynik.
 * Dzięki temu prompt systemowy jest stały co do bajtu, cache trafia, a zmiana
 * ustawień nic nie kosztuje. Poprzednia wersja wstawiała kryteria do promptu,
 * przez co jedno zdjęcie miało do 192 kluczy cache i przestawienie suwaka
 * kazało kupić cały skan od nowa.
 *
 * Nazwy pól odpowiadają kategoriom z `lib/image-ruleset.ts`. Kryterium
 * „fotka telefonem" ZOSTAŁO USUNIĘTE: amatorski kadr nie łamie żadnej reguły
 * Allegro, więc nie jest tym, co Allegro mogłoby z oferty zdjąć.
 */
export interface DetectionCriteria {
  infographic: boolean; // INFOGRAPHIC
  marketingOverlay: boolean; // PROMO_TEXT_BADGE
  sellerBranding: boolean; // SELLER_BRANDING
  contactData: boolean; // CONTACT_DATA + EXTERNAL_LINK
  logistics: boolean; // LOGISTICS_INFO
  watermark: boolean; // THIRD_PARTY_WATERMARK
  collage: boolean; // COLLAGE_UNRELATED + MISLEADING_GRAPHIC
  mainPhotoRules: boolean; // MAIN_NOT_WHITE_BG + MAIN_HAS_TEXT_OR_GRAPHICS
  prohibited: boolean; // PROHIBITED_CONTENT
}

/**
 * Tryb analizy zdjęć — definicja i uzasadnienie w `lib/image-infographic.ts`.
 *  - `infographic` — wyłącznie infografiki (produkt + nałożony tekst), tanio,
 *  - `full` — pełny ruleset v3, 12 kategorii regulaminu.
 */
export type AnalysisMode = "infographic" | "full";

export interface AnalysisSettings {
  sensitivity: DetectionSensitivity;
  criteria: DetectionCriteria;
  skipFirstImage: boolean; // pomiń pierwsze zdjęcie (miniatura)
  model?: string; // nadpisanie modelu (domyślnie z konfiguracji)
  /** Brak pola = `full` — tak zachowywały się żądania sprzed trybu infografik. */
  mode?: AnalysisMode;
}

/** Wynik analizy jednego zdjęcia w formie używanej przez UI. */
export interface AnalyzedImage {
  url: string;
  position: number; // 1 = miniatura
  isThumbnail: boolean;
  verdict: ImageVerdict;
  /** Kategorie naruszenia. Niepuste WYŁĄCZNIE przy `verdict === "VIOLATION"`. */
  categories?: ImageViolationCategory[];
  /** Jedno zdanie od modelu: co konkretnie widać. */
  reason: string;
  /** 0–1. Sformatuj do procentów dopiero przy wyświetlaniu. */
  confidence: number;
  /** Skąd wziął się werdykt — do raportu kosztowego. */
  source?: VerdictSource;
  /**
   * Tryb, w jakim powstała ocena. W trybie `infographic` model nie podaje
   * pewności liczbowej (odpowiada jedną literą), więc UI nie pokazuje procentu.
   */
  analysisMode?: AnalysisMode;
  skipped?: boolean; // pominięte (np. miniatura przy skipFirstImage)
  notAnalyzed?: boolean; // wczytane bez modelu (podmiana zdjęć nie wymaga analizy)
  error?: string; // powód, dla którego nie ma oceny
  /**
   * Tylko w przeglądarce: zdjęcie USUNIĘTE z oferty w tej sesji — Allegro
   * potwierdziło to odczytem po zapisie. Kafelek zostaje na ekranie (żeby
   * było widać, co zniknęło), ale nie da się go już zaznaczyć.
   */
  removedFromOffer?: boolean;
  /**
   * Tylko w przeglądarce: zdjęcie, które Allegro ZOSTAWIŁO (albo dołożyło) w galerii
   * po naszym zapisie — zwykle zdjęcie z karty produktu, którego z oferty nie da
   * się usunąć. Nie jest zaznaczane do usunięcia.
   */
  leftByAllegro?: boolean;
}

/** Zdjęcia oferty rozdzielone na edytowalne i katalogowe. */
export interface OfferImagesInfo {
  offerId: string;
  name: string;
  status: string;
  images: string[]; // zdjęcia OFERTY (pole `images`) — edytowalne
  catalogImages: string[]; // zdjęcia z katalogu produktów — nieedytowalne
  usesCatalogImages: boolean; // oferta korzysta wyłącznie ze zdjęć katalogowych
  /**
   * Zdjęcia wstawione w TREŚĆ OPISU (`description.sections[].items[].url`).
   * Zupełnie inne miejsce niż galeria — podmiana zdjęcia galerii ich nie dotyka,
   * dlatego trzeba je pokazać obok, żeby użytkownik widział pełny obraz oferty.
   */
  descriptionImages: string[];
}

/** Wynik analizy jednej oferty (wiersz tabeli). */
export interface OfferAnalysisResult {
  offerId: string;
  name: string;
  status?: string;
  thumbnail?: string;
  imageCount: number;
  /**
   * 🔴 TRZY ROZDZIELNE LICZNIKI. Poprzednia wersja miała `flaggedCount`
   * sumujący naruszenia z niepewnymi, przez co „8 oznaczonych" oznaczało
   * w praktyce 2 naruszenia i 6 zdjęć do obejrzenia. Mieszanie pewności
   * z niepewnością kosztuje czas człowieka — czyli dokładnie to, co ta
   * funkcja ma oszczędzać.
   */
  violationCount: number; // tylko VIOLATION
  uncertainCount: number; // tylko UNCERTAIN — NIE są to naruszenia
  failedCount: number; // ANALYSIS_FAILED + IMAGE_UNAVAILABLE — brak oceny
  /** Najwyższa pewność wśród NARUSZEŃ (0–1). */
  maxConfidence: number;
  images: AnalyzedImage[];
  catalogOnly: boolean; // oferta korzysta WYŁĄCZNIE ze zdjęć z katalogu
  /**
   * Oferty NIE SPRAWDZONO: błąd Allegro albo modelu, limit czasu żądania.
   * 🔴 Taka oferta nie może wyglądać jak „0 naruszeń" — UI pokazuje ją przy
   * każdym filtrze i liczy osobno. Brak pola = oferta sprawdzona.
   */
  notChecked?: boolean;
  /**
   * Oferta WYŁĄCZONA z analizy zakazem (`lib/analysis-exclusions.ts`, np. NIVEA).
   * Wartość = powód dla człowieka. Model nie był wołany, zdjęć nie oceniono.
   */
  excluded?: string;
  /**
   * Zdjęcia z karty produktu Allegro (`productSet[].product.images`). Allegro
   * pokazuje je w ofercie RAZEM ze zdjęciami sprzedawcy, ale nie da się ich
   * zmienić z poziomu oferty. Trzymamy je osobno, żeby UI mógł wyjaśnić,
   * skąd w ofercie bierze się zdjęcie, którego nie ma na naszej liście.
   */
  catalogImages?: string[];
  /** Zdjęcia z treści opisu — podmieniane osobnym endpointem. */
  descriptionImages?: string[];
  error?: string;
}

export interface AnalyzeImagesRequest {
  accountId?: string;
  offerIds: string[];
  settings: AnalysisSettings;
}

export interface AnalyzeImagesResponse {
  results: OfferAnalysisResult[];
  analyzedImages: number;
  cachedImages: number; // ile wyników pochodziło z cache
  failedImages?: number; // ile zdjęć nie udało się ocenić (BLAD)
  /** Ile razy Anthropic odpowiedziało 429 — klient zmniejsza wtedy równoległość. */
  rateLimited?: number;
}

/** Zdjęcia wskazane do usunięcia w jednej ofercie. */
export interface ImageRemovalTarget {
  offerId: string;
  removeUrls: string[];
  /**
   * Zgoda na usunięcie miniatury W TEJ ofercie. Gdy pole jest ustawione, ma
   * pierwszeństwo przed zbiorczym `allowThumbnailRemoval` — jeden ptaszek
   * w dialogu nie może zatwierdzić miniatur w ofertach, których nie wymieniał.
   */
  allowThumbnailRemoval?: boolean;
}

export interface RemoveImagesRequest {
  accountId?: string;
  targets: ImageRemovalTarget[];
  dryRun: boolean;
  /** Zgoda zbiorcza — tylko dla celów bez własnego pola (starsi klienci). */
  allowThumbnailRemoval: boolean;
}

export interface ImageRemovalResult {
  offerId: string;
  /**
   * `pending` = Allegro PRZYJĘŁO zmianę, ale odczyt oferty po zapisie jej nie
   * potwierdził. To NIE jest sukces i NIE jest awaria — zdjęcia mogą nadal być
   * w ofercie. Rozróżnienie istnieje, bo wcześniej taki przypadek raportowano
   * jako `ok` i użytkownik dowiadywał się o tym dopiero z Allegro.
   */
  status: "ok" | "pending" | "skipped" | "error" | "dry-run";
  removed: number;
  keptUrls?: string[]; // payload, który poleci (dry-run) lub poleciał
  /** Zaznaczone zdjęcia, które PO zapisie nadal są w ofercie. */
  stillPresent?: string[];
  /** Zaznaczone zdjęcia, których w ofercie już NIE BYŁO przed zapisem. */
  notFound?: string[];
  /** Adresy faktycznie usunięte (potwierdzone odczytem) — UI chowa je z zaznaczenia. */
  removedUrls?: string[];
  /** Znacznik kopii zapisanej przed zmianą — po nim „Przywróć" trafia w TĘ kopię. */
  backupTimestamp?: number;
  message?: string;
  /** Galeria odczytana z Allegro PO zapisie — siatka w UI pokazuje to, co faktycznie jest w ofercie. */
  actualImages?: string[];
  /** Usunięto, ale Allegro dołożyło zdjęcia spoza wysyłki (zwykle z karty produktu). */
  warning?: string;
  /** Zaznaczone zdjęcie wróciło po zapisie (Allegro je przywraca) — ponawianie nic nie da. */
  retryUseless?: boolean;
  /** Zaznaczone zdjęcia z karty produktu — pominięte, bo Allegro przywraca je po każdym zapisie. */
  catalogLocked?: string[];
  /**
   * Ile obrazów usunięto (albo w trybie próbnym: zostanie usuniętych) z OPISU oferty.
   * Allegro trzyma w galerii każde zdjęcie z opisu (09.11) — galeria i opis idą jednym zapisem.
   */
  descriptionRemoved?: number;
  /** Zapis opisu potwierdzony odczytem; `false` = galeria zmieniona, opis niepotwierdzony. */
  descriptionConfirmed?: boolean;
}

export interface RemoveImagesResponse {
  results: ImageRemovalResult[];
  dryRun: boolean;
}

// ---- Podmiana zdjęć w ofertach -----------------------------------------------

/**
 * Zdjęcia ofert wczytane BEZ analizy modelem. Podmiana zdjęcia nie wymaga
 * oceny galerii, więc nie ma powodu płacić za vision, żeby zobaczyć miniatury.
 */
export interface OfferImagesRequest {
  accountId?: string;
  offerIds: string[];
}

export interface OfferImagesResponse {
  offers: OfferImagesInfo[];
  errors: PublicationErrorItem[];
}

/** Wynik podmiany jednego zdjęcia. */
export interface ReplaceImageResponse {
  offerId: string;
  /** `pending` = zapis przyjęty, odczyt po nim go nie potwierdził („niepotwierdzone"). */
  status: "ok" | "dry-run" | "skipped" | "error" | "pending";
  position: number;
  oldUrl?: string;
  newUrl?: string;
  images?: string[]; // pełna lista, która poleci (dry-run) lub poleciała
  expiresAt?: string; // do kiedy wgrany plik żyje, jeśli nie zostanie użyty
  /**
   * Znacznik kopii zapisanej przed podmianą: galerii (do „Przywróć poprzednie zdjęcia") albo —
   * przy podmianie w opisie — opisu (do „Przywróć poprzednie opisy"). Podawany także przy
   * `pending`: zmiana mogła wejść, więc musi dać się cofnąć (audyt 10.11, M17 i M18).
   */
  backupTimestamp?: number;
  message?: string;
  /** Zapis przyjęty, ale Allegro ułożyło galerię po swojemu (np. zostawiło stare zdjęcie na końcu). */
  warning?: string;
  dryRun: boolean;
}

/** Kopia oryginalnej listy zdjęć oferty (do przywrócenia). */
export interface ImageBackupEntry {
  offerId: string;
  accountId: string;
  name?: string;
  images: string[];
  timestamp: number;
  /**
   * Po jakiej operacji powstała kopia. Od tego zależy SPOSÓB przywrócenia:
   *  - `remove` — do obecnej galerii WRACAJĄ usunięte zdjęcia, na swoje dawne
   *    pozycje; zdjęcia dodane po kopii zostają,
   *  - `replace`, `before-restore`, `ean-photo` (zakładka 09), brak pola (stare
   *    kopie) — galeria wraca DOKŁADNIE do listy z kopii.
   */
  reason?: "remove" | "replace" | "before-restore" | "ean-photo";
}

export interface ImageBackupsResponse {
  backups: ImageBackupEntry[];
}

/** Jedna oferta do przywrócenia; bez `backupTimestamp` = najnowsza kopia. */
export interface RestoreImagesItem {
  offerId: string;
  backupTimestamp?: number;
  /** Pełne przywrócenie: galeria DOKŁADNIE jak w kopii, także przy kopii po usunięciu (audyt M4). */
  exact?: boolean;
}

export interface RestoreImagesRequest {
  accountId?: string;
  items: RestoreImagesItem[];
  /** Domyślnie `true` — przywrócenie wymaga jawnego `dryRun: false`. */
  dryRun?: boolean;
}

export interface RestoreImagesResult {
  offerId: string;
  status: "ok" | "pending" | "skipped" | "error" | "dry-run";
  name?: string;
  backupTimestamp?: number;
  backupReason?: ImageBackupEntry["reason"];
  /** Galeria teraz (odczyt z Allegro tuż przed przywróceniem). */
  currentImages?: string[];
  /** Galeria, która zostanie / została zapisana. */
  targetImages?: string[];
  /** Zdjęcia, które wrócą do oferty. */
  restoredUrls?: string[];
  /** Zdjęcia, które przywrócenie ZDEJMIE z oferty (dodane po kopii). */
  droppedUrls?: string[];
  /**
   * Zdjęcia w galerii, których NIE MA w kopii i które po przywróceniu ZOSTANĄ (tryb „wróć usunięte”).
   * Po podmianie zrobionej po kopii oferta miałaby stare i nowe zdjęcie — stąd ostrzeżenie (audyt M4).
   */
  extraUrls?: string[];
  /** Obecna galeria jest dokładnie taka jak w kopii (zdjęcia i kolejność). */
  matchesBackup?: boolean;
  /** Wynik liczony w trybie pełnego przywrócenia (`exact` z żądania). */
  exact?: boolean;
  /** Adres z kopii → nowy adres, gdy zdjęcie trzeba było wgrać ponownie. */
  reuploaded?: { from: string; to: string }[];
  message?: string;
}

export interface RestoreImagesResponse {
  results: RestoreImagesResult[];
  dryRun: boolean;
}

/** Wiersz eksportu CSV/XLSX (jedno zdjęcie = jeden wiersz). */
export interface CleanupExportRow {
  offerId: string;
  name: string;
  imageUrl: string;
  position: number;
  verdict: string;
  /** Kody kategorii naruszenia, po przecinku. Pusty string, gdy brak. */
  categories: string;
  reason: string;
  /** 0–100 (w arkuszu wygodniej w procentach niż w ułamku). */
  confidence: number;
}

// ---- Masowa edycja opisów ofert ---------------------------------------------

/**
 * Element opisu Allegro. Opis to `description.sections[].items[]`, gdzie item
 * jest albo tekstem (HTML w wąskim podzbiorze — patrz
 * `lib/allegro-description-html.ts`), albo obrazem hostowanym u Allegro.
 */
export type DescriptionItem =
  | { type: "TEXT"; content: string }
  | { type: "IMAGE"; url: string };

export interface DescriptionSection {
  items: DescriptionItem[];
}

export interface AllegroDescription {
  sections: DescriptionSection[];
}

/** Tryb edycji: „manual" = deterministyczny (bez API), „ai" = model Anthropic. */
export type DescriptionEditMode = "manual" | "ai";

/**
 * Układ sekcji — te same warianty, które daje edytor opisu na Allegro:
 * sam tekst, samo zdjęcie, zdjęcie + tekst, tekst + zdjęcie, dwa zdjęcia.
 */
export type TemplateSectionLayout =
  | "TEXT"
  | "IMAGE"
  | "IMAGE_TEXT"
  | "TEXT_IMAGE"
  | "IMAGE_IMAGE";

export interface TemplateSection {
  key: string; // stabilny klucz dla UI (nie trafia do Allegro)
  layout: TemplateSectionLayout;
  /** HTML slotów TEKSTOWYCH w kolejności, w jakiej występują w układzie. */
  texts: string[];
}

/**
 * Szablon opisu: sam układ + treść tekstowa. NIE zawiera adresów zdjęć —
 * miejsca na zdjęcia to sloty, które przy zastosowaniu wypełniają się
 * WŁASNYMI zdjęciami danej oferty, po kolei. Dzięki temu jeden szablon
 * porządkuje wiele ofert, a żadne zdjęcie nie zmienia się ani nie ginie.
 */
export interface DescriptionTemplate {
  sections: TemplateSection[];
}

/**
 * Operacja edycji w trybie bez API.
 *  - `replace`        — znajdź i zamień (tekst lub wyrażenie regularne),
 *  - `addSection`     — dodaj nową sekcję na początku albo na końcu opisu,
 *  - `replaceSection` — podmień treść sekcji zawierającej wskazaną frazę,
 *  - `template`       — podmień CAŁY tekst opisu szablonem (obrazy zostają).
 */
export type DescriptionOperationType =
  | "replace"
  | "addSection"
  | "replaceSection"
  | "template"
  | "layoutTemplate";

export interface DescriptionOperation {
  type: DescriptionOperationType;
  /** replace: szukany tekst / wzorzec. */
  find?: string;
  /** replace: tekst wstawiany w miejsce znalezionego. */
  replaceWith?: string;
  useRegex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  /** addSection / replaceSection / template: HTML nowej treści. */
  html?: string;
  /** addSection: gdzie wstawić sekcję. */
  position?: "start" | "end";
  /** replaceSection: fraza identyfikująca sekcję do podmiany. */
  matchPhrase?: string;
  /** layoutTemplate: układ i treść szablonu (zdjęcia oferty wypełniają slots). */
  template?: DescriptionTemplate;
}

/**
 * Ochrona wariantów — nazwa produktu, linia i kolor NIE mogą zostać nadpisane
 * masową zmianą. W trybie bez API działa na regułach użytkownika, w trybie AI
 * dodatkowo jako weryfikacja wyniku modelu.
 */
export interface DescriptionProtection {
  freezeHeadings: boolean; // nie zmieniaj treści <h1>/<h2> (tam zwykle jest nazwa i linia)
  freezeOfferName: boolean; // zamroź nazwę oferty (pole `name`) i jej dłuższe fragmenty
  freezeColorWords: boolean; // zamroź nazwy kolorów z wbudowanego słownika
  frozenPhrases: string[]; // dodatkowe frazy zamrożone przez użytkownika
  frozenRegexes: string[]; // wzorce (wyrażenia regularne) zamrożone przez użytkownika
  verifyAfterEdit: boolean; // odrzuć zmianę oferty, gdy chroniona fraza zniknęła
}

export interface DescriptionPreviewRequest {
  accountId?: string;
  offerIds: string[];
  mode: DescriptionEditMode;
  operations?: DescriptionOperation[];
  instruction?: string; // tryb AI: polecenie zmiany
  model?: string; // tryb AI: model (walidowany białą listą na serwerze)
  protection: DescriptionProtection;
  /** Napraw niezgodny HTML również w sekcjach, których zmiana nie dotyczy. */
  normalizeUntouched?: boolean;
}

export type DescriptionChangeKind =
  | "modified"
  | "added"
  | "removed"
  | "unchanged";

/** Różnica na poziomie jednego elementu opisu (do podglądu „przed → po"). */
export interface DescriptionItemDiff {
  sectionIndex: number;
  itemIndex: number;
  kind: DescriptionChangeKind;
  before?: string;
  after?: string;
}

export interface DescriptionPreviewItem {
  offerId: string;
  name: string;
  status?: string;
  ok: boolean; // czy wynik przeszedł walidację i można go zapisać
  changed: boolean;
  original: AllegroDescription | null;
  proposed: AllegroDescription | null;
  diffs: DescriptionItemDiff[];
  textItems: number;
  imageItems: number; // itemy IMAGE — muszą przejść przez edycję bez zmian
  protectedPhrases: string[];
  /**
   * Chronione fragmenty, które ZNIKNĘŁY po edycji. Niepusta lista przy włączonej
   * weryfikacji oznacza bramkę MIĘKKĄ — użytkownik może ją świadomie nadpisać
   * dla pojedynczej oferty (patrz `okIfPhraseLossAccepted`).
   */
  lostPhrases: string[];
  /**
   * Czy oferta byłaby gotowa do zapisu, GDYBY zaakceptować utratę chronionych
   * fraz. Bramki TWARDE (format Allegro, zmiana obrazów w opisie) są tu nadal
   * uwzględnione — ich nadpisać nie można i `/api/descriptions/apply`
   * sprawdza je ponownie po stronie serwera.
   */
  okIfPhraseLossAccepted: boolean;
  warnings: string[];
  error?: string;
  aiNote?: string; // komentarz modelu (tryb AI)
  /**
   * Odcisk opisu, na którym policzono podgląd (`lib/description-fingerprint.ts`).
   * Zapis odsyła go z powrotem — serwer odmawia, gdy opis w Allegro zmienił się
   * po podglądzie (blok z zakładki 07, ręczna poprawka).
   */
  baseFingerprint?: string;
}

export interface DescriptionPreviewResponse {
  items: DescriptionPreviewItem[];
  mode: DescriptionEditMode;
  model?: string;
  inputTokens?: number; // zużycie tokenów (tryb AI) — do kontroli kosztu
  outputTokens?: number;
}

export interface DescriptionApplyItem {
  offerId: string;
  description: AllegroDescription;
  /** `DescriptionPreviewItem.baseFingerprint` — bez niego serwer odmawia zapisu. */
  baseFingerprint?: string;
}

export interface DescriptionApplyRequest {
  accountId?: string;
  items: DescriptionApplyItem[];
  dryRun: boolean;
}

export interface DescriptionApplyResult {
  offerId: string;
  /**
   * `pending` = Allegro przyjęło zapis, ale odczyt po nim go NIE potwierdził
   * („niepotwierdzone" — nigdy nie liczy się jako zapisane).
   */
  status: "ok" | "dry-run" | "error" | "skipped" | "pending";
  message?: string;
  sections?: number;
  textItems?: number;
  imageItems?: number;
  /** Przywracanie: kopia, z której przywracamy (do zapisu po podglądzie). */
  backupTimestamp?: number;
  /** Przywracanie: ile elementów opisu zmieni się po przywróceniu. */
  changedItems?: number;
  /** Przywracanie (podgląd): odcisk BIEŻĄCEGO opisu — odsyłany przy zapisie (audyt L17). */
  baseFingerprint?: string;
}

/** Jedna oferta do przywrócenia opisu — kopia wskazana jawnie z podglądu. */
export interface DescriptionRestoreItem {
  offerId: string;
  backupTimestamp?: number;
  /** Odcisk opisu z podglądu przywracania — zapis odmawia, gdy opis zmienił się od tamtej chwili (audyt L17). */
  baseFingerprint?: string;
}

export interface DescriptionRestoreRequest {
  accountId?: string;
  items: DescriptionRestoreItem[];
  dryRun: boolean;
}

export interface DescriptionApplyResponse {
  results: DescriptionApplyResult[];
  dryRun: boolean;
}

/** Kopia oryginalnego opisu oferty (do cofnięcia zmiany). */
export interface DescriptionBackupEntry {
  offerId: string;
  accountId: string;
  name?: string;
  description: AllegroDescription;
  timestamp: number;
  /**
   * Po jakiej operacji powstała kopia: `edit` (zapis w 05), `image` (podmiana
   * zdjęcia w opisie), `before-restore` (stan sprzed przywrócenia — tej kopii
   * „Przywróć" sam NIE wybiera, żeby dwa kliknięcia nie przełączały opisu),
   * `cleanup` (zakładka 04: zdjęcie usunięte z galerii i opisu jednym zapisem;
   * `timestamp` = znacznik kopii galerii z tego samego usunięcia).
   */
  reason?: "edit" | "image" | "before-restore" | "cleanup";
  /**
   * Tylko `cleanup`: odcisk opisu „po pliku”, który ZAPISALIŚMY. „Przywróć” w 04
   * cofa opis tylko wtedy, gdy oferta ma nadal ten opis — inaczej skasowałby
   * późniejszą zmianę zrobioną przez kogoś innego.
   */
  after?: string;
}

export interface DescriptionBackupsResponse {
  backups: DescriptionBackupEntry[];
}

// ---- Duplikaty ofert (wykrywanie po EAN) ------------------------------------
// WAŻNE: cała ta funkcja działa BEZ modelu AI. Wykrywanie to deterministyczna
// logika w `lib/dedup-detect.ts` (normalizacja EAN, regexy, miary podobieństwa).

/** Klasyfikacja oferty w grupie: pojedynczy produkt czy zestaw/komplet. */
export type DuplicateOfferKind = "POJEDYNCZY_PRODUKT" | "ZESTAW";

/**
 * Skąd pochodzi odczytany EAN. Allegro migruje ze starego pola `ean` (dziś
 * tylko do odczytu) na parametr o id 225693, dlatego czytamy WSZYSTKIE znane
 * źródła i raportujemy użyte — inaczej po cichu pomijalibyśmy część ofert.
 */
export type EanSource =
  | "parameter" // parameters[] → id 225693 albo options.isGTIN
  | "legacyField" // stare pole `ean` oferty
  | "productParameter" // productSet[].product.parameters[]
  | "productId" // productSet[].product.id przy idType === "GTIN"
  | "none";

/**
 * Status grupy (D-32, 23.11 — silnik porównujący PARY ofert):
 *  - `DUPLIKAT` — są pewne duble (klaster ≥ 2 ofert, każda para „ten sam produkt”), nic niepewnego,
 *  - `DO_WERYFIKACJI` — część ofert jest niepewna (może być tym samym produktem albo innym),
 *  - `ROZNE` — ten sam kod, ale każda oferta to inny produkt (wariant, zestaw, tester) — nic do zamknięcia.
 */
export type DuplicateGroupStatus = "DUPLIKAT" | "DO_WERYFIKACJI" | "ROZNE";

/** Czym powiązano oferty w grupę: EAN-em, kartą produktu Allegro albo sygnaturą (gdy brak EAN-u). */
export type DedupBasis = "ean" | "product" | "signature";

/** Wynik porównania dwóch ofert: ten sam produkt / nie wiadomo / na pewno inny. */
export type PairRelation = "SAME" | "UNSURE" | "DIFFERENT";

/** Rola oferty w grupie po porównaniu par. */
export type DuplicateOfferRole = "duplicate" | "unsure" | "distinct";

/** Klaster ofert, z których KAŻDA para to ten sam produkt (pewny dubel). */
export interface DuplicateCluster {
  /** Litera klastra w grupie („A”, „B”…). */
  id: string;
  offerIds: string[];
  /** Czy o połączeniu przesądziła ocena AI (a nie same reguły). */
  viaAi?: boolean;
}

/** Porównanie pary ofert do pokazania (tylko pary inne niż „ten sam produkt” z reguł). */
export interface DuplicatePairNote {
  a: string;
  b: string;
  relation: PairRelation;
  reasons: string[];
  /** `rules` — silnik; `ai` — rozstrzygnięcie modelu nadpisało niepewność. */
  source: "rules" | "ai";
}

/** Pojedynczy sygnał świadczący o zestawie — z podaniem, skąd pochodzi. */
export interface SetSignal {
  /** Rodzaj sygnału (do filtrowania i statystyk). */
  kind: "word" | "quantity" | "bonus" | "descriptionEans" | "priceOutlier";
  /** Gdzie znaleziono: tytuł, opis albo dane oferty. */
  source: "title" | "description" | "data";
  /** Czytelny opis po polsku, np. „słowo »zestaw« w TYTULE". */
  label: string;
}

/** Oferta w grupie duplikatów — dane + wynik klasyfikacji. */
export interface DuplicateOffer {
  offerId: string;
  name: string;
  status?: string;
  kind: DuplicateOfferKind;
  setSignals: SetSignal[];
  /**
   * Podobieństwo tytułu do NAJLEPIEJ pasującej innej oferty w grupie (0–1) —
   * czyli „czy ta oferta ma w grupie bliźniaka". Niska wartość wskazuje ofertę,
   * która odstaje od pozostałych i wymaga uwagi.
   */
  titleSimilarity: number;
  ean: string; // postać czytelna (same cyfry, bez dopełnienia)
  eanSource: EanSource;
  price?: number;
  currency?: string;
  stockAvailable?: number;
  sold30d?: number; // ⚠️ 30 dni, nie sprzedaż całkowita
  startedAt?: string;
  watchersCount?: number;
  visitsCount?: number;
  externalId?: string;
  thumbnail?: string;
  /** Data utworzenia oferty (`createdAt` pełnej oferty) — „starsza zostaje” (D-30). */
  createdAt?: string;
  /** Aktywny pakiet promowania (wyróżnienie itp.); brak = nie wiadomo (D-30). */
  promoted?: boolean;
  /** Karta produktu Allegro (`productSet[0].product.id`, gdy oferta ma dokładnie jeden produkt). */
  productId?: string;
  /** Rola po porównaniu par (D-32): pewny dubel, niepewna, inny produkt. */
  role: DuplicateOfferRole;
  /** Litera klastra pewnych dubli, do którego należy oferta. */
  cluster?: string;
  /** Dlaczego oferta jest niepewna / inna — po polsku, do pokazania przy ofercie. */
  roleReason?: string;
}

/** Grupa ofert powiązanych kodem (EAN / karta produktu / sygnatura) — zawsze ≥ 2 oferty. */
export interface DuplicateGroup {
  /**
   * Klucz grupy: przy EAN-ie kanoniczny GTIN-14 (jak dawniej), przy karcie produktu `p:{id}`,
   * przy sygnaturze `s:{sygnatura}`.
   */
  key: string;
  /** EAN w postaci czytelnej dla człowieka (pusty, gdy grupę połączyła karta albo sygnatura). */
  ean: string;
  /** Czym połączono grupę. */
  basis: DedupBasis;
  /** Opis klucza do pokazania („EAN 590…”, „karta produktu …”, „sygnatura …”). */
  keyLabel: string;
  offers: DuplicateOffer[];
  status: DuplicateGroupStatus;
  /** Klastry pewnych dubli (≥ 2 oferty każdy). */
  clusters: DuplicateCluster[];
  /** Pary, które NIE są „tym samym produktem” według reguł albo AI — z powodami. */
  pairs: DuplicatePairNote[];
  hasSet: boolean;
  titlesDiverge: boolean;
  /**
   * 🔴 Czy oferty różnią się ZNACZNIKIEM WARIANTU (pojemność, kolor, odcień).
   * Bariera niezależna od progu podobieństwa tytułów — patrz komentarz przy
   * `findVariantDifferences` w `lib/dedup-detect.ts`.
   */
  variantMismatch: boolean;
  /** Które tokeny odróżniają oferty — do pokazania użytkownikowi. */
  variantDifferences: VariantDifference[];
  /** Czy któraś oferta w grupie ma WIELE kodów EAN (grupowanie jest domysłem). */
  ambiguousEan: boolean;
  /**
   * Najsłabiej dopasowana oferta w grupie — minimum z `titleSimilarity`
   * wszystkich ofert. Tylko informacja — od D-29 nie zmienia statusu grupy.
   */
  minTitleSimilarity: number;
  /** Uzasadnienia statusu grupy — po polsku, gotowe do pokazania. */
  reasons: string[];
}

/** Token odróżniający warianty w tytułach ofert jednej grupy. */
export interface VariantDifference {
  token: string;
  kind: "measure" | "color" | "code";
  label: string;
}

/** Oferta pominięta w analizie (bez poprawnego EAN) — do pełnego rozliczenia. */
export interface DedupSkippedOffer {
  offerId: string;
  name: string;
  /** Surowa wartość, jeśli w ofercie coś było (np. EAN z literówką). */
  raw?: string;
  reason: string;
}

/** Raport wykrywania duplikatów. */
export interface DedupReport {
  groups: DuplicateGroup[];
  totalOffers: number;
  withValidEan: number;
  /** Oferty bez żadnego EAN-u. */
  withoutEan: number;
  /** Oferty z EAN-em, który nie przeszedł walidacji (długość / cyfra kontrolna). */
  withInvalidEan: number;
  /**
   * Oferty POMINIĘTE, bo nie są aktywne (zakończone, szkice).
   * Wygaszona oferta nie jest duplikatem do wygaszenia.
   */
  notActive: number;
  /** Ile ofert siedzi w grupach ≥ 2. */
  duplicateOffers: number;
  /** Nadmiarowe oferty w pewnych dublach (w każdym klastrze zostaje jedna) — tyle można zamknąć. */
  surplus: number;
  /** Oferty bez poprawnego EAN-u połączone w grupy kartą produktu albo sygnaturą. */
  linkedWithoutEan: number;
  /** Rozkład źródeł EAN-u — rozstrzyga, czy sklep jest już po migracji na parametr. */
  eanSources: Record<EanSource, number>;
  skipped: DedupSkippedOffer[];
}

// ---- Duplikaty: pobieranie danych i wygaszanie -------------------------------

export type { OfferCloseState } from "@/lib/publication-outcome";
import type { OfferCloseState } from "@/lib/publication-outcome";

export interface DedupOffersRequest {
  accountId?: string;
  offerIds: string[];
  /** Czy pobierać treść opisu (sygnały zestawu w opisie). Domyślnie tak. */
  includeDescription?: boolean;
}

export interface DedupOffersResponse {
  offers: DedupOfferInput[];
  errors: PublicationErrorItem[];
  /**
   * Dane handlowe (sprzedane / wizyty / obserwujący) pochodzą z INNEGO
   * endpointu niż reszta oferty. Gdy ich pobranie się nie uda, raport i tak
   * powstaje — ale UI musi powiedzieć wprost, że kolumny są niekompletne,
   * zamiast pokazywać „—" jak przy ofercie bez sprzedaży.
   */
  statsWarning?: string;
}

/**
 * Żądanie wygaszenia (END) wskazanych ofert.
 *
 * `dryRun` domyślnie TAK — serwer traktuje brak pola jako tryb próbny
 * (`dryRun !== false`), więc literówka po stronie klienta nie kończy się
 * wysłaniem polecenia do Allegro.
 */
export interface DedupEndRequest {
  accountId?: string;
  offerIds: string[];
  dryRun?: boolean;
  /**
   * `offerId` → kanoniczny klucz GTIN grupy, do której raport przypisał ofertę.
   * Serwer odczytuje EAN Z ALLEGRO i porównuje: gdy się nie zgadza, oferty NIE
   * kończy. To nie jest zaufanie do przeglądarki — to sprawdzenie, czy raport,
   * na podstawie którego użytkownik kliknął, jest jeszcze aktualny.
   */
  expectedEans?: Record<string, string>;
  /** Ile ofert objął skan — podstawa progu udziału w koncie. */
  scannedOfferCount?: number;
  /**
   * Ile ofert obejmuje CAŁY przebieg, gdy przeglądarka wysyła go paczkami po 20
   * (D-28) — próg udziału liczy się od tej liczby, nie od wielkości paczki.
   */
  runOfferCount?: number;
  /** Świadoma zgoda na przekroczenie progu udziału w koncie. */
  acknowledgeLargeShare?: boolean;
  /**
   * Klucz GTIN grupy → ID wszystkich jej aktywnych ofert z raportu (grupy
   * z zaznaczeniem). Serwer odmawia zakończenia CAŁEJ grupy bez zgody,
   * a brak mapy przy zapisie = odmowa (stary klient → F5).
   */
  groupMembers?: Record<string, string[]>;
  /** Świadoma zgoda na zakończenie wszystkich ofert danego EAN-u. */
  acknowledgeWholeGroup?: boolean;
  /** Oferty objęte tą zgodą — te, które dialog pokazał w ostrzeżeniu (audyt 07.12, D1). */
  acknowledgedWholeIds?: string[];
  /** W6: zestawy objęte osobną zgodą „zamknij też zestawy” (tylko pokazane w oknie zamykania). */
  acknowledgedSetIds?: string[];
  /** Własne słowa zestawu z ustawień wykrywania (serwer sprawdza nimi ofertę jeszcze raz). */
  extraSetWords?: string[];
  /**
   * Ustawienia wykrywania, przy których powstał raport (03.12.2026) — serwer porównuje pary
   * na TYCH SAMYCH ustawieniach. Wcześniej zawsze na domyślnych: po zmianie suwaka albo
   * wyłączeniu „opisów” serwer pomijał oferty, które raport pokazał jako pewne duble.
   */
  titleSimilarityThreshold?: number;
  scanDescription?: boolean;
  /**
   * Świadoma zgoda na wygaszenie oferty, której serwer NIE potwierdzi jako pewnego dubla
   * (zestaw, oferta niepewna, różnica w tytułach). Bez tej flagi serwer kończy wyłącznie oferty,
   * które mają aktywną ofertę „tego samego produktu” (reguły albo zapisana ocena AI) — D-32.
   * Stara nazwa `allowSetRemoval` działa tak samo.
   */
  allowUnsure?: boolean;
  allowSetRemoval?: boolean;
}

export interface DedupEndItemResult {
  offerId: string;
  name?: string;
  /**
   * Jawny stan oferty w tej operacji — patrz `lib/publication-outcome.ts`.
   *
   * 🔴 Zastępuje binarne „ok / nie ok", które nie miało jak wyrazić
   * najważniejszego przypadku: „Allegro zgłosiło sukces, a oferta nadal jest
   * aktywna" (`INCONSISTENT`). Wcześniej zlewał się on z „polecenie się jeszcze
   * przetwarza" w jedno `pending`.
   *
   * **Jedynym stanem, który wolno pokazać jako „zamknięte", jest
   * `CLOSE_CONFIRMED`** — i wymaga on ponownego odczytu oferty z API.
   */
  status: OfferCloseState;
  message?: string;
  kind?: DuplicateOfferKind;
  /** Sygnały zestawu wykryte PONOWNIE na serwerze (nie zaufanie do UI). */
  setSignals?: SetSignal[];
  /** `publication.status` odczytany PRZED operacją — punkt odniesienia. */
  statusBefore?: string;
  /** Rodzaj powodu pominięcia (`SKIPPED_*`) — do podsumowania na ekranie (D-33). Starsze wyniki go nie mają. */
  skipCode?: DedupSkipCode;
}

/**
 * Rodzaj powodu, dla którego serwer NIE objął oferty poleceniem END (D-33, 23.11.2026).
 * Pełne zdanie po polsku jest w `message`; kod służy do zliczenia powodów i do tego,
 * żeby pominiętej oferty nie podpowiadać ponownie do następnego skanu.
 */
export type DedupSkipCode =
  /** Oferta albo jej EAN na liście wyjątków. */
  | "allowlist"
  /** Allegro nie podało statusu publikacji. */
  | "no_status"
  /** Oferta już nieaktywna. */
  | "not_active"
  /** Format sprzedaży, którego nie kończymy (aukcja). */
  | "format"
  /** EAN / karta produktu / sygnatura nie zgadza się z grupą z raportu. */
  | "stale"
  /** Żądanie nie wskazuje grupy oferty. */
  | "no_group"
  /** Zestaw bez oferty, która zostaje — wymaga zgody na niepewne. */
  | "set_needs_consent"
  /** Żadna z ofert, które zostają, nie jest już aktywna. */
  | "no_active_survivor"
  /** Nie udało się odczytać ofert, które zostają. */
  | "survivor_unread"
  /** Nie wiadomo, czy to ten sam produkt co oferta, która zostaje. */
  | "unsure"
  /** Inny produkt niż oferty, które zostają (reguły albo ocena AI). */
  | "different_product";

/**
 * Liczniki operacji. Rozdzielone celowo: **żaden z nich nie sumuje się
 * z `confirmed`**. Wcześniej „w toku" i „zakończone" dzieliły jeden licznik,
 * co dawało w UI wrażenie, że oferty zostały zamknięte.
 */
export interface DedupEndResponse {
  results: DedupEndItemResult[];
  dryRun: boolean;
  requested: number;
  /** Tryb próbny: ile ofert POLECIAŁOBY. */
  detected: number;
  /** 🔴 JEDYNY licznik, który wolno nazwać „zamknięte" — potwierdzony odczytem. */
  confirmed: number;
  /** Polecenie wysłane, Allegro jeszcze go nie zastosowało. */
  closeRequested: number;
  /** Nie udało się odczytać stanu oferty — do ponownego sprawdzenia. */
  verificationPending: number;
  /** Allegro zgłosiło sukces, a oferta nadal jest aktywna. */
  inconsistent: number;
  failed: number;
  skippedBlocked: number;
  skippedUncertain: number;
  message?: string;
  /**
   * Wyłączenie wznawiania Allegro (`publication.republish`) ofert, którym wysłano END — PRZED
   * poleceniem END (03.12.2026), żeby Allegro nie wznowiło oferty po zakończeniu. Best-effort:
   * błąd nie wstrzymuje zamknięcia, liczony osobno. Tylko oferty, które miały wznawianie włączone.
   */
  republishOff?: { done: number; failed: number; notTried: number };
}

/** Żądanie PONOWNEGO SPRAWDZENIA stanu ofert — wyłącznie odczyt. */
/** Wynik przywrócenia zakończonej oferty (ACTIVATE) — potwierdzony ODCZYTEM. */
export type DedupRestoreState = "RESTORE_DRY_RUN" | "RESTORED" | "RESTORE_PENDING" | "RESTORE_FAILED";

export interface DedupRestoreItemResult {
  offerId: string;
  name?: string;
  status: DedupRestoreState;
  message: string;
  /** Oferta po przywróceniu (do powrotu do raportu duplikatów). */
  offer?: DedupOfferInput;
}

export interface DedupRestoreResponse {
  dryRun: boolean;
  results: DedupRestoreItemResult[];
}

export interface DedupVerifyRequest {
  accountId?: string;
  items: Array<{ offerId: string; state: OfferCloseState; name?: string }>;
}

/** Wpis dziennika audytu — jedna decyzja o jednej ofercie. */
export interface DedupAuditEntry {
  timestamp: number;
  accountId: string;
  offerId: string;
  name?: string;
  ean?: string;
  kind: DuplicateOfferKind;
  decision: "END" | "SKIPPED" | "DRY_RUN" | "VERIFY" | "RESTORE";
  reason: string;
  /**
   * Wynik próby — ten sam jawny model co w raporcie. Dziennik musi umieć
   * powiedzieć „zgłoszono sukces, a oferta żyła" (`INCONSISTENT`); stary
   * czterowartościowy zbiór tego nie potrafił.
   */
  result: OfferCloseState | DedupRestoreState;
  message?: string;
  /** `publication.status` odczytany PRZED operacją. */
  statusBefore?: string;
  /** Czy zapisano pełny zrzut oferty (osobny klucz magazynu). */
  hasSnapshot: boolean;
  /**
   * Wpis WSTĘPNY („polecenie wysłane, trwa odczyt kontrolny") — ślad na wypadek, gdyby funkcja
   * zginęła przed końcem. Wpis końcowy tej samej oferty z tego samego przebiegu go zastępuje.
   */
  preliminary?: boolean;
  /**
   * Wpis pochodzi SPRZED wprowadzenia odczytu kontrolnego, więc jego wynik
   * opiera się wyłącznie na tym, że Allegro nie zwróciło błędu. Takiego wpisu
   * NIE WOLNO czytać jako „oferta została zamknięta".
   */
  legacy?: boolean;
}

export interface DedupAuditResponse {
  entries: DedupAuditEntry[];
}

/** Lista wyjątków — ofert i EAN-ów, których nigdy nie wolno tknąć. */
export interface DedupAllowlist {
  offerIds: string[];
  eans: string[];
}

/** Wejście dla logiki wykrywania — dane oferty, już pobrane z Allegro. */
export interface DedupOfferInput {
  id: string;
  name: string;
  status?: string;
  /** Surowy EAN, jak przyszedł z Allegro (walidacja jest w `normalizeEan`). */
  rawEan?: string | null;
  eanSource?: EanSource;
  /**
   * Ile wartości niósł parametr GTIN, z którego wzięto kod.
   * `> 1` znaczy, że oferta ma KILKA kodów — wtedy grupowanie po pierwszym
   * z nich jest tylko domysłem i grupa musi trafić do ręcznej weryfikacji.
   */
  eanValueCount?: number;
  price?: number | null;
  currency?: string;
  stockAvailable?: number | null;
  sold30d?: number | null;
  startedAt?: string | null;
  watchersCount?: number | null;
  visitsCount?: number | null;
  externalId?: string | null;
  thumbnail?: string | null;
  /** Data utworzenia oferty (`createdAt` z `GET /sale/product-offers/{id}`). */
  createdAt?: string | null;
  /** Aktywne promowanie (z `GET /sale/offers/promo-options`); null = nie wiadomo. */
  promoted?: boolean | null;
  /** Tekst opisu (bez HTML) — skanowany pod kątem sygnałów zestawu. */
  descriptionText?: string | null;
  /** Poprawne EAN-y znalezione w treści opisu — wiele z nich sugeruje zestaw. */
  eansInDescription?: string[];
  /** Karta produktu Allegro, gdy oferta ma DOKŁADNIE jeden produkt w `productSet`. */
  productId?: string | null;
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

// ---- Dodatkowe akapity (bloki treści doklejane do opisów) --------------------
// Moduł DODAJE i USUWA jedną sekcję opisu, nie tykając pozostałych. Cała reszta
// zakładki „Edycja opisów" pilnuje, żeby edycja tekstu nie ruszyła obrazów —
// tutaj obraz bywa częścią wstawianego bloku, więc bramka jest inna (węższa):
// „po operacji opis różni się DOKŁADNIE o jedną sekcję, na wskazanej pozycji".

/** Układ bloku. `IMAGE_TEXT` to dokładnie JEDNA sekcja o dwóch elementach. */
export type ContentBlockType = "IMAGE_TEXT" | "TEXT_ONLY" | "IMAGE_ONLY";

/** Gdzie blok ląduje w opisie: na samej górze albo na samym końcu. */
export type BlockPosition = "TOP" | "BOTTOM";

/**
 * Blok z biblioteki — wzorzec treści wielokrotnego użytku.
 *
 * `imageUrl` to adres PO wgraniu do Allegro. Allegro kasuje wgrany plik, jeśli
 * nie trafi on do żadnej oferty (`expiresAt` z `POST /sale/images`), dlatego
 * oryginał pliku trzymamy osobno (`content-block-source:{id}`) i w razie
 * potrzeby wgrywamy go ponownie tuż przed zapisem ofert.
 */
export interface ContentBlock {
  id: string;
  accountId: string;
  name: string; // nazwa robocza, widoczna tylko w ofertatorze
  type: ContentBlockType;
  imageUrl?: string;
  /** Czy w magazynie leży oryginał pliku (do ponownego uploadu). */
  hasSource: boolean;
  sourceName?: string;
  sourceType?: string; // image/jpeg | image/png | image/webp
  sourceBytes?: number;
  contentHtml: string; // podzbiór HTML Allegro (h1, h2, p, ul, ol, li, b, br)
  defaultPosition: BlockPosition;
  /** Po tej dacie UI proponuje wycofanie (scenariusz komunikatu tymczasowego). */
  expiresAt?: string; // ISO YYYY-MM-DD
  createdAt: number;
  updatedAt: number;
  archivedAt?: number;
  /**
   * Fingerprint sekcji zbudowanej z AKTUALNEJ treści bloku. Zastosowania
   * z innym fingerprintem to „rozjazd" — blok zmieniono po opublikowaniu.
   */
  fingerprint: string;
}

/** Dane bloku przychodzące z przeglądarki (bez pól nadawanych na serwerze). */
export interface ContentBlockDraft {
  id?: string;
  accountId?: string;
  name: string;
  type: ContentBlockType;
  imageUrl?: string;
  contentHtml: string;
  defaultPosition: BlockPosition;
  expiresAt?: string | null;
}

export type BlockApplicationStatus =
  | "PENDING" // zapis ruszył, brak potwierdzenia
  | "APPLIED"
  | "REMOVED"
  | "FAILED"
  | "ORPHANED" // przy wycofywaniu nie znaleziono bloku w opisie
  | "MANUAL_REVIEW"; // znaleziono niejednoznacznie — decyzja należy do człowieka

/**
 * Jak odnaleziono sekcję bloku przy wycofywaniu. Trafia do raportu, bo różnica
 * między „wycięto dokładnie to, co wstawiono" a „wycięto wariant zmodyfikowany"
 * jest dla użytkownika istotna.
 */
export type BlockLocateStrategy =
  | "fingerprint" // dokładnie jedno trafienie — sytuacja wzorcowa
  | "fingerprint-multi" // kilka identycznych sekcji; wybrano najbliższą zapisanej pozycji
  | "image-anchor" // tekst podredagowano, ale zdjęcie bloku się zgadza
  | "text-similar" // blok tekstowy podredagowano; podobieństwo powyżej progu
  | "none"; // nie znaleziono — opisu NIE ruszamy

/**
 * Ewidencja: ten blok, w tej ofercie, od kiedy, na której pozycji.
 *
 * Klucz naturalny to para `(blockId, offerId)` — magazyn trzyma wpisy w kluczu
 * per blok, więc unikalność wymuszamy w kodzie, w sekcji krytycznej `withLock`
 * (nie ma tu bazy z ograniczeniem UNIQUE).
 */
export interface BlockApplication {
  blockId: string;
  offerId: string;
  accountId: string;
  offerName?: string;
  position: BlockPosition;
  /** Indeks sekcji w momencie zapisu — kotwica dla kaskady wycofywania. */
  sectionIndex: number;
  /** Fingerprint WSTAWIONEJ sekcji (a nie bieżącej treści bloku). */
  sectionFingerprint: string;
  /**
   * Kotwice zapisane W MOMENCIE ZASTOSOWANIA — dzięki nim wycofywanie jest
   * NIEZALEŻNE od późniejszych zmian w bloku. Gdyby kotwicą było zdjęcie
   * z bieżącej treści bloku, ponowny upload pliku (Allegro kasuje nieużywane
   * zdjęcia — `expiresAt`) albo edycja bloku zmieniłyby adres i kaskada
   * przestałaby rozpoznawać sekcje wstawione wcześniej.
   */
  anchorImageUrl?: string;
  /** Treść sekcji w chwili zastosowania — kotwica dla bloków BEZ zdjęcia. */
  anchorText?: string;
  status: BlockApplicationStatus;
  appliedAt?: number;
  removedAt?: number;
  lastError?: string;
  /** Czy zapisano pełne kopie opisu (osobny klucz `block-snapshot:…`). */
  hasSnapshot: boolean;
  removalStrategy?: BlockLocateStrategy;
}

/**
 * Kopie opisu sprzed i po modyfikacji. WYŁĄCZNIE do diagnostyki i ręcznego
 * ratunku pojedynczej oferty — nigdy jako metoda wycofywania bloku. Przywrócenie
 * `before` skasowałoby wszystko, co zmieniono w opisie w międzyczasie.
 */
export interface BlockSnapshot {
  blockId: string;
  offerId: string;
  accountId: string;
  before: AllegroDescription | null;
  after: AllegroDescription | null;
  timestamp: number;
}

/** Wynik operacji na JEDNEJ ofercie. */
export type BlockItemResult =
  | "ok"
  | "pending" // Allegro przyjęło zapis, odczyt go nie potwierdził
  | "dry-run"
  | "skipped"
  | "manual" // wymaga ręcznej decyzji (ORPHANED / niejednoznaczne)
  | "error";

/** Wynik operacji na JEDNEJ ofercie — wspólny kontrakt warstwy serwisowej, tras i UI. */
/**
 * Co stało się ze ZDJĘCIEM bloku w GALERII oferty.
 *
 * 🔴 Galeria (`images`) to INNE miejsce niż opis (`description.sections[].url`) —
 * to najczęstsze nieporozumienie w tym projekcie (patrz CLAUDE.md sekcja 5).
 * Wycofanie bloku wycina sekcję z OPISU i samo z siebie nie rusza galerii.
 * Ten wynik mówi wprost, czy zdjęcie zostało z galerii zdjęte, czy go tam
 * w ogóle nie było — żeby „nic nie zrobiono" nie wyglądało jak „usunięto".
 */
export interface BlockGalleryOutcome {
  state:
    | "removed" // zdjęcie usunięte z galerii, POTWIERDZONE odczytem
    | "not-present" // zdjęcia bloku w galerii nie było — nie ma czego usuwać
    | "would-remove" // tryb próbny: tak wyglądałoby usunięcie
    | "skipped" // świadomie pominięte (miniatura, jedyne zdjęcie, katalog)
    | "unconfirmed" // PATCH poszedł, Allegro nie potwierdziło
    | "failed"; // Allegro odmówiło
  message: string;
  /** Adresy, których dotyczy wynik. */
  urls?: string[];
}

export interface BlockOperationResult {
  offerId: string;
  offerName?: string;
  result: BlockItemResult;
  message?: string;
  strategy?: BlockLocateStrategy;
  sectionIndex?: number;
  warnings: string[];
  /**
   * Wynik sprzątania zdjęcia bloku z GALERII oferty. `undefined` = kroku
   * w ogóle nie podjęto (blok bez zdjęcia albo opcja wyłączona).
   */
  gallery?: BlockGalleryOutcome;
  /** Podgląd trybu próbnego — wejście do diff-a „przed → po". */
  before?: AllegroDescription | null;
  after?: AllegroDescription | null;
}

/** Blok wraz z licznikami zastosowań — postać dla UI biblioteki. */
export interface ContentBlockWithCounts extends ContentBlock {
  counts: {
    active: number;
    unresolved: number;
    removed: number;
    failed: number;
    /** Zastosowania o innej treści niż bieżąca — „rozjazd" po edycji bloku. */
    stale: number;
  };
  /** `true`, gdy minęła data wygaśnięcia i blok jest jeszcze gdzieś aktywny. */
  expired: boolean;
}

export interface BlockLibraryResponse {
  blocks: ContentBlockWithCounts[];
}

export interface BlockSaveResponse {
  block: ContentBlockWithCounts;
  /** Ostrzeżenia niezwiązane z odmową zapisu (np. rozjazd z opublikowanymi ofertami). */
  warnings: string[];
}

export interface BlockImageUploadResponse {
  block: ContentBlockWithCounts;
  imageUrl: string;
  bytes: number;
  /** Do kiedy Allegro trzyma plik, jeśli nie trafi do oferty. */
  expiresAt?: string;
  warnings: string[];
}

export interface BlockApplyRequest {
  accountId?: string;
  blockId: string;
  offerIds: string[];
  /** Brak = pozycja domyślna bloku. */
  position?: BlockPosition;
  /**
   * Tryb próbny. Serwer traktuje BRAK tego pola jak `true` — realna zmiana
   * opisów wymaga jawnego `dryRun: false`.
   */
  dryRun?: boolean;
}

/** Aktualizacja bloku w ofertach (D-12): podmiana starej wersji sekcji na aktualną. */
export interface BlockUpdateRequest {
  accountId?: string;
  blockId: string;
  /** Brak / pusta lista = kolejna paczka ofert z poprzednią wersją bloku. */
  offerIds?: string[];
  /** Serwer traktuje BRAK pola jak `true` — zapis wymaga jawnego `false`. */
  dryRun?: boolean;
}

export interface BlockRemoveRequest {
  /**
   * Czy przy wycofywaniu zdjąć zdjęcie bloku także z GALERII oferty.
   *
   * Galeria to osobne pole (`images`) niż opis, więc samo wycięcie sekcji
   * zostawia zdjęcie w galerii — a wtedy „wycofana" zmiana graficzna nadal
   * jest widoczna na karcie oferty.
   */
  removeGalleryImage?: boolean;
  accountId?: string;
  blockId: string;
  /** Brak / pusta lista = wycofaj ze WSZYSTKICH ofert z aktywnym wpisem. */
  offerIds?: string[];
  dryRun?: boolean;
}

export interface BlockOperationResponse {
  results: BlockOperationResult[];
  dryRun: boolean;
  blockId: string;
  /** Ostrzeżenia dotyczące CAŁEJ paczki (np. ponowny upload zdjęcia bloku). */
  warnings: string[];
}

// ---- Poprawa miniatur (zakładka 08) -----------------------------------------
// Etap 1: wyłącznie ODCZYT z Allegro + płatna klasyfikacja galerii modelem.

/** Oferta z listy konta — z miniaturą do darmowego sita pikseli. */
export interface ThumbnailListItem {
  id: string;
  name: string;
  thumbnail?: string;
  categoryId?: string;
  /** Powód wykluczenia (zakaz NIVEA) — takiej oferty nie sprawdzamy wcale. */
  excluded?: string;
}

export interface ThumbnailListResponse {
  offers: ThumbnailListItem[];
  count: number;
  totalCount: number;
}

/** Galeria jednej oferty (POST /api/thumbnails/galleries). */
export interface ThumbnailGalleryItem {
  offerId: string;
  ok: boolean;
  error?: string;
  /** Zabrakło czasu żądania — oferty nie odczytano (NIE znaczy „brak problemu"). */
  notAttempted?: boolean;
  excluded?: string;
  title?: string;
  status?: string;
  images?: string[];
  catalogImages?: string[];
  usesCatalogImages?: boolean;
  categoryId?: string | null;
  /** Kategoria Erotyka (ostrzejsze zasady); `null` = nie udało się ustalić. */
  erotica?: boolean | null;
  productId?: string | null;
  ean?: string | null;
}

export interface ThumbnailGalleriesResponse {
  results: ThumbnailGalleryItem[];
}

export interface ThumbnailClassifyRequest {
  accountId: string;
  model: string;
  /**
   * `source: "catalog"` (etap 2, ścieżka C) — ocenić zdjęcia KARTY PRODUKTU
   * zamiast galerii oferty. Listę zdjęć ustala serwer (lib/thumbnail-scan.ts →
   * lookupCatalog), nie przeglądarka.
   */
  offers: Array<{
    offerId: string;
    hashes?: Record<string, string>;
    /** `thumb` (03.11) — tylko miniatura (zdjęcie 1 wg odczytu serwera): tanie sprawdzenie treści białej miniatury. */
    source?: "gallery" | "catalog" | "thumb";
    /**
     * Etapowanie (oszczędność): ocenić TYLKO te adresy z galerii (najpierw miniatura
     * i zdjęcia z białym tłem — lib/thumbnail-report.ts → nextClassifyUrls). Pozostałe
     * wracają jako `source: "skipped"`. Brak pola = cała galeria. Ignorowane dla katalogu.
     */
    only?: string[];
  }>;
}

/** Ocena zdjęcia w formie kodu kontraktu (np. "P W 0 1 0 9") — patrz lib/thumbnail-contract.ts. */
export interface ThumbnailClassifiedImageDto {
  url: string;
  code: string | null;
  /** `skipped` — nie oceniane w tej turze (etapowanie, pole `only`); `code` jest wtedy `null` i NIE znaczy awarii. */
  source: "model" | "cache" | "failed" | "skipped";
  error?: string;
}

export interface ThumbnailClassifyItem {
  offerId: string;
  /** Co oceniano: galerię oferty (domyślnie), zdjęcia karty produktu albo samą miniaturę. */
  source?: "gallery" | "catalog" | "thumb";
  /** Tylko `thumb`: czy kategoria to Erotyka (`null` — nie wiadomo); zasady miniatury zależą od kategorii. */
  erotica?: boolean | null;
  ok: boolean;
  error?: string;
  notAttempted?: boolean;
  excluded?: string;
  title?: string;
  images?: ThumbnailClassifiedImageDto[];
  costUsd?: number;
}

/** Karta produktu dla ścieżki C (POST /api/thumbnails/catalog) — patrz lib/thumbnail-scan.ts. */
export interface ThumbnailCatalogLookupDto {
  status: "found" | "not_found" | "ambiguous" | "no_ean" | "no_permission";
  source: "offer" | "product" | "gtin" | null;
  productId: string | null;
  productName: string | null;
  images: string[];
  candidates: Array<{ id: string; name: string }>;
  message: string;
}

export interface ThumbnailCatalogItem {
  offerId: string;
  ok: boolean;
  error?: string;
  notAttempted?: boolean;
  excluded?: string;
  title?: string;
  catalog?: ThumbnailCatalogLookupDto;
}

export interface ThumbnailCatalogResponse {
  results: ThumbnailCatalogItem[];
}

export interface ThumbnailClassifyResponse {
  results: ThumbnailClassifyItem[];
  model: string;
  /** Faktyczny koszt żądania w USD (z `usage` Anthropic). */
  costUsd: number;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}
