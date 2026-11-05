# Ofertator Primavera

Wewnętrzne narzędzie webowe do **zarządzania ofertami Allegro** — od tytułów SEO przez zdjęcia
i opisy aż po wykrywanie duplikatów. Część funkcji korzysta z **Anthropic API (Claude)**, część
działa całkowicie offline i **nie generuje żadnych kosztów**.

Aplikacja ma **dziewięć zakładek** (szczegóły niżej). Integracja z Allegro jest opcjonalna dla
optymalizacji tytułów, ale wymagana dla wszystkich pozostałych zakładek.

> 📌 **Pełny kontekst techniczny — decyzje, pułapki, koszty API, stan wdrożeń — jest w
> `CLAUDE.md`** w katalogu głównym. To README opisuje instalację i użycie; `CLAUDE.md` opisuje,
> dlaczego rzeczy są zrobione tak, jak są. Funkcja „Duplikaty ofert" ma dodatkowo własną
> dokumentację w `docs/dedup/`, „Dodatkowe akapity" w `docs/blocks/`, a audyty w `ANALIZA-*.md`.

---

## Spis treści

- [Co potrafi aplikacja](#co-potrafi-aplikacja)
- [Wymagania](#wymagania)
- [Szybki start](#szybki-start)
- [Konfiguracja Anthropic](#konfiguracja-anthropic)
- [Konfiguracja Allegro (opcjonalna)](#konfiguracja-allegro-opcjonalna)
- [Jak używać](#jak-używać)
- [Edycja listy modeli](#edycja-listy-modeli)
- [Edycja zasad SEO (system prompt)](#edycja-zasad-seo-system-prompt)
- [Bezpieczeństwo](#bezpieczeństwo)
- [Wdrożenie (dostęp dla zespołu)](#wdrożenie-dostęp-dla-zespołu-przez-internet)
- [Struktura projektu](#struktura-projektu)
- [Testy](#testy)
- [Rozwiązywanie problemów](#rozwiązywanie-problemów)

---

## Co potrafi aplikacja

| Zakładka | Co robi | Koszt API |
|---|---|---|
| **Optymalizacja tytułów** | Generuje tytuły SEO dla wklejonej listy ofert (AI) albo wczytuje je do ręcznej edycji bez AI; importuje pary „ID oferty + tytuł" z pliku; pokazuje „przed/po" i zapisuje w Allegro. | AI: 1 wywołanie na tytuł (grosze). Tryb ręczny: **0** |
| **Kopiowanie ofert** | **Masowo** kopiuje oferty **między kontami** (do 30 w jednym przebiegu), z wyborem przenoszonych pól i podstawieniem ustawień konta docelowego (cennik dostawy, zwroty, rękojmia, gwarancja). Tryb próbny domyślny. | **0** — tylko Allegro API |
| **Wyłączanie ofert** | Masowe kończenie i przywracanie publikacji, „Trwałe wyłączenie" (wyzerowanie stanu + END, z kopią stanów) oraz przywracanie stanów magazynowych z kopii. | **0** |
| **Analiza zaśmieconych ofert** | Mimo nazwy to pełne **zarządzanie zdjęciami oferty**: darmowe wczytanie galerii, usuwanie zaznaczonych zdjęć, podmiana zdjęcia plikiem z dysku (także zdjęć w treści opisu), a opcjonalnie **płatna** analiza modelem vision wykrywająca plansze, logotypy, nakładki i kolaże. | Wczytanie i podmiana: **0**. Analiza: 1 wywołanie **na każde ZDJĘCIE** |
| **Edycja opisów** | Masowa edycja opisów: tryb bez API (znajdź-i-zamień, sekcje, edytor wizualny „jak na Allegro") albo tryb AI, w obu z ochroną nazwy, nagłówków i nazw kolorów. | Tryb bez API: **0**. Tryb AI: 1 wywołanie na ofertę |
| **Duplikaty ofert** | Grupuje oferty po EAN i pozwala **ręcznie** wygasić zbędne. Zero AI — wykrywanie to deterministyczny kod offline. | **0** |
| **Dodatkowe akapity** | Dokleja jeden blok treści (zdjęcie + tekst albo sam komunikat) na początku lub końcu opisu wielu ofert naraz — i tak samo hurtowo go wycofuje. Reszta opisu nie jest ruszana ani przy dodawaniu, ani przy wycofywaniu. Zero AI. | **0** |
| **Poprawa miniatur** | Szuka na wszystkich kontach ofert, których pierwsze zdjęcie łamie zasady Allegro (tło inne niż białe, sam efekt zamiast produktu, napisy) i przygotowuje propozycje poprawek z podglądem: zmiana kolejności (A), wymiana tła na białe w przeglądarce (B — bez modelu albo modelem IS-Net), zdjęcie z karty produktu Allegro (C). Etapy 1–2: nic nie zapisuje w Allegro. Etap 4: zaznaczone poprawki „gotowe do akceptacji” publikuje w Allegro (próba bez zapisu, kopia galerii, odczyt potwierdzający, historia z „Cofnij”). Opis: `docs/THUMBNAIL_FIX.md`. | Sito pikseli, galerie, wymiana tła, karty produktów, publikacja: **0** (model tła pobierany raz, ~205 MB). Ocena modelem (po dialogu): grosze na ofertę (domyślnie Haiku 5.5), kopie z innych kont z cache |
| **Oferty z wznawianiem** | Pokazuje na wszystkich kontach oferty z opcją „po zakończeniu wystaw ponownie ofertę z pełną liczbą sztuk” (`publication.republish`): konto, numer z linkiem, tytuł, liczba sztuk, status; sortowanie i filtr po koncie z licznikami, błąd konta (np. wygasły token) przy tym koncie. Tylko odczyt. Allegro nie filtruje listy ofert po tym polu, więc źródłem jest indeks ofert z „Zmiany zdjęć po EAN” (pole `rp`); oferty niesprawdzone dosprawdzane w tle. Opis: `docs/OFERTY_Z_WZNAWIANIEM.md`. | **0** (tylko Allegro API) |
| **Zmiana zdjęć po EAN** | Znajduje wszystkie oferty z tym samym EAN-em na wszystkich kontach i podmienia w nich zdjęcia jednym przebiegiem (podgląd, publikacja z kopią i historią, „Cofnij”). Allegro nie wyszukuje ofert po EAN, więc aplikacja buduje własny **indeks ofert** (aktywne i szkice): pierwsza budowa z przeglądarki, potem przyrost — cron raz na dobę i co 15 min przy otwartej zakładce. Wyszukiwanie po numerze/linku oferty (wszystkie oferty z tym EAN-em, bez EAN-u osobno „prawdopodobnie ten sam” po karcie produktu lub sygnaturze) albo po linii (grupy po EAN z oznaczeniem różnych zdjęć). Opis: `docs/EAN_PHOTO_UPDATE.md`. | **0** (tylko Allegro API) |

> 💰 **Analiza zdjęć jest jedyną funkcją, która potrafi kosztować dużo** — płacisz za każde
> zdjęcie, a oferta ma ich zwykle ~6. Powyżej 5 ofert aplikacja pokazuje dialog z szacowanym
> kosztem i pozwala zawęzić zakres; bez potwierdzenia nie leci ani jedno żądanie.
> Pełna tabela kosztów jest w `CLAUDE.md`.

> 🛡️ **Operacje nieodwracalne wymagają potwierdzenia, a ścieżki zapisu mają tryb próbny
> wymuszany po stronie serwera.** Brak jawnego `dryRun: false` w żądaniu zawsze znaczy
> „nic nie zmieniaj". Dotyczy to usuwania zdjęć, zapisu opisów, wygaszania duplikatów
> i zmiany publikacji ofert.

## Wymagania

- **Node.js 18.18+** (zalecane 20 lub 22) oraz **npm**.
- Klucz **Anthropic API** (`ANTHROPIC_API_KEY`) — wymagany dla optymalizacji tytułów, analizy
  zdjęć i trybu AI w opisach. Pozostałe zakładki działają bez niego.
- Własna aplikacja w panelu **Allegro Developer** — wymagana dla wszystkich zakładek poza
  optymalizacją tytułów (ta działa też bez Allegro, w trybie „wklej i wyeksportuj").

## Szybki start

```bash
# 1. Zainstaluj zależności
npm install

# 2. Utwórz plik konfiguracyjny ze wzoru
cp .env.example .env.local          # Linux / macOS
# Copy-Item .env.example .env.local # Windows PowerShell

# 3. Wpisz przynajmniej ANTHROPIC_API_KEY w .env.local

# 4. Uruchom w trybie deweloperskim
npm run dev
```

Aplikacja ruszy pod adresem **http://localhost:3000**.

Wersja produkcyjna:

```bash
npm run build
npm run start
```

## Konfiguracja Anthropic

W pliku `.env.local` ustaw:

```env
ANTHROPIC_API_KEY=sk-ant-...
```

Klucz wygenerujesz w [console.anthropic.com](https://console.anthropic.com/) → **Settings → API Keys**.

Klucz jest używany **wyłącznie po stronie serwera** (w route'ach `/api/...`) i nigdy nie trafia do przeglądarki.

Alternatywnie możesz wpisać klucz bezpośrednio w aplikacji: kliknij **Ustawienia** (ikona koła zębatego w prawym górnym rogu), wklej klucz i zapisz. Taki klucz jest przechowywany po stronie serwera (lokalnie `.data/settings.json`, na hostingu w Upstash Redis — poza repozytorium) i ma **pierwszeństwo** przed `ANTHROPIC_API_KEY` z `.env.local`. W oknie Ustawień zmienisz też domyślny model.

## Konfiguracja Allegro (opcjonalna)

Integracja Allegro jest wymagana dla wszystkich zakładek poza optymalizacją tytułów. W samej optymalizacji tytułów bez Allegro możesz korzystać z optymalizacji, edycji i eksportu CSV — Allegro jest potrzebne dopiero do zapisu tytułów w ofertach.

### Krok 1 — zarejestruj własną aplikację

1. Wejdź na [developer.allegro.pl](https://developer.allegro.pl/) i zaloguj się.
2. **Moje aplikacje → Zarejestruj nową aplikację.**
3. Wybierz typ aplikacji **z dostępem przez przeglądarkę** (Authorization Code Flow) — czyli z możliwością logowania użytkownika i `Redirect URI`.
4. Ustaw **Redirect URI** identyczny z `ALLEGRO_REDIRECT_URI`, czyli domyślnie:
   ```
   http://localhost:3000/api/allegro/callback
   ```
5. Zaznacz uprawnienia: **odczyt i zapis ofert**
   (`allegro:api:sale:offers:read` oraz `allegro:api:sale:offers:write`).
6. Skopiuj **Client ID** i **Client Secret**.

> Uprawnienia (scope) ustawia się na poziomie aplikacji w panelu Allegro — dlatego aplikacja nie przekazuje ich w adresie autoryzacji.

### Krok 2 — uzupełnij `.env.local`

```env
ALLEGRO_CLIENT_ID=twoj_client_id
ALLEGRO_CLIENT_SECRET=twoj_client_secret
ALLEGRO_REDIRECT_URI=http://localhost:3000/api/allegro/callback
ALLEGRO_ENV=sandbox
```

### Krok 3 — testuj na sandboxie, potem włącz produkcję

- `ALLEGRO_ENV=sandbox` → środowisko testowe (auth: `allegro.pl.allegrosandbox.pl`, API: `api.allegro.pl.allegrosandbox.pl`). Konto testowe założysz na [allegro.pl.allegrosandbox.pl](https://allegro.pl.allegrosandbox.pl/).
- `ALLEGRO_ENV=production` → prawdziwe oferty (auth: `allegro.pl`, API: `api.allegro.pl`).

> **Najpierw przetestuj wszystko na sandboxie.** Produkcję włączasz świadomie, zmieniając flagę `ALLEGRO_ENV`. Po zmianie środowiska połącz konto ponownie.

Po skonfigurowaniu otwórz **Ustawienia** (ikona koła zębatego) w aplikacji i kliknij **„Zaloguj do Allegro"** — zostaniesz przekierowany na ekran zgody Allegro, a po akceptacji wrócisz jako połączony.

**Wiele kont:** możesz zalogować kilka kont Allegro. W Ustawieniach wybierasz, które konto jest **aktywne** — cała aplikacja (odczyt i zapis ofert) działa na aktywnym koncie. Konta możesz nazywać i usuwać. Aby dodać *inne* konto, najpierw wyloguj się z Allegro w przeglądarce (lub użyj okna prywatnego), bo inaczej Allegro zaloguje ponownie to samo konto. Konta i tokeny są trzymane po stronie serwera (lokalnie `.data/allegro-accounts.json`, na hostingu w Upstash Redis).

## Jak używać

Poniżej opisana jest zakładka **Optymalizacja tytułów**. Pozostałe osiem zakładek ma
własne instrukcje wprost w interfejsie (opisy pól, dialogi potwierdzeń, kalkulator kosztu),
a ich zasady działania i ograniczenia są udokumentowane w `CLAUDE.md`.

1. **Wklej oferty** do dużego pola tekstowego — każdy wiersz w formacie `ID <TAB> tytuł`. Możesz wkleić wiele wierszy naraz, również prosto z Excela/Arkuszy Google (kolumny rozdzielone tabulatorem).
   ```
   18467972677	JESSUP Makeup Tool Kit Mua Blushing zestaw pędzli do makijażu T292 15szt
   18467972783	SOLVERX Sensitive Skin for Women krem do twarzy skóra wrażliwa 50ml
   ```
2. **Wybierz model** Anthropic (domyślnie Claude Haiku 5.5 — najtańszy; strażnik pilnuje limitu 75 znaków). Powyżej 25 tytułów pojawi się okno z szacowanym kosztem, a w trakcie można kliknąć „Przerwij”. Model i klucz API ustawisz też w oknie **Ustawienia** (ikona koła zębatego).
3. Kliknij **„Optymalizuj tytuły (AI)"**. Oferty przetwarzane są równolegle (limit współbieżności: 8), z automatycznym ponawianiem przy chwilowych błędach.
   - **„Edytuj ręcznie (bez AI)"** wczytuje oferty do tabeli bez żadnego wywołania API (koszt 0) — pole „Tytuł nowy" dostaje kopię starego do poprawienia.
   - **„Importuj z pliku"** (`.csv/.txt/.xlsx/.xls`) dokleja do pola pary „ID oferty + tytuł". Plik musi mieć **nagłówek** (np. „ID oferty"/„Numer oferty" i „Tytuł"/„Nazwa oferty") — bez nagłówka import jest odrzucany, żeby tytuł nie trafił do cudzej oferty.
4. W **tabeli wyników** zobaczysz: ID, tytuł stary, tytuł nowy (edytowalny w miejscu), licznik znaków (kolorowany; ostrzeżenie powyżej 75) i status. Pojedynczą ofertę możesz ponowić ikoną odświeżenia.
5. **Eksportuj** wyniki do CSV lub **skopiuj** nowe tytuły do schowka (format `ID <TAB> tytuł`).
6. (Opcjonalnie) Po zalogowaniu konta Allegro w **Ustawieniach** (ikona koła zębatego) zaznacz oferty i kliknij **„Zapisz na Allegro"** — pojawi się **okno potwierdzenia** z liczbą ofert i nazwą aktywnego konta. Zapis następuje dopiero po potwierdzeniu (nigdy automatycznie).

## Edycja listy modeli

Lista modeli jest w jednym, łatwym do edycji pliku:

**`config/models.ts`**

```ts
export const STATIC_MODELS: ModelOption[] = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (najtańszy)" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  // …
];

export const DEFAULT_MODEL_ID = "claude-haiku-5-5";
```

W tym samym pliku są osobne listy dla analizy zdjęć (`VISION_MODELS`, domyślnie Haiku 5.5 — także w pełnej
analizie od 21.10) i opisów (`DESCRIPTION_MODELS`, domyślnie Haiku 5.5). Każda lista ma białą listę sprawdzaną
na serwerze.

```ts
// config/models.ts — fragment
export const DEFAULT_VISION_MODEL_ID = "claude-haiku-5-5";
```

Dodatkowo aplikacja próbuje pobrać listę modeli dynamicznie z `GET /v1/models` i **scala** ją ze statyczną. Jeśli się nie powiedzie (np. brak sieci), używana jest sama lista statyczna.

## Edycja zasad SEO (system prompt)

Domyślne zasady SEO znajdują się w `lib/prompt.ts`, ale możesz je podejrzeć i zmienić **bezpośrednio w interfejsie**: rozwiń **„Ustawienia zaawansowane — system prompt"** pod polem wklejania. Zmiany zapisują się w przeglądarce (localStorage). Przyda się to, gdy Allegro zaktualizuje wytyczne dla tytułów.

## Bezpieczeństwo

- **Klucze i tokeny tylko po stronie serwera.** `ANTHROPIC_API_KEY` oraz dane Allegro są odczytywane wyłącznie w route'ach API; nie są wysyłane do przeglądarki.
- **`.env.local` i tokeny są w `.gitignore`** — nie trafiają do repozytorium.
- **Klucz API (z UI) i tokeny Allegro** przechowywane są po stronie serwera: lokalnie w katalogu `.data/`, a na hostingu w **Upstash Redis** (backend wybiera automatycznie `lib/storage.ts`). Tokeny Allegro odświeżają się automatycznie.
- **Dostęp do wersji online** chroni wspólne hasło (`APP_PASSWORD`): niezalogowani trafiają na stylowaną stronę logowania `/login`, a sesja trzymana jest w ciasteczku httpOnly (`middleware.ts` + `lib/auth.ts`). Gdy hasło nie jest ustawione, aplikacja jest otwarta — **koniecznie ustaw je przed wystawieniem do internetu**.
- **Zapis na Allegro tylko po potwierdzeniu** w UI (zaznaczenie ofert + przycisk + okno z liczbą zmian). Nigdy nie zapisujemy automatycznie po wygenerowaniu.

## Wdrożenie (dostęp dla zespołu przez internet)

Aplikacja jest gotowa do hostingu na **Vercel** (zalecane) lub własnym serwerze (Docker). Wersja online jest **chroniona wspólnym hasłem** (`APP_PASSWORD`) i **wspólna dla zespołu** — klucz API i konta Allegro konfigurujesz raz, a wszyscy korzystają z gotowego.

### Wariant A — Vercel (zalecany)

1. **Wrzuć kod na GitHub** (najlepiej repozytorium prywatne).
2. **Załóż darmową bazę Upstash Redis** na [upstash.com](https://upstash.com) (lub przez Vercel → Storage). Z zakładki **REST API** skopiuj `UPSTASH_REDIS_REST_URL` oraz `UPSTASH_REDIS_REST_TOKEN`.
   > Vercel nie ma trwałego dysku, więc dane (klucz, konta Allegro) muszą trafić do Redis — inaczej logowanie nie zostanie zapamiętane.
3. **Zaimportuj projekt na [vercel.com](https://vercel.com)** (New Project → wskaż repo). Next.js wykryje się sam.
4. **Ustaw zmienne środowiskowe** (Project → Settings → Environment Variables):
   - `ANTHROPIC_API_KEY` — wspólny klucz zespołu,
   - `APP_PASSWORD` — hasło dostępu do aplikacji,
   - `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`,
   - `ALLEGRO_CLIENT_ID`, `ALLEGRO_CLIENT_SECRET`, `ALLEGRO_ENV`,
   - `ALLEGRO_REDIRECT_URI` = `https://twoja-aplikacja.vercel.app/api/allegro/callback`.
5. **Zaktualizuj Redirect URI w panelu Allegro Developer** — wpisz dokładnie ten sam adres produkcyjny co w `ALLEGRO_REDIRECT_URI`.
6. **Deploy.** Wejdź na adres aplikacji, podaj hasło, a w Ustawieniach (ikona koła zębatego) zaloguj konta Allegro (klucz API możesz podać zmienną lub w Ustawieniach).

> Po każdej zmianie zmiennych środowiskowych w Vercel zrób ponowny **Redeploy**.

### Wariant B — własny serwer (Docker)

W repo jest gotowy `Dockerfile` (tryb standalone). Na serwerze z trwałym dyskiem nie potrzebujesz Redis — dane zapiszą się w `.data/` (zamontuj jako wolumin):

```bash
docker build -t ofertator .
docker run -d -p 3000:3000 --env-file .env.local -v ofertator-data:/app/.data ofertator
```

Postaw przed aplikacją reverse proxy z HTTPS (np. Caddy, Nginx) i ustaw `ALLEGRO_REDIRECT_URI` na publiczny adres `https://`.

### Ważne przy pracy zespołowej

- **Aktywne konto Allegro jest wspólne** — gdy ktoś przełączy aktywne konto, zmiana dotyczy wszystkich. Okno potwierdzenia zawsze pokazuje, na które konto i w jakim środowisku trafią zmiany, więc warto je czytać.
- **Najpierw sandbox**, dopiero po testach `ALLEGRO_ENV=production`.

## Struktura projektu

Zasada porządkująca: **cała komunikacja z Allegro i Anthropic jest server-only.** Tokeny
i klucze nigdy nie trafiają do przeglądarki.

```
config/models.ts        ← edytowalne listy modeli: tytuły, vision, opisy + białe listy
config/allegro-image-rules.json ← zasady Allegro dla zdjęć (ze źródłami i datą) + progi „Poprawy miniatur”
types/index.ts          ← współdzielone typy
middleware.ts           ← bramka dostępu (wspólne hasło + strona /login)
Dockerfile              ← obraz produkcyjny (wariant z własnym serwerem)

lib/
  ── wspólne ──
  anthropic.ts          ← klient Anthropic (server-only): /v1/messages, /v1/models, retry
  allegro.ts            ← klient Allegro (server-only): OAuth, REST, operacje async, zdjęcia
  token-store.ts        ← konta/tokeny Allegro (wiele kont) po stronie serwera
  settings-store.ts     ← klucz API zapisany po stronie serwera
  storage.ts            ← magazyn JSON: Upstash Redis (hosting) lub pliki .data/ + withLock
  auth.ts               ← hasło dostępu i sesja w ciasteczku
  concurrency.ts        ← pula współbieżności
  utils.ts              ← cn() dla shadcn/ui
  ── tytuły ──
  prompt.ts             ← domyślny system prompt (zasady SEO)
  parse.ts              ← parsowanie "ID <TAB> tytuł" (też z Excela)
  title.ts              ← liczenie znaków + walidacja (limit 75)
  csv.ts                ← eksport CSV (separator ; + BOM, pod polski Excel)
  parse-offer-ids.ts    ← import ID z pliku i wklejanie kolumny z Excela
  parse-offer-titles.ts ← import par „ID oferty + tytuł" z pliku (po nagłówku)
  ── zdjęcia ──
  image-analysis.ts     ← analiza vision (ruleset v3) + cache wyników + prompt caching
  image-ruleset.ts      ← CZYSTA logika: kategorie naruszeń v3, prompt, parser odpowiedzi modelu
  image-cost.ts         ← CZYSTA logika: koszt z rozdzielczości zdjęć (jeszcze niepodpięty do UI)
  image-dimensions.ts   ← CZYSTA logika: wymiary z nagłówka JPEG/PNG/WebP/GIF
  image-backup-store.ts ← kopie list URL-i przed każdą zmianą zdjęć
  export-cleanup.ts     ← eksport raportu analizy (CSV/XLSX)
  ── opisy ──
  allegro-description-html.ts ← podzbiór HTML Allegro: normalizacja + walidacja
  offer-description.ts  ← GET/PATCH pola `description`, podmiana zdjęcia w opisie
  description-edit.ts   ← tryb bez API + ochrona wariantów (nazwa/nagłówki/kolory)
  description-ai.ts     ← tryb AI (model widzi tylko elementy TEXT)
  description-diff.ts   ← różnice „przed → po"
  description-template.ts ← szablon układu sekcji
  description-backup-store.ts ← kopie opisów przed zapisem
  ── stany magazynowe ──
  stock-backup-store.ts ← kopie ilości przed „Trwałym wyłączeniem"
  ── duplikaty ──
  dedup-detect.ts       ← CZYSTA logika: EAN, podobieństwo tytułów, zestawy (zero sieci, zero AI)
  dedup-fetch.ts        ← pobranie EAN-u z 4 możliwych źródeł w ofercie
  dedup-apply.ts        ← wygaszanie z ponowną klasyfikacją na serwerze
  dedup-store.ts        ← lista wyjątków, dziennik decyzji, zrzuty ofert
  dup-audit.ts          ← CZYSTA logika: duble na wszystkich kontach z indeksu 09 (docs/DUPLICATES_AUDIT.md)
  dup-audit-server.ts   ← raport z magazynu indeksu + świeży odczyt dat utworzenia
  dup-watch.ts          ← CZYSTA logika checkera „Nowe duble” (porównanie grup ze stanem, punkt startu per konto)
  dup-watch-server.ts   ← krok checkera: przyrost indeksu, grupy, nowe duble, odczyt nowych ofert
  copy-journal.ts       ← dziennik ofert utworzonych w 02 (źródło „ofertator”)
  publication-outcome.ts ← CZYSTA logika: model 8 stanów zamknięcia oferty (wspólny z Wyłączaniem)
  export-duplicates.ts  ← eksport grup (CSV/XLSX)
  ── dodatkowe akapity ──
  content-blocks.ts     ← CZYSTA logika: budowa sekcji, kanonizacja, SHA-256, bramka zapisu
  content-blocks-locate.ts ← CZYSTA logika: czterostopniowa kaskada WYCOFYWANIA bloku
  content-blocks-store.ts  ← biblioteka bloków, ewidencja zastosowań, kopie opisów
  content-blocks-apply.ts  ← apply/remove na ofercie + odczyt potwierdzający po PATCH
  export-blocks.ts      ← eksport raportu operacji (CSV/XLSX)
  ── poprawa miniatur ──
  thumbnail-config.ts   ← typowany dostęp do config/allegro-image-rules.json
  thumbnail-heuristics.ts ← CZYSTA logika: klasa tła z pikseli pasa przy krawędziach
  image-phash.ts        ← CZYSTA logika: hash percepcyjny (pHash 64 bity)
  thumbnail-contract.ts ← CZYSTA logika: prompt i walidacja odpowiedzi modelu, klucz cache
  thumbnail-verdict.ts  ← CZYSTA logika: OK / zła kolejność / do obróbki / brak packshotu
  thumbnail-report.ts   ← CZYSTA logika: kategorie raportu, fale oceny (kopie z cache), szacunek
  thumbnail-scan.ts     ← odczyt oferty i kategorii z Allegro (tylko GET)
  thumbnail-classify.ts ← ocena galerii modelem + cache po pHash (osobne klucze, TTL 180 dni)
  thumbnail-worker.ts   ← Web Worker: pobranie wariantu s80, heurystyki, pHash
  thumbnail-fix-worker.ts ← Web Worker etapu 2: oryginał, SHA-256, wymiana tła, JPEG, kontrola pliku, model IS-Net
  thumbnail-fix-plan.ts ← CZYSTA logika: ścieżki A/B/C, kolejność galerii, pełna galeria, karta produktu
  thumbnail-mask.ts     ← CZYSTA logika: maska tła bez modelu, z alfy, z modelu; krawędzie, cień, składowe
  thumbnail-compose.ts  ← CZYSTA logika: kwadratowe płótno 85%, skala 1:1, biel bez obwódki
  thumbnail-qc.ts       ← CZYSTA logika: kontrola jakości przed i po kompresji JPEG
  thumbnail-process.ts  ← CZYSTA logika: kolejność silników i potok jednego zdjęcia
  thumbnail-segmentation.ts ← CZYSTA logika: opis modelu IS-Net (adres, SHA-256), wejście i wyjście
  image-resample.ts     ← CZYSTA logika: deterministyczne skalowanie obrazu i masek
  export-thumbnails.ts  ← eksport raportu (CSV/XLSX)
  offer-gtin.ts         ← CZYSTA logika: kod GTIN/EAN z surowej oferty (wspólna dla Duplikatów i indeksu EAN)
  ean-index.ts          ← CZYSTA logika indeksu EAN: rekord oferty, odcisk galerii, porównanie z listą, zdarzenia
  ean-index-store.ts    ← magazyn indeksu EAN (kubełki wierszy, rekordy, stan synchronizacji)
  ean-index-sync.ts     ← synchronizacja indeksu EAN krokami (lista ofert, odczyt, offer-events, rolowanie)
  ean-search.ts         ← CZYSTA logika wyszukiwania: numer/link oferty, ten sam EAN, „prawdopodobne”, linia, grupy, zestawy zdjęć
  ean-index-search.ts   ← wyszukiwanie w indeksie: właściciel oferty, świeży odczyt, pamięć kubełków, odświeżanie
  ean-photo-plan.ts     ← CZYSTA logika zmiany zdjęć: 4 tryby, plan galerii „przed → po”, limit 16, karta produktu, bramka EAN
  ean-photo-prepare.ts  ← świeży odczyt ofert przed podglądem zmiany (galeria, status, blokada karty produktu)
  ean-photo-publish.ts  ← CZYSTA logika publikacji: adresy nowych zdjęć na koncie, pary do opisu, odcisk pól, ocena cofnięcia
  ean-photo-apply.ts    ← ZAPIS zdjęć (kopia, PATCH z potwierdzeniem, opis, „inne pola bez zmian”) i „Cofnij”
  ean-photo-history.ts  ← historia operacji zmiany zdjęć (notatka BOK, wyniki, cofnięcia)
  republish-offers.ts   ← CZYSTA logika „Oferty z wznawianiem”: wiersze z wznawianiem, dane na żywo, sortowanie, filtr, liczniki
  republish-search.ts   ← wyszukiwanie ofert z wznawianiem na wszystkich kontach (indeks + lista ofert na żywo, błąd per konto)

app/
  layout.tsx, page.tsx, globals.css, login/page.tsx
  api/
    models/                     ← GET: statyczne + dynamiczne modele
    optimize/                   ← POST: optymalizacja 1 tytułu
    login/, logout/, auth/status/ ← bramka hasła (podpisany token sesji, limit 10 prób / 15 min)
    settings/anthropic-key/     ← zapis/odczyt/usuwanie klucza API
    settings/anthropic-key/verify/ ← „Sprawdź klucz”: darmowe GET /v1/models kluczem serwera (lib/anthropic-key-check.ts)
    allegro/auth/, callback/    ← OAuth
    allegro/status/, accounts/  ← stan połączenia i akcje na kontach
    allegro/save/               ← PATCH tytułu + śledzenie operacji
    allegro/offers/             ← lista ofert konta („Wybierz z listy")
    allegro/copy/               ← kopiowanie ofert między kontami (tryb próbny domyślny)
    allegro/copy-settings/      ← odczyt ustawień konta docelowego (cenniki, zwroty, rękojmia)
    allegro/publication/        ← END / ACTIVATE / HARD_END / RESTORE_STOCK
    cleanup/analyze/            ← płatna analiza zdjęć modelem vision
    cleanup/images/             ← wczytanie galerii BEZ modelu (koszt 0)
    cleanup/remove/, replace/   ← usuwanie i podmiana zdjęć
    cleanup/backups/            ← przywracanie poprzednich zdjęć
    descriptions/preview/       ← podgląd „przed → po" (bez zapisu)
    descriptions/apply/         ← zapis opisów (tryb próbny domyślny)
    descriptions/restore/       ← przywracanie poprzednich opisów
    descriptions/replace-image/ ← podmiana zdjęcia w treści opisu
    dedup/offers/               ← pobranie danych do wykrywania duplikatów
    dedup/end/                  ← wygaszanie duplikatów (tryb próbny domyślny)
    dedup/verify/               ← ponowne sprawdzenie stanu ofert (wyłącznie odczyt)
    dedup/allowlist/, audit/    ← lista wyjątków i dziennik decyzji
    dup-audit/report/           ← duble na wszystkich kontach z indeksu 09 (tylko odczyt)
    dup-audit/details/          ← data utworzenia i sygnatura ofert z grup (tylko odczyt, ≤ 60)
    dup-watch/tick, status, ack ← checker „Nowe duble”: krok (otwarta karta / cron), stan, przejrzenie
    dedup/promo/                ← oferty konta z aktywnym promowaniem (kryterium „która zostaje”)
    blocks/library/             ← biblioteka bloków treści (CRUD)
    blocks/image/               ← upload zdjęcia bloku do Allegro
    blocks/apply/, remove/      ← dodanie i wycofanie bloku (tryb próbny domyślny)
    blocks/update/              ← aktualizacja bloku w ofertach po edycji (D-12, tryb próbny domyślny)
    blocks/applications/        ← ewidencja: gdzie blok wisi i w jakim stanie
    thumbnails/list/            ← aktywne oferty konta z miniaturą i kategorią (odczyt)
    thumbnails/galleries/       ← pełne galerie, Erotyka, EAN, produkt (odczyt, do 20 ofert)
    thumbnails/classify/        ← PŁATNA ocena galerii albo zdjęć karty produktu modelem (do 5 ofert, zakaz NIVEA)
    thumbnails/catalog/         ← karta produktu dla ścieżki C: powiązanie oferty albo wyszukanie po EAN (odczyt, do 10 ofert)
    ean-index/status/           ← stan indeksu EAN na każdym koncie (odczyt magazynu)
    ean-index/sync/             ← jeden krok synchronizacji indeksu konta (odczyt z Allegro, ≤ 25 s)
    cron/ean-index/             ← Vercel Cron 1×/dobę (poza bramką hasła, wymaga CRON_SECRET)
    ean-index/lookup/           ← numer/link oferty → wszystkie oferty z tym EAN-em (odczyt)
    ean-index/search/           ← linia produktów → grupy po EAN (odczyt magazynu)
    ean-index/refresh/          ← świeży odczyt wskazanych ofert i poprawka indeksu (do 60)
    republish/search/           ← oferty z wznawianiem na wszystkich kontach (odczyt magazynu + lista ofert Allegro)
    ean-photos/prepare/         ← zmiana zdjęć (etap 3): odczyt galerii i karty produktu przed podglądem (do 60, tylko odczyt)
    ean-photos/upload/          ← wgranie pliku na JEDNO konto (≤ 4 MB, dryRun domyślny)
    ean-photos/apply/           ← zapis galerii w ofertach (≤ 10, dryRun domyślny, kopia + odczyt potwierdzający, historia)
    ean-photos/undo/            ← „Cofnij” z historii (≤ 10, dryRun domyślny, odmowa przy późniejszej zmianie galerii)
    ean-photos/history/         ← lista operacji i szczegóły (odczyt magazynu)

components/
  ui/…                      ← komponenty shadcn/ui + ui/section.tsx (wspólny układ sekcji)
  main-tabs.tsx             ← dziewięć zakładek
  app-rail.tsx              ← boczna szyna nawigacji 01–08 (szuflada na wąskich ekranach)
  title-optimizer.tsx       ← Optymalizacja tytułów (orkiestracja)
  results-table.tsx         ← tabela wyników + licznik znaków
  advanced-settings.tsx     ← edytor system promptu
  offer-copy.tsx            ← Kopiowanie ofert
  offer-disable.tsx         ← Wyłączanie ofert
  offer-cleanup.tsx         ← Analiza / zarządzanie zdjęciami
  offer-description-edit.tsx ← Edycja opisów
  description-visual-editor.tsx ← edytor opisu „jak na Allegro"
  description-preview.tsx   ← podgląd opisu w układzie Allegro
  offer-duplicates.tsx      ← Duplikaty ofert
  offer-blocks.tsx          ← Dodatkowe akapity (biblioteka, kreator, zastosowania)
  block-editor.tsx          ← edytor bloku z podglądem na żywo
  thumbnail-fix.tsx         ← Poprawa miniatur (skan, ocena modelem, poprawki A/B/C, raport)
  thumbnail-fix-parts.tsx   ← widok poprawki: obecna → nowa miniatura, kolejność, kontrola jakości
  ean-photos.tsx            ← Zmiana zdjęć po EAN (indeks ofert ze wszystkich kont)
  ean-search-panel.tsx      ← Zmiana zdjęć po EAN — wyszukiwanie po ofercie/linku i po linii
  ean-photo-editor.tsx      ← Zmiana zdjęć po EAN — krok 3: nowe zdjęcia, białe tło, tryby, podgląd „przed → po”, publikacja
  ean-photo-history.tsx     ← Zmiana zdjęć po EAN — krok 4: historia operacji i „Cofnij”
  dup-watch.tsx             ← panel 06 „Nowe duble” + cykliczny krok z otwartej karty (licznik w menu)
  dup-audit-panel.tsx       ← panel 06 „Duble na wszystkich kontach” (raport z indeksu, daty utworzenia, CSV)
  republish-offers.tsx      ← Oferty z wznawianiem (wyszukiwanie, dosprawdzanie w tle, tabela z filtrem kont)
  settings-provider.tsx     ← kontekst ustawień (model, klucz API, konta Allegro)
  settings-dialog.tsx       ← okno Ustawień (koło zębate)
  account-bar.tsx, header-actions.tsx, app-header.tsx
  theme-provider.tsx, theme-toggle.tsx

scripts/
  measure-vision-tokens.mjs ← pomiar wymiarów zdjęć i tokenów analizy (uruchamiany ręcznie)
  dedup-audit-recheck.mjs   ← korekta starych wpisów dziennika Duplikatów (NIEuruchomiony)
  thumbnails/build-fixtures.js ← budowa zestawu testowego zdjęć (lokalny Chrome)
  thumbnails/ui-mock.js     ← atrapa Allegro z prawdziwymi zdjęciami do testu zakładki 08
  thumbnails/measure-models.js ← pomiar modeli klasyfikacji (płatny, za zgodą)
  thumbnails/compare-engines/ ← porównanie silników wymiany tła w Chrome z WebGPU (README w katalogu)
  copy-onnxruntime.mjs      ← prebuild/predev: kopiuje silnik onnxruntime-web do public/ort/<wersja>/
  perf/                     ← pomiary wydajności (Playwright, atrapa Allegro)

tests/
  description-logic.test.js ← 158 testów: HTML Allegro, ochrona wariantów, szablon, diff, importy, modele (temperature/myślenie)
  dedup-logic.test.js       ← 186 testów: EAN, podobieństwo tytułów, zestawy, warianty
  content-blocks.test.js    ← 131 testów: fingerprint sekcji, kaskada wycofywania, cykl życia
  image-cost.test.js        ← 72 testy: model kosztu analizy zdjęć
  image-dimensions.test.js  ← 19 testów: wymiary z nagłówka pliku
  image-ruleset.test.js     ← 120 testów: ruleset v3 i parser odpowiedzi modelu
  image-infographic.test.js ← 115 testów: tryb „tylko infografiki” + zakaz NIVEA
  image-restore-plan.test.js ← 30 testów: plan przywracania zdjęć
  catalog-locked-images.test.js ← 10 testów: zdjęcia z karty produktu w galerii (04)
  allegro-thumbnail.test.js ← 14 testów: wariant s80 miniatur
  thumbnail-logic.test.js   ← 308 testów: heurystyki na 59 zdjęciach, pHash, kontrakt, werdykt, fale, etapowanie oceny
  thumbnail-fix.test.js     ← 176 testów: maski, kompozycja, kontrola jakości, ścieżki A/B/C, model
  dedup-end.test.js         ← 35 scenariuszy ścieżki zamykania ofert (atrapa API Allegro)
  blocks-gallery.test.js    ← 9 scenariuszy sprzątania galerii przy wycofaniu bloku (atrapa)
  infographic-analysis.test.js ← 23 scenariusze trybu infografik i cache ocen per zdjęcie (atrapa API Anthropic)
  analyze-exclusion.test.js ← 4 scenariusze zakazu NIVEA na prawdziwej trasie
  cleanup-remove.test.js    ← 40 scenariuszy usuwania i przywracania zdjęć
  speedup.test.js           ← 7 scenariuszy ścieżek równoległych (polecenia >1000 ofert, opisy, kopie opisów per oferta, galerie)
  storage-cache.test.js     ← 9 scenariuszy pamięci odczytu kont i klucza Anthropic (atrapa Upstash REST liczy polecenia)
  thumbnail-publish.test.js ← 31 testów publikacji poprawek miniatur (co wolno opublikować, galeria do wysłania)
  thumbnail-routes.test.js  ← 39 scenariuszy tras „Poprawy miniatur” (atrapy Allegro i Anthropic, karta produktu)
  optimize-route.test.js    ← 10 scenariuszy trasy optymalizacji tytułów (limity wejścia, strażnik 75 znaków, Haiku 5.5)
  dedup-regression.test.js  ← regresja wyników Duplikatów (migawka)
  ean-index.test.js         ← 73 testy: rekord oferty, odcisk galerii, porównanie z listą, zdarzenia, GTIN
  ean-index-sync.test.js    ← 16 scenariuszy synchronizacji indeksu EAN, tras, crona, zapisu hurtowego (atrapa Allegro)
  ean-search.test.js        ← 60 testów: numer/link oferty, dopasowania, linia, grupy, filtry
  ean-index-search.test.js  ← 14 scenariuszy wyszukiwania na 2 kontach (atrapa Allegro z właścicielem oferty)
  ean-photo-plan.test.js    ← 117 testów: 4 tryby zmiany galerii, różnica „przed → po”, limit, karta produktu, bramka EAN
  ean-photo-prepare.test.js ← 10 scenariuszy odczytu przed podglądem (karta blokuje zdjęcia, 403 katalogu, limity, zero zapisów)
  ean-photo-publish.test.js ← 63 testy: weryfikacja galerii po pliku, adresy na koncie, pary do opisu, odcisk pól, ocena cofnięcia, liczniki
  ean-photo-apply.test.js   ← 18 scenariuszy publikacji i cofania na 2 kontach (wgranie, kolejność, opis, galeria zmieniona, historia)
  fixtures/thumbnails/      ← 59 zdjęć testowych (piksele s80 + manifest z etykietami)
  helpers/                  ← atrapa API Allegro + izolowane środowisko serwera
  tsconfig.json, tsconfig.server.json ← dwie kompilacje: czysta logika / warstwa serwerowa
ANALIZA-ZASMIECONE.md       ← audyt analizy zdjęć (ruleset v3, plan etapów)
ANALIZA-DUPLIKATY.md        ← audyt Duplikatów ofert z 16.09
docs/dedup/                 ← kontekst, decyzje i postęp funkcji „Duplikaty ofert"
docs/blocks/                ← kontekst, decyzje i postęp funkcji „Dodatkowe akapity"
docs/THUMBNAIL_FIX.md       ← „Poprawa miniatur”: zasady Allegro, pipeline, pomiary, plan etapów
docs/THUMBNAIL_FIX_ZLECENIE.md ← oryginalne zlecenie „Poprawy miniatur” (etapy 0–5)
```

## Testy

Logika jest pokryta **2102 testami w 39 plikach + testem regresji Duplikatów, bez żadnego
frameworka** (czysty Node) — to najtańszy sposób sprawdzenia rdzenia po zmianie.

```bash
npm test
```

`npm test` (`scripts/run-tests.mjs`) robi obie kompilacje i uruchamia każdy plik osobno; lista plików
jest TYLKO tam — nowy plik testów dopisz w tym skrypcie (`npm test -- --pure` / `-- --server` = jedna grupa).
Poniżej te same polecenia ręcznie.

Czysta logika (1788 testów):

```bash
npx tsc -p tests/tsconfig.json && node tests/description-logic.test.js && node tests/dedup-logic.test.js && node tests/content-blocks.test.js && node tests/image-cost.test.js && node tests/image-dimensions.test.js && node tests/image-ruleset.test.js && node tests/image-infographic.test.js && node tests/image-restore-plan.test.js && node tests/catalog-locked-images.test.js && node tests/allegro-thumbnail.test.js && node tests/thumbnail-logic.test.js && node tests/thumbnail-fix.test.js && node tests/changelog.test.js && node tests/ean-index.test.js && node tests/ean-search.test.js && node tests/ean-photo-plan.test.js && node tests/ean-photo-publish.test.js && node tests/thumbnail-publish.test.js && node tests/export-cleanup.test.js && node tests/write-reports.test.js && node tests/publication-outcome.test.js && node tests/republish-offers.test.js && node tests/dup-audit.test.js && node tests/dup-watch.test.js
```

Warstwa serwerowa przeciwko atrapom API Allegro i Anthropic (314 scenariuszy + regresja):

```bash
npx tsc -p tests/tsconfig.server.json && node tests/dedup-end.test.js && node tests/blocks-gallery.test.js && node tests/blocks-apply.test.js && node tests/infographic-analysis.test.js && node tests/analyze-exclusion.test.js && node tests/cleanup-remove.test.js && node tests/thumbnail-routes.test.js && node tests/optimize-route.test.js && node tests/dedup-regression.test.js && node tests/ean-index-sync.test.js && node tests/ean-index-search.test.js && node tests/ean-photo-prepare.test.js && node tests/ean-photo-apply.test.js && node tests/speedup.test.js && node tests/storage-cache.test.js && node tests/descriptions-write.test.js && node tests/title-save.test.js && node tests/stock-restore.test.js && node tests/copy-offers.test.js && node tests/auth-login.test.js && node tests/republish-search.test.js && node tests/dup-audit-routes.test.js && node tests/dedup-fetch.test.js && node tests/dup-watch-routes.test.js
```

Przed wdrożeniem uruchom dodatkowo `npx tsc --noEmit`, `npx next lint` i `npm run build`.

> `tests/tsconfig.json` ma **jawną listę `files:`** — nowy czysty moduł logiki trzeba tam dopisać,
> inaczej testy go nie zobaczą.

## Rozwiązywanie problemów

| Komunikat / problem | Przyczyna i rozwiązanie |
| --- | --- |
| „Brak klucza API…" | Wpisz klucz w **Ustawieniach** (ikona koła zębatego) albo ustaw `ANTHROPIC_API_KEY` w `.env.local` (po zmianie w pliku zrestartuj serwer). |
| „Nieprawidłowy klucz API (401)" | Zły lub nieaktywny klucz Anthropic. |
| „Nie znaleziono modelu (404)" | Błędne `id` modelu w `config/models.ts`. |
| „Przekroczono limit zapytań (429)" | Zbyt wiele zapytań — aplikacja sama ponawia; spróbuj ponownie za chwilę. |
| „Integracja Allegro nie jest skonfigurowana" | Uzupełnij `ALLEGRO_CLIENT_ID`, `ALLEGRO_CLIENT_SECRET`, `ALLEGRO_REDIRECT_URI`. |
| Błąd po powrocie z logowania Allegro | Sprawdź, czy `Redirect URI` w panelu Allegro jest **identyczny** z `ALLEGRO_REDIRECT_URI`. |
| „Sesja Allegro wygasła…" | Połącz konto ponownie (przycisk „Połącz z Allegro"). |
| Zmiana tytułu „w toku" | Edycja na Allegro jest asynchroniczna — odśwież ofertę za chwilę. |

---

Po zmianie wartości w `.env.local` **zrestartuj** serwer deweloperski (`npm run dev`).
