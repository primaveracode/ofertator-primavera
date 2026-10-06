# Poprawa miniatur — dokumentacja funkcji

> **Stan 2026-10-06: ETAP 1 (wykrywanie) ZROBIONY i WDROŻONY** (`892c0e5` = `dpl_7TLUGvt2TxvGVNuTDpoetEyR7HXZ`).
> Zakładka 08 „Poprawa miniatur” skanuje konta, liczy piksele w przeglądarce, ocenia galerie
> modelem (po dialogu kosztu) i pokazuje raport. Niczego nie zapisuje w Allegro.
> Wyniki etapu 1: sekcja 10. Decyzje użytkownika: sekcja 8.
> Następny krok: skan jednego konta sklepu w zakładce 08 → etap 2.

Spis treści: 1. Zasady Allegro · 2. Konta i API w ofertatorze · 3. Co da się wykorzystać ·
4. Oferta wzorcowa 18982111806 · 5. Usuwanie tła — opcje · 6. Proponowany pipeline i koszty ·
7. Ryzyka i pułapki · 8. Decyzje · 9. Plan Etapu 1 · **10. Etap 1 — wykonanie i wyniki**

---

## 1. Zasady Allegro dla miniaturki (źródła oficjalne, przeczytane 2026-10-06)

Wartości maszynowe są w `config/allegro-image-rules.json` (sekcja `allegro`). Poniżej streszczenie
z odnośnikami; treść stron przeczytana w całości w przeglądarce, nie z indeksu wyszukiwarki.

