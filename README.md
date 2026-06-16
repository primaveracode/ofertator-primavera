# Ofertator Primavera

Aplikacja webowa do **optymalizacji tytułów ofert Allegro pod kątem SEO** z wykorzystaniem **Anthropic API (Claude)**.

Wklejasz listę ofert (`ID <TAB> tytuł`), aplikacja generuje dla każdej najlepszy możliwy tytuł zgodny z aktualnymi zasadami SEO Allegro, pokazuje porównanie „przed/po", pozwala poprawić wynik ręcznie i — opcjonalnie, po połączeniu z kontem Allegro — zapisać nowy tytuł bezpośrednio w ofercie.

---

## Spis treści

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
- [Rozbudowa o opisy ofert](#rozbudowa-o-opisy-ofert)
- [Rozwiązywanie problemów](#rozwiązywanie-problemów)

---

## Wymagania

- **Node.js 18.18+** (zalecane 20 lub 22) oraz **npm**.
- Klucz **Anthropic API** (`ANTHROPIC_API_KEY`) — wymagany.
- (Opcjonalnie) własna aplikacja w panelu **Allegro Developer** — tylko jeśli chcesz zapisywać tytuły bezpośrednio na Allegro.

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

Alternatywnie możesz wpisać klucz bezpośrednio w aplikacji: kliknij **⚙️ Ustawienia** (prawy górny róg), wklej klucz i zapisz. Taki klucz jest przechowywany po stronie serwera (`.data/settings.json`, poza repozytorium) i ma **pierwszeństwo** przed `ANTHROPIC_API_KEY` z `.env.local`. W oknie Ustawień zmienisz też domyślny model.

## Konfiguracja Allegro (opcjonalna)

Integracja Allegro jest potrzebna **tylko** do zapisywania tytułów bezpośrednio w ofertach. Bez niej możesz w pełni korzystać z optymalizacji, edycji, eksportu CSV i kopiowania.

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

Po skonfigurowaniu otwórz **⚙️ Ustawienia** w aplikacji i kliknij **„Zaloguj do Allegro"** — zostaniesz przekierowany na ekran zgody Allegro, a po akceptacji wrócisz jako połączony.

**Wiele kont:** możesz zalogować kilka kont Allegro. W Ustawieniach wybierasz, które konto jest **aktywne** — cała aplikacja (odczyt i zapis ofert) działa na aktywnym koncie. Konta możesz nazywać i usuwać. Aby dodać *inne* konto, najpierw wyloguj się z Allegro w przeglądarce (lub użyj okna prywatnego), bo inaczej Allegro zaloguje ponownie to samo konto. Konta i tokeny są trzymane po stronie serwera (`.data/allegro-accounts.json`).

## Jak używać

1. **Wklej oferty** do dużego pola tekstowego — każdy wiersz w formacie `ID <TAB> tytuł`. Możesz wkleić wiele wierszy naraz, również prosto z Excela/Arkuszy Google (kolumny rozdzielone tabulatorem).
   ```
   18467972677	JESSUP Makeup Tool Kit Mua Blushing zestaw pędzli do makijażu T292 15szt
   18467972783	SOLVERX Sensitive Skin for Women krem do twarzy skóra wrażliwa 50ml
   ```
2. **Wybierz model** Anthropic (domyślnie Claude Sonnet — dobry stosunek jakości do kosztu). Model i klucz API ustawisz też w oknie **⚙️ Ustawienia**.
3. Kliknij **„Optymalizuj tytuły"**. Oferty przetwarzane są równolegle (limit współbieżności: 5), z automatycznym ponawianiem przy chwilowych błędach.
4. W **tabeli wyników** zobaczysz: ID, tytuł stary, tytuł nowy (edytowalny w miejscu), licznik znaków (kolorowany; ostrzeżenie powyżej 75) i status. Pojedynczą ofertę możesz ponowić ikoną odświeżenia.
5. **Eksportuj** wyniki do CSV lub **skopiuj** nowe tytuły do schowka (format `ID <TAB> tytuł`).
6. (Opcjonalnie) Po zalogowaniu konta Allegro w **⚙️ Ustawieniach** zaznacz oferty i kliknij **„Zapisz na Allegro"** — pojawi się **okno potwierdzenia** z liczbą ofert i nazwą aktywnego konta. Zapis następuje dopiero po potwierdzeniu (nigdy automatycznie).

## Edycja listy modeli

Lista modeli jest w jednym, łatwym do edycji pliku:

**`config/models.ts`**

```ts
export const STATIC_MODELS: ModelOption[] = [
  { id: "claude-opus-4-8", label: "Claude Opus 4.8" },
  { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5" },
  { id: "claude-fable-5", label: "Claude Fable 5" },
];

export const DEFAULT_MODEL_ID = "claude-sonnet-4-6";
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
6. **Deploy.** Wejdź na adres aplikacji, podaj hasło, a w ⚙️ Ustawieniach zaloguj konta Allegro (klucz API możesz podać zmienną lub w Ustawieniach).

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

```
config/models.ts        ← edytowalna lista modeli { id, label }
lib/
  anthropic.ts          ← klient Anthropic (server-only): /v1/messages, /v1/models, retry
  allegro.ts            ← klient Allegro (server-only): OAuth + REST + operacje async
  token-store.ts        ← konta/tokeny Allegro (wiele kont) po stronie serwera
  settings-store.ts     ← klucz API zapisany po stronie serwera
  storage.ts            ← magazyn JSON: Upstash Redis (hosting) lub pliki .data/
  prompt.ts             ← domyślny system prompt (zasady SEO)
  parse.ts              ← parsowanie "ID <TAB> tytuł" (też z Excela)
  title.ts              ← liczenie znaków + walidacja (limit 75)
  csv.ts                ← eksport CSV (separator ; + BOM, pod polski Excel)
  concurrency.ts        ← pula współbieżności (limit 5)
  utils.ts              ← cn() dla shadcn/ui
types/index.ts          ← współdzielone typy
app/
  layout.tsx, page.tsx, globals.css
  api/
    models/route.ts             ← GET: statyczne + dynamiczne modele
    optimize/route.ts           ← POST: optymalizacja 1 tytułu
    allegro/auth/route.ts       ← start OAuth (redirect na zgodę)
    allegro/callback/route.ts   ← wymiana code → token
    allegro/status/route.ts     ← stan połączenia
    allegro/disconnect/route.ts ← rozłączenie
    allegro/offer/[offerId]/route.ts ← GET tytułu oferty
    allegro/save/route.ts       ← PATCH tytułu + śledzenie operacji
    allegro/accounts/route.ts   ← akcje na kontach (wybór/nazwa/usunięcie)
    settings/anthropic-key/route.ts ← zapis/odczyt/usuwanie klucza API
components/
  ui/…                  ← komponenty shadcn/ui
  title-optimizer.tsx   ← główny komponent (orkiestracja)
  results-table.tsx     ← tabela wyników + licznik znaków
  advanced-settings.tsx ← edytor system promptu
  settings-provider.tsx ← kontekst ustawień (model, klucz API, konta Allegro)
  settings-dialog.tsx   ← okno ⚙️ Ustawienia (klucz, model, logowanie Allegro)
  header-actions.tsx    ← nagłówek: aktywne konto + Ustawienia + motyw
  theme-provider.tsx, theme-toggle.tsx, app-header.tsx
middleware.ts           ← bramka dostępu (wspólne hasło + strona /login)
app/login/page.tsx      ← stylowana strona logowania
Dockerfile              ← obraz produkcyjny (wariant z własnym serwerem)
```

## Rozbudowa o opisy ofert

Projekt jest celowo przygotowany pod analogiczną optymalizację **opisów**:

1. Dodaj `lib/prompt-description.ts` z osobnym system promptem dla opisów.
2. Dodaj route `app/api/optimize-description/route.ts` (analogicznie do `optimize`), korzystając z tego samego `lib/anthropic.ts`.
3. Dodaj zakładkę/sekcję w UI obok optymalizacji tytułów (logika współbieżności, tabela, eksport są już wspólne i gotowe do ponownego użycia).

## Rozwiązywanie problemów

| Komunikat / problem | Przyczyna i rozwiązanie |
| --- | --- |
| „Brak klucza API…" | Wpisz klucz w **⚙️ Ustawieniach** albo ustaw `ANTHROPIC_API_KEY` w `.env.local` (po zmianie w pliku zrestartuj serwer). |
| „Nieprawidłowy klucz API (401)" | Zły lub nieaktywny klucz Anthropic. |
| „Nie znaleziono modelu (404)" | Błędne `id` modelu w `config/models.ts`. |
| „Przekroczono limit zapytań (429)" | Zbyt wiele zapytań — aplikacja sama ponawia; spróbuj ponownie za chwilę. |
| „Integracja Allegro nie jest skonfigurowana" | Uzupełnij `ALLEGRO_CLIENT_ID`, `ALLEGRO_CLIENT_SECRET`, `ALLEGRO_REDIRECT_URI`. |
| Błąd po powrocie z logowania Allegro | Sprawdź, czy `Redirect URI` w panelu Allegro jest **identyczny** z `ALLEGRO_REDIRECT_URI`. |
| „Sesja Allegro wygasła…" | Połącz konto ponownie (przycisk „Połącz z Allegro"). |
| Zmiana tytułu „w toku" | Edycja na Allegro jest asynchroniczna — odśwież ofertę za chwilę. |

---

Po zmianie wartości w `.env.local` **zrestartuj** serwer deweloperski (`npm run dev`).