| Źródło | Adres |
|---|---|
| Pomoc Allegro — miniaturki | [help.allegro.com …D7aze0AkDh7](https://help.allegro.com/pl/sell/a/czym-sa-miniaturki-i-jak-je-stosowac-zgodnie-z-naszymi-zasadami-D7aze0AkDh7) |
| Pomoc Allegro — Erotyka (od 14.04.2025) | [help.allegro.com/pl/selling-rules-in-erotica-category](https://help.allegro.com/pl/selling-rules-in-erotica-category) |
| Pomoc Allegro — oznaczanie zdjęć AI | [help.allegro.com …E7DG3Ze8qhR](https://help.allegro.com/en/sell/a/labeling-ai-generated-or-modified-photos-frequently-asked-questions-E7DG3Ze8qhR) |
| developer.allegro.pl — AI Act w API (29.07.2026) | [news …m0DRDBALPC0](https://developer.allegro.pl/news/oznaczanie-zdjec-ai-ai-act-wdrozylismy-obsluge-pola-images-w-aicocreatedcontent-oraz-zmiany-w-post-sale-images-m0DRDBALPC0) |
| developer.allegro.pl — oferta produktu, katalog | [tutorial …D7Kj9gw4xFA](https://developer.allegro.pl/tutorials/jak-jednym-requestem-wystawic-oferte-powiazana-z-produktem-D7Kj9gw4xFA) |

⚠️ Załącznik nr 2 do Regulaminu (`allegro.pl/regulamin/zalacznik/2`) **nie wczytał się** (pusta
strona w przeglądarce, 403 dla klientów automatycznych — ten sam problem co 21.09). Strona pomocy
o miniaturkach jest dokładniejsza i to ona jest podstawą konfiguracji.

### 1.1 Miniaturka (wszystkie kategorie poza wyjątkami)

- **Miniatura = pierwsze zdjęcie oferty** (`images[0]`).
- **Tło białe RGB 255.255.255** — reguła ogólna, odcienie bieli niedopuszczalne. Białe
  i przezroczyste przedmioty **nie są** zwolnione z tej reguły.
- Jasnoszare jednolite tło (HSV V ≥ 0,8) dopuszczone **wyłącznie** w wybranych kategoriach mody,
  odzieży dziecięcej i turystyki (lista w konfiguracji). **Uroda nie ma żadnego wyjątku.**
  > ⚠️ Narzędzie WebFetch streściło tę stronę odwrotnie („białe tło obowiązkowe tylko w modzie”).
  > Pełny tekst rozstrzyga: lista kategorii stoi pod nagłówkiem o WYJĄTKACH od białego tła.
- Zakazane: teksty i piktogramy dodane na zdjęcie, ikony i strzałki, logotypy w tle (logo na samym
  produkcie lub opakowaniu jest w porządku), logo/nazwa sklepu, znak wodny, ramki i ozdobniki,
  informacje o promocjach i wysyłce, powtórzone ujęcia sugerujące więcej sztuk.
- Dozwolone: oryginalne opakowanie razem z produktem, **modele razem z produktem**, kilka ujęć
  tego samego produktu, zestaw (wszystkie elementy), gratis, przedmiot pomocniczy oraz
  **graficzne określenie koloru, smaku lub zapachu**, gdy zdjęcie tej cechy nie oddaje (ważne dla
  kosmetyków kolorowych — patrz 7.6).
- **Allegro NIE określa wypełnienia kadru ani proporcji miniaturki.** Wartość docelowa jest
  ustawieniem ofertatora → decyzja P-5.
- Skutki niezgodności: sankcje z Regulaminu, ostrzeżenie blokuje status Super Sprzedawcy,
  **sortowanie po trafności uwzględnia reguły miniatur**.

### 1.2 Kategoria Erotyka (sklep ją ma: Satisfyer, DORCEL)

Zasady ostrzejsze niż ogólne: tylko sam produkt w całości na białym tle, **jedno ujęcie**,
neutralnie (nie w użyciu), **zakaz ludzi i części ciała, w tym rąk** (wyjątki: produkt imitujący
ciało; bielizna bez póz erotycznych), opakowanie tylko bez treści erotycznych. Wynik klasyfikacji
`model` czy `swatch` jest tu zawsze błędem, a kolaż kilku ujęć też.

### 1.3 Parametry techniczne

| | Wartość | Uwagi |
|---|---|---|
| Dłuższy bok | **≥ 400 px** | ⚠️ UI podmiany zdjęcia sprawdza ≥ 500 px (`components/offer-cleanup.tsx`) — starsza zasada, ostrzejsza, nieszkodliwa |
| Rozdzielczość | ≤ 26 Mpx, wyświetlane do 2560×2560 | większe Allegro przeskaluje |
| Zdjęć w ofercie | 1–16 | **16 łącznie ze zdjęciami z karty produktu** |
| Upload | `POST /sale/images` na `upload.allegro.pl` | JPEG / PNG / WebP |

### 1.4 AI Act — oznaczanie zdjęć (od 02.08.2026)

- Obowiązek dotyczy obrazów wygenerowanych lub istotnie zmienionych przez AI, które mogą uchodzić
  za autentyczne (deepfake). Allegro podaje przykład **„prawdziwy produkt z tłem wygenerowanym
  przez AI”**.
- API: `POST /sale/images?isAiCoCreated=true|false`. **Brak parametru = bez oznaczenia.**
  Oznaczenie ustala się tylko przy pierwszym uploadzie i nie da się go potem zmienić.
- Zdjęcie już istniejące w bazie Allegro (np. z katalogu) zachowuje pierwotne oznaczenie.
- Ocena należy do sprzedawcy → **decyzja P-3**. Nasz przypadek to jednolite białe tło
  (`#FFFFFF`), nie scena wygenerowana przez model. Piksele produktu zostają nietknięte, a AI wyznacza
  tylko maskę. Moim zdaniem to nie deepfake, ale to ocena prawna, nie techniczna.

### 1.5 Katalog produktów (ścieżka C)

- Wyszukiwanie po EAN: `GET /sale/products?phrase={EAN}&mode=GTIN&language=pl-PL`, szczegóły:
  `GET /sale/products/{id}` (zdjęcia, parametry, GTIN).
- Zdjęcia z katalogu **można użyć w tablicy `images` oferty** — poradnik wprost opisuje zdjęcia
  „zwracane w GET /sale/products” jako już istniejące w bazie Allegro.
- Dodatkowy limit zapytań na użytkownika (leaky bucket, 429). Dokładnej liczby dokumentacja nie podaje.
- Jeden EAN może wskazywać kilka produktów — trzeba wybrać właściwy (patrz 7.7).

---

## 2. Jak ofertator obsługuje konta i API Allegro (stan kodu 2026-10-06)

### 2.1 Konta i tokeny

- Jeden dokument `allegro-accounts` = `{accounts[], activeId}` w `lib/token-store.ts`, zapisy pod
  `withLock`. Magazyn: Upstash Redis (prefiks `ofertator:`) albo `.data/` lokalnie (`lib/storage.ts`).
- Odświeżanie: `refreshActiveTokens` pod blokadą per konto, margines 60 s; dla konkretnego konta
  `getValidTokenForAccount` (`lib/allegro.ts:663`). Rotacja refresh tokenu jest bezpieczna
  (lekcja `invalid_grant`).
- **`activeId` jest jeden i globalny** (wspólny dla wszystkich użytkowników aplikacji). Skan
  „wszystkich zalogowanych kont” musi więc wysyłać jawne `accountId` dla każdego konta. Trasy
  `/api/cleanup/*` już przyjmują `accountId`, z `activeId` jako wartością zapasową.
- **Scope'y OAuth nie są ustawiane w kodzie** — są w panelu Allegro Developer. Dokumentacja repo zna
  `sale:offers:read/write` (+ opcjonalnie `profile:read`). Czy obejmują `GET /sale/products`, rozstrzygnie
  pierwsze wywołanie: 403 oznacza brak uprawnienia, a wtedy zmiana w panelu i ponowne zalogowanie kont.
- Klient HTTP dla nowej funkcji: `allegroFetchForAccount` / `allegroFetchByToken`
  (`no-store`, 429 z `Retry-After`, 5xx ponawiane tylko dla GET). Nie wolno tworzyć drugiego
  klienta (zasada domu nr 3).

### 2.2 Endpointy już używane

| Endpoint | Gdzie | Przydatność dla miniatur |
|---|---|---|
| `GET /sale/offers` (lista, filtr statusu, stronicowanie) | `listOffersForAccount` `lib/allegro.ts:2523` | **zwraca `primaryImage.url`, czyli miniaturę** → wstępne sito bez osobnego GET na ofertę |
| `GET /sale/product-offers/{id}` | `getOfferImages` `:1699` i inne | pełna galeria + `catalogImages` + zdjęcia z opisu. ⚠️ nie zwraca EAN ani kategorii — trzeba nowej funkcji albo rozszerzenia (addytywnie) |
| `PATCH /sale/product-offers/{id}` `{images}` | `patchOfferImages` `:1956` | zapis samej listy zdjęć — **reszta oferty nietknięta z definicji** (PATCH zawiera tylko `images`) |
| `POST /sale/images` binarnie na `upload.allegro.pl` | `uploadOfferImageBinary` `:2165` | upload nowej miniatury |
| `POST /sale/images` z `{url}` na domenie API | `uploadImageByToken` `:741` | ponowne wgranie spod adresu (przywracanie) |
| `/sale/products` | — | **nieużywany nigdzie** — ścieżka C to pierwsze użycie |
| `/sale/categories` | — | nieużywany. Będzie potrzebny do rozpoznania kategorii Erotyka (7.4) |

---

## 3. Co już istnieje i da się wykorzystać

| Element | Stan | Wykorzystanie |
|---|---|---|
| **Kopie zdjęć** `lib/image-backup-store.ts` (`image-backup.{konto}.{oferta}`, 10 kopii / 180 dni, `before-restore`) | ✅ działa (na produkcji od 30.09) | kopia przed każdą zmianą + „cofnij”. ⚠️ **trzyma tylko adresy URL, nie bajty** (7.3) |
| `lib/image-restore-plan.ts` + `/api/cleanup/backups` (dryRun, dialog, `before-restore`) | ✅ | wzorzec „cofnij” dla jednej oferty; tryb `exact` przywraca dokładną kolejność |
| `patchOfferImages` z odczytem potwierdzającym | ✅, ale… | 🔴 **potwierdza ZBIÓR adresów, nie kolejność** — przy zmianie samej kolejności zbiór jest zawsze ten sam, więc pierwszy odczyt „potwierdzi” zapis, zanim Allegro go zastosuje (7.1) |
| `replaceOfferImage` z `expectedUrl` (409 `stale_position`), zgoda na miniaturę | ✅ | wzorzec ochrony przed nieaktualną pozycją |
| Analiza zdjęć przez Claude (`lib/image-analysis.ts`, `lib/image-infographic.ts`) | ✅ | wzorce: zdjęcia jako URL (Anthropic pobiera sam), warianty `/s512/` (`resizedAllegroImageUrl`), cała oferta jednym wywołaniem, kontrakt odpowiedzi z unieważnieniem przy złej liczbie, telemetria `usage`, biała lista modeli, bramka kosztu w UI |
| Kryterium `MAIN_NOT_WHITE_BG` w pełnym rulesecie (`lib/image-ruleset.ts:159`) | ✅, ale tylko w trybie pełnym | prompt i typy do inspiracji. Tryb infografik (domyślny) tła nie ocenia |
| Zakaz NIVEA (`lib/analysis-exclusions.ts`) | ✅ stała zasada domu nr 11 | **każda nowa ścieżka analizy zdjęć musi przez niego przejść** (P-2) |
| `lib/image-dimensions.ts` (wymiary z nagłówka) | ✅ | ⚠️ nie czyta kanału alfa (typ koloru PNG, flaga VP8X) — do dopisania |
| `lib/image-cost.ts` (koszt z wymiarów, warstwy modeli) | ✅ | szacunek w dialogu kosztu |
| `lib/allegro-thumbnail.ts` (wariant `s80`) | ✅ | podglądy w raporcie; do analizy pikseli `s360` |
| Silniki wsadowe po stronie klienta (paczki, `AbortController`, ponowienia) | ✅ w 7 zakładkach | wzorzec skanu i publikacji (najbliższy: Duplikaty — 200 ofert/porcja, stan sesji) |
| `lib/session-state.ts` | ✅ | skan trwa po przełączeniu zakładki |
| **Perceptual hash** | ❌ **nie istnieje** | Duplikaty grupują wyłącznie po EAN. pHash był tylko propozycją w `ANALIZA-ZASMIECONE.md` → do napisania od zera (czysty moduł + testy) |
| **Kolejka jobów / worker** | ❌ **nie istnieje** | po stronie serwera brak kolejki, crona i workera. `block-jobs` to tylko raporty. W przeglądarce brak Web Workerów |
| Biblioteki graficzne (`sharp`, `canvas`, `onnxruntime`…) | ❌ brak w `package.json` | jedyny canvas to skrypt wydajności |

Dodatkowo, poza zakresem: `/api/cleanup/images` po cichu ucina listę do 20 ofert (`.slice`), co łamie
zasadę domu nr 5. Dziś jest to nieszkodliwe, bo klient wysyła paczki po 20.

---

## 4. Oferta wzorcowa 18982111806 — co widać publicznie

Strona oferty otwarta we wbudowanej przeglądarce (tylko odczyt; nic nie klikane). Kategoria
**Uroda › Makijaż › Usta › Konturówki**, oferta powiązana z kartą produktu
(`afc0a7c0-d7de-4b9c-b0c6-ad1716804df9`), EAN 4059729585226. Galeria: 6 zdjęć, każde 1000×1000 JPEG.
Pomiar tła w przeglądarce (canvas 256 px, pas krawędzi 4%):

| Poz. (wg danych strony) | Treść | Czysta biel (255) w pasie | „Prawie biel” ≥ 245 | Średni kolor pasa | Wstępna ocena |
|---|---|---|---|---|---|
| 1 | konturówka, sam produkt | **96,0%** | 97,5% | 252,251,251 | **packshot na białym — zgodny** |
| 2 | pomalowane usta (zbliżenie) | 0% | 0% | 227,180,158 | `swatch` |
| 3 | 5 konturówek, różne odcienie, różowe tło | 0% | 0% | 241,215,230 | `lifestyle`, inne produkty niż w ofercie |
| 4 | konturówka, sam produkt | **0%** | **96,6%** | 245,244,244 | **packshot na JASNOSZARYM** — dla oka białe, dla reguły RGB 255 nie |
| 5 | modelka, twarz | 59,0% | 64,1% | 236,219,210 | `model` |
| 6 | dwie konturówki, różowy gradient | 0% | 0% | 245,218,229 | `lifestyle` |

🔴 **Rozbieżność z opisem zadania.** Dane strukturalne strony (JSON-LD `Product.image`) i kolejność
galerii pokazują dziś **konturówkę na pierwszym miejscu**, a usta na drugim. To jest jednak widok
„produktu” (`/produkt/…?offerId=`), więc jego kolejność nie musi być kolejnością tablicy `images`
oferty. Rozstrzygnie dopiero odczyt z API w Etapie 1 (pytanie P-8).
- Jeśli w API usta są na pozycji 1 → oferta to **ZŁA_KOLEJNOŚĆ** i wystarczy ścieżka A
  (zdjęcie 1 z danych strony na pierwsze miejsce). Niczego nie trzeba przetwarzać ani wgrywać.
- Zdjęcie 4 to gotowy przypadek testowy dla ścieżki B: jednolite tło (245,244,244) da się zamienić
  na biel bez modelu AI (5.1).

Wniosek dla heurystyk: próg „czysta biel” nie może wynosić 100%, bo produkt dotyka krawędzi
(konturówka od góry do dołu). Z kolei „prawie biel” musi być osobną kategorią — inaczej zdjęcie 4
przejdzie jako zgodne.

---

## 5. Usuwanie tła — opcje (wstępne porównanie; wybór w Etapie 2 na zbiorze testowym)

| Opcja | Koszt | Jakość / ryzyko | Gdzie działa | Licencja |
|---|---|---|---|---|
| **5.1 Bez modelu: wypełnienie tła od krawędzi** (jednolite jasne/jasnoszare tło → `#FFFFFF`, tolerancja w konfiguracji) | **$0** | deterministyczne, piksele produktu nietknięte z definicji. Nie radzi sobie ze scenami, gradientami ani produktem białym przy krawędzi (kontrola jakości to wykryje) | przeglądarka (Web Worker) albo serwer | — |
| **5.2 BiRefNet (lite) w przeglądarce** (onnxruntime-web / transformers.js, WebGPU z zapasem WASM) | **$0** | czołówka modeli otwartych. Pierwsze pobranie modelu ok. **94 MB (fp16, 512 px) – 224 MB (1024 px)**, potem z cache przeglądarki. Czas na zdjęcie zależy od komputera (do zmierzenia) | przeglądarka (Web Worker) | **MIT** (kod i wagi) |
| 5.3 Photoroom Remove Background API | **$0,02/zdjęcie** (plan Basic). 10 wywołań produkcyjnych gratis, piaskownica 1000/mies. ze znakiem wodnym | bardzo dobra. Zdjęcia idą do zewnętrznej firmy (są publiczne). Nowy klucz API, który wpisujesz sam | serwer | komercyjna |
| 5.4 remove.bg API | od ok. **€0,14/zdjęcie** (PAYG), 50 podglądów/mies. w niskiej rozdzielczości | dobra. ⚠️ strona remove.bg zapowiada **przeniesienie usuwania tła do Leonardo.Ai od 01.12.2026** — ryzyko zmiany API | serwer | komercyjna — **odradzam** |
| 5.5 `@imgly/background-removal` | $0 | dobra | przeglądarka | ⚠️ **AGPL-3.0** — w zamkniętej aplikacji wymaga licencji komercyjnej — **odradzam** |
| 5.6 rembg (Python, U²-Net/ISNet/BiRefNet) | $0 | dobra | wymaga Pythona (na tej maszynie nie ma PIL, na Vercelu brak środowiska) | MIT. Co najwyżej narzędzie do porównań |
| Modele generatywne (inpainting, img2img, „AI enhance”) | — | **zakazane przez zadanie** — przerysowują produkt | — | — |

**Wstępna rekomendacja:** 5.1 dla jednolitych jasnych teł (przypadek z pozycji 4 — prawdopodobnie
najczęstszy u sprzedawcy perfumerii), 5.2 dla reszty, a 5.3 jako punkt odniesienia w porównaniu
(20+ zdjęć × $0,02 = ok. $0,50). Wszystko w przeglądarce, w Web Workerze — bez nowej
zależności serwerowej (`sharp` niepotrzebny), bez limitu rozmiaru funkcji Vercel i bez kosztów.
Serwer tylko wgrywa gotowy plik istniejącą ścieżką `uploadOfferImageBinary`.

---

## 6. Proponowany pipeline (do zatwierdzenia po Etapie 0)

```
[serwer] GET /sale/offers (ACTIVE, każde konto osobno, stronicowanie)
         → id, tytuł, kategoria, primaryImage.url                       0 $ (Allegro)
[przeglądarka, Web Worker] heurystyki miniatury (s360 → 256 px, canvas)
         białe ≥ próg → OK (koniec, bez dalszych żądań)                 0 $
         reszta ↓
[serwer] GET /sale/product-offers/{id} — pełna galeria (paczki)         0 $
[Web Worker] heurystyki każdego zdjęcia galerii + pHash
         jednoznaczne → werdykt; niejednoznaczne ↓
[serwer] Claude: cała galeria jednym wywołaniem, /s512/, JSON          $ (bramka kosztu, NIVEA, biała lista)
         cache wyników po pHash (tylko pola niezależne od tytułu — 7.5)
→ OK / ZŁA_KOLEJNOŚĆ / DO_OBRÓBKI / BRAK_PACKSHOTU  → raport z podglądami
```

Dostęp do pikseli w przeglądarce działa: `a.allegroimg.com` ma `Access-Control-Allow-Origin: *`,
a pomiar z sekcji 4 odczytał piksele z canvas bez „skażenia” (tainted canvas).

**Szacunek kosztu Claude** (wyliczenie, NIE pomiar). Obraz kosztuje ⌈w/28⌉×⌈h/28⌉ tokenów:
512 px → 361, 360 px → 169. Prompt ok. 800 tokenów — za krótki na prompt caching w Haiku.
Odpowiedź ok. 180 tokenów (zwięzły JSON z kodami literowymi). Wartości dla galerii 6 zdjęć,
**tylko dla ofert, które przeszły do etapu Claude**:

| Model | Stawki ($/MTok, wejście/wyjście) | 6 × 512 px | 6 × 360 px |
|---|---|---|---|
| Haiku 4.5 (`claude-haiku-4-5-20251001`) | 1 / 5 | ok. **$0,0039/ofertę** (≈ $0,65/1000 zdjęć) | ok. $0,0026/ofertę |
| Sonnet 5 (`claude-sonnet-5`) | 2 / 10 | ok. $0,0077/ofertę | ok. $0,0052/ofertę |

Wyjście kosztuje 5× więcej niż wejście, więc forma odpowiedzi (litery zamiast słów) ma znaczenie.
Haiku jest „najtańszym modelem” z zadania. W trybie infografik dawał jednak fałszywe alarmy
(CLAUDE.md sekcja 16), więc **przed wyborem pomiar obu modeli na zbiorze testowym**
(koszt < $0,10). Batch API (−50%) nie pasuje do skanu z raportem na żywo — do rozważenia
przy dużych kontach.

---

## 7. Ryzyka i pułapki znalezione w rozpoznaniu

1. 🔴 **Weryfikacja kolejności (ścieżka A).** `patchOfferImages` uznaje zapis za potwierdzony po
   zgodności ZBIORU (`lib/allegro.ts:2032`). Kolejność sprawdza dopiero potem i daje tylko notatkę
   (`:2070`, `:2083`). Przy samym przestawieniu zdjęć zbiór jest identyczny, więc funkcja
   „potwierdzi” zapis od razu. Potrzebny jest **nowy eksport** z potwierdzeniem kolejności
   i ponowieniem odczytu. `patchOfferImages` jest na liście funkcji chronionych, więc tylko
   dodajemy, nie zmieniamy.
2. 🔴 **„Tylko lista zdjęć” — dowód porównaniem przed/po.** Sam PATCH zawiera wyłącznie `images`,
   ale zadanie wymaga dowodu: pełny `GET` oferty przed i po, porównanie wszystkich pól poza
   `images` (z pominięciem pól, które Allegro zmienia samo, np. `updatedAt` — lista do ustalenia
   na pierwszym odczycie).
3. 🟠 **Kopia oryginalnych PLIKÓW.** Dziś kopia to tylko adresy. Dopóki zdjęcie jest używane
   w ofercie, adres żyje. Gdy ścieżka B **usunie** stary packshot z galerii, plik może po czasie
   zniknąć z serwera Allegro. Wtedy „cofnij” wymaga bajtów: Upstash ma limit ok. 1 MB na żądanie
   (bloki trzymają ≤ 700 kB base64). Zdjęcia 1000×1000 tego sklepu mają 40–250 kB, więc się
   zmieszczą, ale większe nie. Najprościej: **nie usuwać niczego z galerii** (P-4).
4. 🟠 **Erotyka wymaga rozpoznania kategorii.** Lista ofert zwraca `category.id`, ale żeby wiedzieć,
   że to Erotyka, trzeba przejść drzewo w górę (`GET /sale/categories/{id}`, z cache).
5. 🟠 **Cache po pHash a warianty.** Konturówki 03 i 04 wyglądają w 256 px prawie identycznie, więc
   ich pHashe mogą być bliskie. Cache po pHash wolno stosować tylko do pól niezależnych od tytułu
   (`type`, `has_text_or_logo_overlay`, `background`). `shows_offered_product` zależy od tytułu
   oferty, więc nie trafia do cache. **Wynik obróbki (ścieżka B)** cache'ujemy po SHA-256 bajtów,
   nie po pHash — musi pochodzić z tego samego pliku.
6. 🟠 **Graficzne oznaczenie koloru jest dozwolone** (kropka koloru przy konturówce). Klasyfikator
   nie może flagować go jako „napis/grafika”. Ścieżka B usunie je razem z tłem — dozwolone, ale to
   utrata informacji.
7. 🟠 **Jeden EAN → kilka produktów** w katalogu (poradnik Allegro mówi to wprost). Ścieżka C bierze
   produkt, z którym oferta jest JUŻ powiązana (`productSet[].product.id`), a nie pierwszy wynik
   wyszukiwania. Wyszukiwanie po EAN tylko wtedy, gdy powiązania nie ma.
8. 🟠 **Uruchomienie Etapu 1 na prawdziwym koncie.** Lokalnie nie ma kont Allegro (puste `UPSTASH_*`
   i `ALLEGRO_CLIENT_*`, zasada izolacji). Skan konta sklepu wymaga wdrożenia funkcji (tylko
   odczyt) na produkcję. Raport zobaczysz wtedy po zalogowaniu, a ja widzę tylko logi (P-1).
9. 🟡 **Wydajność.** Lekcja z Duplikatów: przy 5000 ofert praca w głównym wątku blokowała UI.
   Heurystyki i hash w Web Workerze, raport stronicowany, `React.memo`, stan w `session-state`.
10. 🟡 **Zakaz NIVEA** (zasada nr 11): oferta z NIVEA w tytule nie może trafić do modelu vision.
    Czy zakaz obejmuje też heurystyki i obróbkę tła — P-2.
11. 🟡 Allegro przy usuwaniu zdjęć dawało w przeszłości fałszywe sukcesy (sekcja 11 CLAUDE.md) —
    każdy zapis przez odczyt potwierdzający, status „niepotwierdzone” zamiast „ok”.

---

## 8. Decyzje (zadane po Etapie 0; odpowiedzi użytkownika 2026-10-06)

| # | Pytanie | Opcje | Decyzja |
|---|---|---|---|
| **P-1** | Gdzie uruchomić skan Etapu 1 na koncie sklepu? | **A** nowa zakładka 08 „Poprawa miniatur” tylko do odczytu, wdrożona na produkcję za zgodą · **B** lokalnie z produkcyjnym Redisem | ✅ **A** |
| **P-2** | Zakaz NIVEA w tej funkcji | **A** oferty NIVEA całkowicie pomijane (bez heurystyk, bez obróbki, w raporcie „pominięta”) · **B** tylko bez Claude | ✅ **A** |
| **P-3** | Oznaczenie „AI” przy białym tle z maski segmentacji | **A** bez oznaczenia (`isAiCoCreated=false`) · **B** oznaczać | ✅ **A** |
| **P-4** | Ścieżka B: co z oryginalnym packshotem (np. szarym)? | **A** nowa wersja na 1. miejscu, oryginał zostaje w galerii — nic nie usuwamy · **B** nowa wersja zastępuje oryginał | ✅ **A** |
| **P-5** | Wypełnienie kadru przy kompozycji (Allegro nie określa) | **A** 85% dłuższego boku · **B** inna wartość | ✅ **A** (wpisać w konfigurację w etapie 2) |
| **P-6** | Silnik usuwania tła | **A** 5.1 + 5.2 w przeglądarce ($0) · **B** Photoroom ($0,02/zdj.) · **C** porównanie A i B na zbiorze testowym w etapie 2 | ✅ **C** |
| **P-7** | Kategoria Erotyka | **A** obsługiwać z ostrzejszymi regułami (1.2) · **B** pomijać | ✅ **A** |
| **P-8** | Oferta wzorcowa: publicznie pierwsza jest konturówka | — | Usta to tylko przykład; problem dotyczy wielu ofert, a **kont jest razem ok. 50 tys. ofert** — ręczne sprawdzanie odpada. To ustawiło skalę etapu 1 (sekcja 10). |

Progi heurystyk zostały skalibrowane w etapie 1 (sekcja 10.3).

---

## 9. Plan Etapu 1 (po decyzjach)

1. **Czyste moduły z testami** (bez sieci, do `tests/tsconfig.json`): heurystyki tła na tablicy
   RGBA (pas krawędzi, czysta biel / prawie biel / jasnoszare / kolor / scena, alfa, wymiary),
   pHash/dHash z odległością Hamminga, reguła werdyktu oferty
   (OK / ZŁA_KOLEJNOŚĆ / DO_OBRÓBKI / BRAK_PACKSHOTU) z wariantem dla Erotyki, parser odpowiedzi
   Claude (kontrakt unieważniany przy złej liczbie zdjęć).
2. **Zbiór testowy ≥ 20 zdjęć**: publiczne zdjęcia `allegroimg` (w tym 6 z oferty wzorcowej)
   + syntetyczne z canvas: biel, biel po JPEG, jasnoszare, kolor, gradient, scena, PNG z alfą,
   biały produkt na białym, szkło, modelka, swatch, napis, ramka, znak wodny, kolaż.
3. **Trasy (tylko odczyt)**: lista ofert konta z `primaryImage` i kategorią, pełna galeria dla
   wskazanych ofert, klasyfikacja Claude (bramka kosztu, NIVEA, biała lista, `usage` w logu).
4. **Zakładka 08** (Atelier Noir): wybór kont, skan w tle (Web Worker + porcje), raport z liczbą
   ofert w każdej kategorii i podglądami „miniatura → kandydat”, eksport CSV, stan sesji.
5. Pomiar Haiku 4.5 vs Sonnet 5 na zbiorze testowym → wybór modelu.
6. Weryfikacja w izolacji (atrapa Allegro + przeglądarka), testy, `tsc`, lint, build →
   wdrożenie za zgodą → Twój skan jednego konta → sprawdzenie, jak sklasyfikowana jest
   oferta 18982111806.

---

## 10. Etap 1 — wykonanie i wyniki (2026-10-06)

### 10.1 Co powstało

| Warstwa | Pliki | Uwagi |
|---|---|---|
| Zasady i progi | `config/allegro-image-rules.json`, `lib/thumbnail-config.ts` | progi heurystyk: „skalibrowane na 59 zdjęciach” |
| Czysta logika (testy bez sieci) | `lib/thumbnail-heuristics.ts`, `lib/image-phash.ts`, `lib/thumbnail-contract.ts`, `lib/thumbnail-verdict.ts`, `lib/thumbnail-report.ts` | dopisane do `tests/tsconfig.json` |
| Przeglądarka | `lib/thumbnail-worker.ts` (Web Worker), `components/thumbnail-fix.tsx` (zakładka 08), `lib/export-thumbnails.ts` | wpis w `components/main-tabs.tsx` przez `next/dynamic` — strona główna nadal 163 kB |
| Serwer (Allegro tylko czytane) | `lib/thumbnail-scan.ts`, `lib/thumbnail-classify.ts`, `app/api/thumbnails/{list,galleries,classify}` | `classify` jedyna płatna; `galleries` do 20 ofert, `classify` do 5 — powyżej odmowa całego żądania |
| Zmiany addytywne w istniejących plikach | `lib/allegro.ts` (pole `categoryId` na liście ofert), `types/index.ts`, `lib/storage.ts` (`readJsonMany`, `writeJsonMany` z TTL), `lib/image-analysis.ts` (`export` przy `callModel`, `BatchFailure`, `TokenUsage`, `looksLikeRefusal`, `looksLikeImageProblem`) | zachowanie istniejących funkcji bez zmian; wszystkie dotychczasowe testy zielone |
| Testy | `tests/thumbnail-logic.test.js` (296), `tests/thumbnail-routes.test.js` (25), `tests/fixtures/thumbnails/` (59 zdjęć), atrapa `tests/helpers/allegro-mock.js` (+ kategorie, `primaryImage`, `productSet`) | — |
| Narzędzie | `scripts/thumbnails/build-fixtures.js` | zestaw testowy z prawdziwych zdjęć Allegro + syntetycznych, dekodowany lokalnym Chrome (`playwright-core` spoza projektu) |

### 10.2 Przepływ (skala: ok. 50 tys. ofert)

```
lista ACTIVE każdego zaznaczonego konta (1000 na stronę)       → 0 $
 └ sito: miniatura w wariancie s80 (128 px, 2–8 kB) w Web Workerze
     białe tło → OK (koniec)                                    → 0 $
     inne      → pełna galeria (paczki po 20, 3 równolegle)     → 0 $
                 └ piksele + pHash każdego zdjęcia (worker)     → 0 $
                     └ „Oceń modelem…” → dialog kosztu (od 5 ofert)
                         FALE: kopia (ten sam pHash + tytuł) startuje po oryginale → z cache
                         paczki po 5 ofert, 2 równolegle, Haiku 4.5, zdjęcia /s512/ → ~$0,003/ofertę
 → OK / ZŁA KOLEJNOŚĆ / DO OBRÓBKI / BRAK PACKSHOTU (+ do oceny, nie sprawdzono, pominięte)
```
Tryb „wybrane ID” pomija listę i sito (od razu galerie). Tryb dokładny wysyła do modelu także
oferty z białą miniaturą (ograniczenie pikseli: 10.3).

### 10.3 Kalibracja heurystyk na prawdziwych zdjęciach

Pierwsza wersja (udział czystej bieli w całym pasie przy krawędzi) zgłaszała **6 z 23 poprawnych
packshotów** jako „prawie białe”: produkt dotyka krawędzi kadru, a w wariancie 128 px kompresja
zamienia 255 na 250–254. Wersja ostateczna patrzy tylko na **piksele tła** (jasne i neutralne):

| Zdjęcia | Udział tła w pasie | Pikseli tła ≥ 250 | Wynik |
|---|---|---|---|
| prawdziwe packshoty na białym (23) | 88–100% | **92–100%** | białe |
| złamana biel / jasnoszare (essence-4: 247, dior-3: 242, 2 syntetyczne) | 98–100% | **0%** | prawie białe |
| modelka na białym tle | 64% | 98% | niejednolite → model |
| kolaż na białym | 71% | 99% | niejednolite → model |

Warianty `s80` i `s360` dają tę samą klasę na **43/43** prawdziwych zdjęciach — wybrany `s80`
(przy 50 tys. ofert ~200 MB zamiast ~900 MB). Ograniczenie z definicji: napis, znak wodny albo
sam swatch WEWNĄTRZ kadru na białym tle piksele przepuszczają jako „białe” — wykrywa je dopiero
model (tryb dokładny).

### 10.4 Pomiar modeli (żywy model, klucz testowy, 7 publicznych galerii, 43 zdjęcia)

| | Haiku 4.5 | Sonnet 5 |
|---|---|---|
| typ zdjęcia trafiony | 38/43 | 40/43 |
| nakładka trafiona | 42/43 | 42/43 |
| „widać produkt z oferty” trafione | 31/43 | 40/43 |
| werdykty (7 ofert + 5 symulacji, w tym usta na 1. miejscu) | **12/12** | **12/12** |
| koszt | **$0,52 / 1000 zdjęć** (~$0,003/ofertę) | $1,14 / 1000 zdjęć (~$0,007/ofertę) |

Domyślny: **Haiku 4.5** (te same werdykty, połowa ceny); Sonnet 5 do wyboru w dialogu. Słabości
Haiku: przy swatchach twierdzi „widać produkt”, zamknięte szminki nazywa „samym opakowaniem” —
werdyktu to nie zmienia. Szacunek w dialogu (361 tok./zdjęcie + 800/ofertę, ×1,2) jest górną
granicą. Koszt pomiaru: $0,07.

### 10.5 Weryfikacja w przeglądarce (izolacja: pusty Upstash, sandbox, atrapa Allegro)

Atrapa podawała 10 ofert × 2 konta zbudowanych z **prawdziwych zdjęć** z `a.allegroimg.com`
(worker liczył prawdziwe piksele), klasyfikacja szła do prawdziwego modelu (łącznie ~$0,03).

| Sprawdzenie | Wynik |
|---|---|
| skan 2 kont | 20 ofert, 68 analiz pikseli, 14 galerii, **0 żądań do modelu** przed potwierdzeniem |
| dialog kosztu (12 ofert) | model, limit, szacunek $0,04; 0 płatnych żądań przed kliknięciem |
| **oferta wzorcowa (usta na 1. miejscu)** | **ZŁA KOLEJNOŚĆ, kandydat: zdjęcie 2 (konturówka na białym)** — nie szara (247) |
| kolaż Cloudtopia na 1. miejscu | ZŁA KOLEJNOŚĆ, kandydat 2 |
| Erotyka: osoba na miniaturze | ZŁA KOLEJNOŚĆ, uzasadnienie „w Erotyce niedozwolone” |
| Dior / essence tylko z szarym packshotem | DO OBRÓBKI |
| galeria bez packshotu | BRAK PACKSHOTU |
| NIVEA, oferta na zdjęciach z karty produktu | pominięte (bez analizy) |
| 🔴 **znaleziony błąd:** kopie z 2. konta szły równolegle z oryginałem i obie omijały cache (koszt ×2) | naprawione „falami” (`planClassifyWaves`): kopie z 2. konta **0 wywołań**, koszt $0,02 → $0,01 |
| tryb „wybrane ID” (18982111806) | ZŁA KOLEJNOŚĆ, z cache, bez dialogu (1 oferta) |
| 375 px | bez przewijania poziomego (poprawiony układ karty raportu) |
| konsola | bez błędów aplikacji |

Eksportu CSV/XLSX nie klikano (pobieranie pliku); kolumny pilnuje test `reportRow`.

### 10.6 Czego etap 1 NIE sprawdził

- **Prawdziwego konta sklepu** — lokalnie nie ma kont (zasada izolacji). Wymaga wdrożenia (P-1 A)
  i skanu w aplikacji; logi: `vercel logs … --json` → `[thumbnails] zużycie tokenów`.
- Uprawnień do `GET /sale/categories` — przy odmowie Allegro Erotyka jest „nieznana” (werdykt wg
  zasad ogólnych), skan działa dalej.
- Czasu skanu 50 tys. ofert — zależy od łącza (≈ 50 tys. miniatur po 2–8 kB + galerie podejrzanych).
- Kolejności `images` oferty 18982111806 w API. Zrzut z panelu sprzedawcy (06.10) pokazuje usta
  jako miniaturę — publiczna strona pokazuje kolejność z karty produktu i nie nadaje się do oceny.
