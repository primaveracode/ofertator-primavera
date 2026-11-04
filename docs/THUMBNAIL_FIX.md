# Poprawa miniatur — dokumentacja funkcji

> **Stan 2026-10-21: etapy 1–4 NA PRODUKCJI.** Etap 3 (białe tło przy ręcznym wgrywaniu w 04 i 07)
> wdrożony 21.10 (`ee95a32` = `dpl_pvWzgWyAa7gUiEqPSS68VLynVJCL`) — §12 „Etap 3 — wykonanie”.
> Etap 4 (publikacja) od 14.10 (`e859913`). Zostaje etap 5 (test na żywych ofertach — użytkownik).

> **Stan 2026-10-07: ETAP 2 (propozycje poprawek A/B/C) WDROŻONY 07.10 (`dpl_6aU12hmEkkYq4yxW8eNoz98cr5zH`)** — sekcja 15.
> Etap 1 (wykrywanie) jest na produkcji od 06.10 (`892c0e5` = `dpl_7TLUGvt2TxvGVNuTDpoetEyR7HXZ`).
> Zakładka 08 skanuje konta, ocenia galerie modelem (po dialogu kosztu) i przygotowuje poprawki:
> zmiana kolejności, wymiana tła w przeglądarce (bez modelu / IS-Net), zdjęcie z karty produktu.
> Niczego nie zapisuje w Allegro (publikacja = etap 4). Decyzje: sekcje 8 i 15.1.
> Następny krok: zgoda na wdrożenie etapu 2 → skan konta sklepu → etap 3/4 (15.9).

Spis treści: 1. Zasady Allegro · 2. Konta i API w ofertatorze · 3. Co da się wykorzystać ·
4. Oferta wzorcowa 18982111806 · 5. Usuwanie tła — opcje · 6. Proponowany pipeline i koszty ·
7. Ryzyka i pułapki · 8. Decyzje · 9. Plan Etapu 1 · **10. Etap 1 — wykonanie i wyniki** ·
**11. ETAP 2 — plan wykonawczy** · 12. Etapy 3–5 — skrót · 13. Pułapki i narzędzia ·
14. Mapa kodu etapu 1 · **15. Etap 2 — wykonanie i wyniki**. Oryginalne zlecenie: `docs/THUMBNAIL_FIX_ZLECENIE.md`.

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
Decyzje do pytań etapu 2 (11.8-1…6) i informacja o przerwanym skanie: sekcja 15.1.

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
  **Sprostowanie 30.10:** to było błędne. Strona `allegro.pl/oferta/{id}` pokazuje zdjęcia OFERTY (konkurent
  z tą samą kartą ma inną galerię). Kafel na LIŚCIE WYNIKÓW to jeden kafel na produkt ze zdjęciem oferty
  wyróżnionej — często konkurenta — więc poprawka naszej oferty go nie zmienia (`docs/DZIENNIK.md`, 29/30.10).

---

## 11. ETAP 2 — plan wykonawczy (dla sesji, która dostanie „Rób etap 2”)

> ✅ **WYKONANE 2026-10-07 — patrz sekcja 15.** Plan zostaje jako zapis założeń. Odstępstwa:
> BiRefNet → IS-Net (15.4), Photoroom pominięty (11.8-4 B), cache wyników tylko w sesji (11.8-6 A).

> Przeczytaj najpierw: `docs/THUMBNAIL_FIX_ZLECENIE.md` (oryginalne zlecenie, sekcja „Etap 2”),
> sekcję 8 (decyzje P-1…P-8) i sekcję 14 (mapa kodu etapu 1). Etap 2 = **propozycje poprawek
> z podglądem**. NIC nie jest wgrywane ani zapisywane w Allegro — publikacja to etap 4.
> Po etapie 2 pokaż użytkownikowi wyniki (zasada zlecenia: „po każdym etapie pokaż mi wyniki”).

### 11.0 Zanim zaczniesz
1. **Zapytaj, czy użytkownik zrobił już skan konta w zakładce 08** (etap 1 jest na produkcji od
   06.10). Jeśli tak — poproś o eksport CSV/XLSX raportu albo liczby w kategoriach: oferty
   „do obróbki” z prawdziwego konta to najlepszy materiał do porównania silników (11.3).
   Jeśli nie — pracuj na zdjęciach publicznych (zestaw z `tests/fixtures/thumbnails` +
   oryginały spod `url` z manifestu) i powiedz o tym wprost.
2. Zadaj pytania z 11.8 jako krótką listę A/B z rekomendacją (użytkownik odpowiada jednym słowem).
   Nie blokuj się na nich — rób najpierw części, których nie dotyczą.

### 11.1 Ścieżka A — `ZLA_KOLEJNOSC` (bez obróbki)
- Werdykt z etapu 1 daje `candidateIndex` (indeks od 0 w galerii WŁASNYCH zdjęć oferty).
- Plan: kandydat na 1. miejsce, **pozostałe zdjęcia w niezmienionej kolejności względnej**
  (np. [usta, konturówka, 5 kredek, szara, modelka, róż] → [konturówka, usta, 5 kredek, …]).
- Czysta funkcja, np. `planReorder(images, candidateIndex)` w nowym `lib/thumbnail-fix-plan.ts`
  + testy (kandydat 0 = brak zmian; duplikaty adresów; indeks spoza zakresu = błąd).
- W etapie 2 tylko podgląd planu: „obecna kolejność → nowa kolejność”.

### 11.2 Ścieżka B — `DO_OBROBKI` (wymiana tła)
Cel ze zlecenia: produkt piksel w piksel jak w oryginale, wszystko poza produktem `#FFFFFF`.
**Zakaz modeli generatywnych** (inpainting, img2img, „AI enhance”).

**Źródło pikseli:** NIE `s80` (to tylko do heurystyk). Oryginał (`/original/`, typowo 1000×1000)
albo wariant `/s1440/` (`resizedAllegroImageUrl` w `lib/image-infographic.ts` zna 360/512/720/1024/1440).
`a.allegroimg.com` ma `Access-Control-Allow-Origin: *` — piksele czyta się w przeglądarce
(canvas/OffscreenCanvas). Na serwerze NIE ma biblioteki graficznej (`sharp` nie istnieje w projekcie)
— obróbka idzie w **Web Workerze** (zlecenie: „nigdy w głównym wątku”).

**Silniki do porównania (decyzja P-6 = C):**
| Silnik | Gdzie | Koszt | Uwagi |
|---|---|---|---|
| **0. Bez modelu — wypełnienie tła od krawędzi** | czysty moduł TS, worker | 0 | dla tła jednolitego (`near_white`, `uniform_color`, `dark` z etapu 1). Kolor tła = mediana pasa (już liczona w `analyzeBackground`). Flood fill od krawędzi z tolerancją; pas przejścia (odległość koloru między dwoma progami) → kanał alfa, żeby krawędź była gładka. Piksele produktu nietknięte z definicji. Słabość: produkt w kolorze tła przy krawędzi, cienie |
| **1. BiRefNet (lite) w przeglądarce** | worker, onnxruntime-web albo transformers.js | 0 | licencja **MIT** (kod i wagi). Model ~94 MB (fp16, 512 px) – ~224 MB (1024 px), pobierany raz z Hugging Face do cache przeglądarki. NOWA zależność npm — sprawdzić wpływ na build (ładować dynamicznie tylko w workerze), sprawdzić aktualne nazwy paczek i modeli przed kodem (`onnx-community/BiRefNet_lite-ONNX`) |
| **2. Photoroom Remove Background API** | trasa serwerowa | $0,02/zdjęcie (plan Basic) | 10 darmowych wywołań produkcyjnych; piaskownica 1000/mies. **ze znakiem wodnym** (wystarczy do porównania jakości). Klucz wpisuje użytkownik SAM do `.env.local`/Vercel env (nigdy nie prosić w czacie). Endpoint i parametry **sprawdzić w dokumentacji Photoroom przed kodem**. Serwer pobiera oryginał z allegroimg i wysyła do Photoroom |
| odrzucone | — | — | remove.bg (od 01.12.2026 przenosi się do Leonardo.Ai), `@imgly/background-removal` (AGPL), RMBG-1.4/2.0 (licencje niekomercyjne), rembg (Python — brak środowiska) |

**Porównanie (P-6 C):** ≥ 20 zdjęć: przypadki `do obróbki` (z konta albo publiczne: `dior-3` 242,
`essence-4` 247), syntetyczne trudne (biały produkt na białym, szkło/przezroczystość, odbicie,
włosy/futro, cień, napis poza produktem, napis NA produkcie). Mierzyć: odsetek przejść QC,
halo na krawędzi, różnica pikseli produktu, czas na zdjęcie, koszt. Pokazać użytkownikowi
zestawienie przed/po (strona porównawcza — np. artefakt albo widok w aplikacji) i
**zarekomendować** silnik; wybór należy do użytkownika. Spodziewane: silnik 0 dla teł jednolitych,
1 dla reszty, 2 tylko jeśli 1 wyraźnie przegra.

**Kompozycja (czysty moduł, np. `lib/thumbnail-compose.ts`, testy na tablicach RGBA):**
- wejście: piksele oryginału + maska alfa 0–255; bbox produktu z maski (alfa > progu);
- **płótno kwadratowe**, produkt wyśrodkowany, **dłuższy bok produktu = 85% boku płótna** (P-5 A —
  dopisać `ofertator.composition.targetFillLongerSide = 0.85` w `config/allegro-image-rules.json`,
  status „decyzja użytkownika 06.10”);
- propozycja (do potwierdzenia, 11.8): bok płótna = ceil(dłuższy bok bbox / 0,85), czyli produkt
  w skali **1:1** — piksele produktu dosłownie te same. Gdy płótno < 400 px (minimum Allegro) albo
  > 2560 px (Allegro i tak zmniejszy) → wymaga skalowania proporcjonalnego (inaczej flaga);
- kompozycja: alfa 255 → piksel oryginału bez zmian; alfa 0 → (255,255,255); pomiędzy →
  mieszanie z bielą TYLKO w wąskim paśmie antyaliasingu; PNG z przezroczystością = nałożenie na biel;
- nakładki (napisy/logo) dozwolone do usunięcia TYLKO poza maską; jeśli zachodzą na produkt →
  „wymaga zdjęcia”. Flaga z etapu 1: `decision.candidateHasOverlay`.

**Kontrola jakości (czysty moduł, np. `lib/thumbnail-qc.ts`) — każdy warunek musi przejść,
inaczej „do ręcznej weryfikacji”:**
1. różnica pikseli produktu (rdzeń maski, alfa 255) vs oryginał po tym samym skalowaniu < progu
   (przy skali 1:1 powinna być 0);
2. tło poza maską dokładnie 255 — sprawdzenie m.in. przez `analyzeBackground` z etapu 1
   (wynik musi być `white`) + kontrola halo: piksele pasa antyaliasingu, których kolor jest bliski
   staremu tłu i ciemniejszy od bieli;
3. maska nie odcina produktu: porównanie bbox maski z bbox „pikseli innych niż tło” oryginału;
   odrzucenie maski rozdrobnionej (składowe spójne: największa ≥ ~95% powierzchni, mało składowych
   — resztki napisu poza produktem dają dodatkowe składowe);
4. wymiary wg zasad (`checkImageSize` z `lib/thumbnail-heuristics.ts`: ≥ 400 px, ≤ 26 Mpx);
5. przypadki trudne → `confidence` obniżone, do ręcznej oceny: produkt biały lub bardzo jasny,
   przezroczysty (szkło, folia), włosy/futro, odbicia.
Progi QC: w `config/allegro-image-rules.json` → `ofertator.qualityControl.*` (dziś `null`) —
skalibrować na zestawie i pokazać użytkownikowi przed zatwierdzeniem.

**Zasady stałe dla B:** P-3 A — przy przyszłym uploadzie NIE wysyłać `isAiCoCreated` (brak = bez
oznaczenia „AI”). P-4 A — nowa miniatura wchodzi na 1. miejsce, **oryginał zostaje w galerii**
(nic nie usuwamy). Limit Allegro: 16 zdjęć łącznie ze zdjęciami z karty produktu — galeria pełna
→ pytanie 11.8-1.

### 11.3 Ścieżka C — `BRAK_PACKSHOTU` (katalog Allegro)
1. Oferta powiązana z produktem: trasa `galleries` JUŻ zwraca `productId` i `catalogImages`
   (z `productSet`) — najpierw użyj ich, bez dodatkowych zapytań.
2. Brak powiązania → `GET /sale/products?phrase={EAN}&mode=GTIN&language=pl-PL` (EAN też zwraca
   `galleries`); dokładnie jeden produkt → `GET /sale/products/{id}?language=pl-PL` → zdjęcia.
   Kilka produktów pod jednym EAN (Allegro to dopuszcza) → NIE zgadywać, „wymaga decyzji”.
   Nowa trasa tylko-odczyt (np. `/api/thumbnails/catalog`), klient Allegro: `allegroFetchForAccount`.
   `/sale/products` ma dodatkowy limit na użytkownika (429) → niska współbieżność. Przy 403
   (scope) — raportuj, nie wywracaj skanu.
3. Zdjęcia katalogu: heurystyki pikseli (worker) + klasyfikacja tym samym kontraktem
   (`/api/thumbnails/classify` czyta zdjęcia OFERTY — dla katalogu potrzebny wariant trasy albo
   parametr; cache zadziała po pHash + tytule).
4. Packshot na białym w katalogu → kandydat = **istniejący adres allegroimg** (zdjęcie z bazy
   Allegro można wstawić do `images` oferty bez uploadu; zachowuje swoje oznaczenie AI).
   Packshot z innym tłem → ścieżka B. Brak packshotu → **„wymaga zdjęcia”** — lista do ręcznej
   poprawy z eksportem. **Nigdy nie generować ani nie wycinać produktu ze zdjęcia efektu (usta, swatch).**

### 11.4 Interfejs (zakładka 08 — rozbudowa, nie nowa zakładka)
- przy karcie oferty: „Przygotuj poprawkę” → podgląd **obecna miniatura → proponowana**
  (A: zdjęcie z galerii; B: obrobione; C: z katalogu), wyniki QC, użyty silnik, koszt;
- akcja zbiorcza na filtrze („zła kolejność” / „do obróbki” / „brak packshotu”), z postępem,
  „Przerwij”, w workerze; dialog kosztu, jeśli silnik płatny (Photoroom) — zasada domu nr 4;
- nowe kategorie raportu: „gotowe do akceptacji”, „do ręcznej weryfikacji” (QC), „wymaga zdjęcia”;
  eksport CSV/XLSX z nimi;
- wyniki obróbki w pamięci sesji (`useSessionRef`, jak skan) — zapis/wgranie to etap 4;
- wzorzec wydajności: dane w referencji + dławione odświeżanie (`scheduleRender`), karty `React.memo`,
  stronicowanie 50 — tak jak w `components/thumbnail-fix.tsx`.

### 11.5 Cache przetwarzania
Zlecenie: „to samo zdjęcie … przetwarzamy raz”. Klasyfikacja ma cache po pHash + tytule
(etap 1). Dla obróbki klucz = **SHA-256 bajtów oryginału** + silnik + wersja parametrów (nie pHash —
wynik musi pochodzić z tego samego pliku). Wyniki (PNG/JPEG) są duże: w sesji przeglądarki
wystarczy mapa hash → wynik; trwały cache (Upstash ≤ ~700 kB na klucz, jak oryginały bloków)
ma sens głównie dla płatnego Photoroom — decyzja 11.8.

### 11.6 Testy etapu 2 (wymagane przez zlecenie)
- czyste moduły (plan kolejności, flood fill, kompozycja, QC) do `tests/tsconfig.json` (jawna
  lista `files:`!) + nowy plik testów; syntetyczne obrazy w pamięci jak w `tests/thumbnail-logic.test.js`;
- zestaw ≥ 20 zdjęć do obróbki, w tym trudne — rozbudować `scripts/thumbnails/build-fixtures.js`
  (Chrome dekoduje; `playwright-core` instalować poza repo, np. `npm i --prefix <katalog tymczasowy>
  playwright-core@1`, i podać `PLAYWRIGHT_CORE=<…>/node_modules/playwright-core`);
  do obróbki wariant `s512` albo `s720` (rozsądny rozmiar fixture'ów);
- trasa katalogu i ewentualny Photoroom — testy na atrapie (`tests/helpers/allegro-mock.js` —
  dopisać `GET /sale/products…`; Photoroom podmienionym `fetch`, jak Anthropic w
  `tests/thumbnail-routes.test.js`).

### 11.7 Weryfikacja w przeglądarce
`node scripts/thumbnails/ui-mock.js` + izolacja opisana w nagłówku skryptu (`.env.development.local`
z PUSTYM Upstash, `ALLEGRO_API_BASE_OVERRIDE`, dwa konta-atrapy w `.data/`). Oferty atrapy
`18919135263` (Dior) i `18900000001` (essence) to gotowe przypadki ścieżki B, `18900000002` — C,
`18982111806` i `18358155577` — A. Po teście posprzątaj (lista w skrypcie) i zatrzymaj serwer
dev PRZED `npm run build`.

### 11.8 Pytania do użytkownika w etapie 2 (lista A/B, rekomendacja pierwsza)
1. **Pełna galeria** (16 zdjęć z kartą produktu), a P-4 każe dodać nowe: **A** w tym przypadku nowa
   wersja zastępuje swój oryginał (ten jeden wyjątek od P-4) · B oferta do ręcznej decyzji.
2. **Format wyniku:** **A** JPEG jakości ~95 (mniejszy; biel w płaskich obszarach zostaje 255 —
   sprawdzić w QC) · B PNG (bezstratny, większy). Allegro przyjmuje jpeg/png/webp.
3. **Mały produkt** (płótno wyszłoby < 400 px): **A** powiększyć proporcjonalnie i oznaczyć „niska
   pewność” · B „wymaga zdjęcia”.
4. **Photoroom w porównaniu:** **A** użytkownik zakłada konto i wpisuje klucz piaskownicy
   (darmowy, ze znakiem wodnym) — porównujemy 3 silniki · B porównujemy tylko 0 i 1.
5. **BiRefNet:** pierwsze użycie pobiera ~100–220 MB do przeglądarki — **A** akceptowalne · B tylko
   silnik 0 + Photoroom.
6. **Trwały cache obrobionych zdjęć:** **A** tylko w sesji przeglądarki (etap 2) · B w magazynie.
Progi QC — pokazać po kalibracji, nie zgadywać (zlecenie: „zapytaj, zamiast zgadywać”).

### 11.9 Wynik etapu 2 do pokazania użytkownikowi
Liczby ofert na ścieżkach A/B/C, przykłady przed/po (w tym trudne), tabela porównania silników
(QC, halo, czas, koszt), rekomendacja silnika, lista „wymaga zdjęcia”. Potem wdrożenie (za zgodą,
„wdrażaj” = dokończ, testy, build, commit, wdrożenie) i etap 3.

---

## 12. Etapy 3–5 — skrót (pełny tekst: `docs/THUMBNAIL_FIX_ZLECENIE.md`)

**Etap 3 — zdjęcia dodawane ręcznie.** Miejsca uploadu w aplikacji (ustalone w etapie 0):
`components/offer-cleanup.tsx` → `handleReplaceFile` (podmiana w galerii → `/api/cleanup/replace`
i w opisie → `/api/descriptions/replace-image`; dziś walidacja typu i wymiarów ≥ 500 px przez
`new Image()`, bez canvasu) oraz `components/block-editor.tsx` (zdjęcie bloku ≤ 700 kB → `/api/blocks/image`).
Pipeline: heurystyka tła na pliku → przy tle przezroczystym/ciemnym/kolorowym/szarym propozycja
wersji na białym z podglądem przed/po; użytkownik wybiera wersję do zapisu.

**Etap 3 — wykonanie (21.10, WDROŻONE `ee95a32` = `dpl_pvWzgWyAa7gUiEqPSS68VLynVJCL`).**
- `components/white-background-choice.tsx` — hook `useWhiteBackgroundChoice(file, { preferWhite, maxBytes, minSide })`:
  `analyzeBackground` na podglądzie 128 px; tło niebiałe → od razu obróbka w Workerze `lib/thumbnail-fix-worker.ts`
  (bez modelu; model tylko po kliknięciu „Spróbuj z modelem”, ~205 MB jednorazowo); panel „Oryginał / Białe tło”;
  nieudana QC albo wynik < `minSide` → zostaje oryginał z wyjaśnieniem. Zwraca `chosenFile`, `chosenPreview`,
  `busy`, `checked`, `needsChoice`, `panel`.
- `lib/upload-blob.ts` `shrinkToBytes` — zmniejszanie do limitu (07: 700 kB, 04: 4 MB — limit ciała Vercela 4,5 MB).
- 04 (`offer-cleanup.tsx`): podmiana w galerii i w opisie wysyła `chosenFile`; miniatura (galeria, poz. 1)
  domyślnie „Białe tło”, reszta „Oryginał”; `minSide: 500` (ten sam próg co dla pliku z dysku — obróbka z 08
  powiększa mały produkt tylko do 400 px); przycisk zablokowany, gdy `busy`.
- 07 (`block-editor.tsx`): białe tło → wgranie od razu (jak dawniej); inne → panel + „Wgraj wybraną wersję” / „Anuluj”.
  ⚠️ Nowy blok musi mieć treść, zanim zdjęcie się wgra (zapis bloku → 400 „musi mieć treść tekstową”) —
  zachowanie sprzed etapu 3; to ono dawało `uploads: []` w pierwszym teście, nie błąd etapu.
- Sprawdzone w przeglądarce (izolacja, atrapy `fetch`): wszystkie przypadki z listy wyżej. Atrapa `fetch` musi
  obsługiwać `input` typu `URL` — inaczej odświeżenie na gorąco wywraca stronę i atrapa znika.

**Etap 4 — publikacja.** Kolejka akceptacji (zatwierdź / odrzuć / zatwierdź zaznaczone; tryb
automatyczny w konfiguracji `ofertator.publishing.autoPublish`, domyślnie `false`). Kopia przed
każdą zmianą: `lib/image-backup-store.ts` (klucz `image-backup.{konto}.{oferta}`; typ `reason`
w `types/index.ts` ma dziś `"remove" | "replace" | "before-restore"` — dopisać np. `"thumbnail"`).
Przy P-4 A nic nie jest usuwane, więc kopia adresów wystarcza do „cofnij” (tryb `exact`
w `lib/image-restore-plan.ts` przywraca dokładną kolejność). Publikacja: B → upload
`uploadOfferImageBinary` (`upload.allegro.pl`; plik wygasa, jeśli nie trafi do oferty → upload
i PATCH w jednym przebiegu), potem PATCH `images`.
🔴 `patchOfferImages` potwierdza ZBIÓR adresów, nie kolejność (`lib/allegro.ts` ~2032/2070) —
dla zmiany kolejności potrzebny **nowy eksport** z potwierdzeniem kolejności i ponownym odczytem
(funkcja jest na liście chronionych — tylko dodawać). Dowód „zmieniono wyłącznie zdjęcia”:
pełny GET oferty przed i po, porównanie wszystkich pól poza `images` (pola zmieniane przez Allegro
samo — ustalić na pierwszym odczycie). `dryRun !== false` na trasie, odczyt potwierdzający,
status „niepotwierdzone” zamiast „ok”, 429/wygasłe tokeny/oferty zakończone, raport per oferta,
pułap ofert na żądanie z odmową całego żądania. Zakaz NIVEA dalej obowiązuje.

**Etap 5 — test na 18982111806.** Kopia → pełny przepływ → pokazać wynik, QC i dokładny plan →
**czekać na „OK”** → publikacja → weryfikacja przez API → test „cofnij” (chyba że użytkownik każe
zostawić). Uwaga: użytkownik zwykle pomija testy na żywych ofertach — tu zlecenie wymaga testu,
więc zapytać w chwili, gdy etap 4 będzie gotowy.

---

## 13. Pułapki i narzędzia (z sesji 06.10)

- **Heredoc w Bashu na tej maszynie się sypie** (ucina, „unexpected EOF”, zjada `\`) → skrypty
  i dłuższe teksty pisz narzędziem Write, podmiany — Edit albo krótki python z pliku.
- **WebFetch streszcza strony Allegro błędnie** (odwrócił regułę białego tła) → zasady czytaj
  w całości we wbudowanej przeglądarce (`get_page_text` / `javascript_tool`). `allegro.pl/regulamin/
  zalacznik/2` ładuje się pusty — źródłem jest strona pomocy o miniaturkach.
- **Publiczna strona oferty** (`allegro.pl/oferta/…`, JSON-LD) pokazuje kolejność zdjęć KARTY
  PRODUKTU, nie `images` oferty — do kolejności tylko API.
- Linki z listingu Allegro to płatne kliknięcia reklamowe — nie klikać; oferty otwierać wprost.
- Wariant `s80` ma w praktyce dłuższy bok **128 px**. Do obróbki — oryginał albo `s1440`/`s1024`.
- Serwer dev: pierwsze wejście kompiluje ~10 s; klik z JS przed hydracją nie działa — używać
  `find` + `computer left_click` po `ref`. `.env.development.local` ma pierwszeństwo przed `.env.local`.
- Cache ocen + równoległość = wyścig (płaci się 2×) → fale `planClassifyWaves`. To samo dotyczy
  przyszłego cache obróbki.
- Koszty żywego modelu w tej sesji: pomiar $0,07 + test UI ~$0,03. Klucz testowy jest w `.env.local`
  (nie wypisywać, nie commitować).
- Wdrożenie: `export PATH="$PATH:$APPDATA/npm"`; `mv .env.local <scratchpad>` → `vercel deploy
  --prod --yes` → przywrócenie w `trap … EXIT`; potwierdzenie `vercel inspect <url> --logs`
  (`Compiled successfully`, trasy, `Build Completed`, `Deployment completed`) + `vercel inspect
  ofertator-primavera.vercel.app` (ten sam `dpl_`), `/` 307, `/login` 200. Tylko za zgodą.
- Narzędzia w repo: `scripts/thumbnails/build-fixtures.js` (zestaw testowy), `scripts/thumbnails/
  ui-mock.js` (atrapa z prawdziwymi zdjęciami do testu UI), `scripts/thumbnails/measure-models.js`
  (pomiar modeli — płatny, za zgodą).

---

## 14. Mapa kodu etapu 1 (punkty zaczepienia dla etapu 2)

| Co | Gdzie | Szczegóły |
|---|---|---|
| zasady + progi | `config/allegro-image-rules.json`; `lib/thumbnail-config.ts` (`HEURISTICS_CONFIG`, `ANALYSIS_VARIANT = "s80"`, `CLASSIFY_IMAGE_PX = 512`, `CLASSIFY_DEFAULT_MODEL`, `ALLEGRO_IMAGE_RULES`, `RULES_VERIFIED_AT`) | sekcje `composition` i `qualityControl` czekają na etap 2 |
| klasa tła | `lib/thumbnail-heuristics.ts` → `analyzeBackground(img, cfg)` zwraca `bgClass` (`white`/`near_white`/`transparent`/`dark`/`uniform_color`/`mixed`), `medianRgb`, `backgroundLevel`, `whiteShareOfBackground`; `checkImageSize`, `BACKGROUND_LABEL` | `RgbaImage = {data, width, height}` z `lib/image-phash.ts` |
| hash | `lib/image-phash.ts` → `perceptualHash`, `hammingDistance`, `grayscaleGrid` | przezroczystość nakładana na biel |
| kontrakt modelu | `lib/thumbnail-contract.ts` → kody „P W 0 1 0 9” (TYP TŁO NAKŁADKA PRODUKT WIELE PEWNOŚĆ), `parseClassifyAnswer`, `parseImageCode`, `encodeImageClass`, `classifyCacheSource`, `IMAGE_TYPE_LABEL`; `CLASSIFY_CONTRACT_VERSION = 1` | zmiana promptu = podbić wersję (nowy klucz cache) |
| werdykt | `lib/thumbnail-verdict.ts` → `decideOffer(images, {erotica})` → `OfferDecision {state, candidateIndex, reasons, lowConfidence, candidateHasOverlay}`; `sieveThumbnail`, `thumbnailProblems`, `isEroticaCategoryPath`, `STATE_LABEL` | o bieli decydują piksele, nie model |
| raport | `lib/thumbnail-report.ts` → `ScanOffer`, `ScanImage`, `ScanGallery`, `offerBucket`, `needsGallery`, `needsClassification`, `planClassifyWaves`, `estimateClassifyCostUsd`, `reportRow`, `REPORT_HEADERS`, `BUCKET_ORDER/LABEL` | dopisać kategorie etapu 2 |
| worker | `lib/thumbnail-worker.ts` — protokół `jobs`/`cancel` → `result {bg, whiteShare, phash}`; współbieżność 12 | etap 2: nowy typ zadania („process”) albo osobny worker |
| serwer | `lib/thumbnail-scan.ts` (`readOfferForThumbnails` → images, catalogImages, usesCatalogImages, categoryId, productId, ean; `categoryPath`, `isEroticaCategory` z cache `allegro-category.{id}`); `lib/thumbnail-classify.ts` (`classifyGallery`, cache `thumb-cls.{sha}` TTL 180 dni, `usageCostUsd`) | `callModel`, `BatchFailure` z `lib/image-analysis.ts` |
| trasy | `GET /api/thumbnails/list` (accountId wymagane, ACTIVE, 1000/str., `excluded` dla NIVEA) · `POST /api/thumbnails/galleries` (≤ 20 ofert, budżet 50 s) · `POST /api/thumbnails/classify` (≤ 5 ofert, model z białej listy `VISION_MODELS`, NIVEA na serwerze, budżet 250 s) | typy w `types/index.ts` (sekcja „Poprawa miniatur”) |
| UI | `components/thumbnail-fix.tsx` (`ThumbnailFix`; stan w `useSessionState`/`useSessionRef` z kluczem `thumbnails:*`; `OfferCard`, `Thumb`, dialog kosztu); wpis w `components/main-tabs.tsx` (`next/dynamic`, ikona `ImageUp`, ordinal „08”); strona logowania `app/login/page.tsx` (lista `TOOLS`) | eksport `lib/export-thumbnails.ts` |
| magazyn | `lib/storage.ts` → `readJsonMany(keys)` (Redis MGET), `writeJsonMany(entries, ttlSeconds)` (pipeline) | dopisane addytywnie 06.10 |
| testy | `tests/thumbnail-logic.test.js` (296), `tests/thumbnail-routes.test.js` (25); zestaw `tests/fixtures/thumbnails/` (59 zdjęć, `manifest.json` z `expected` i `url` oryginału); atrapa `tests/helpers/allegro-mock.js` (`categories`, `primaryImage`, `productSet`) | polecenia w README → „Testy” |

---

## 15. Etap 2 — wykonanie i wyniki (2026-10-07)

> Stan: **zrobione i sprawdzone lokalnie** (testy, build, przeglądarka na atrapie z prawdziwymi
> zdjęciami). **WDROŻONE 07.10: `a723372` = `dpl_6aU12hmEkkYq4yxW8eNoz98cr5zH`** (potwierdzone logami
> builda: prebuild ORT, 4 trasy `/api/thumbnails/*`, `Build Completed`, `Deployment completed`; alias = ten sam
> `dpl_`). Pierwszy przebieg na koncie sklepu — jeszcze nie. Nic nie trafia do Allegro — propozycje żyją w pamięci sesji
> przeglądarki; publikacja z kolejką akceptacji to etap 4.
> Raport porównania silników (strona z podglądem przed/po 28 zdjęć):
> https://claude.ai/artifact/VemXrKQrcRseecvFnJT3zA (prywatny; narzędzie: `scripts/thumbnails/compare-engines/`).

### 15.1 Decyzje użytkownika do 11.8 (2026-10-06)

| # | Pytanie | Decyzja |
|---|---|---|
| 11.8-1 | Pełna galeria (16 z kartą produktu) | **A** — obrobiona wersja zastępuje SWÓJ oryginał (jedyny wyjątek od P-4). Ścieżka C przy pełnej galerii → „wymaga decyzji” (nie ma oryginału do zastąpienia) |
| 11.8-2 | Format wyniku | **A** — JPEG 95 (`ofertator.composition.jpegQuality`) |
| 11.8-3 | Mały produkt (płótno < 400 px) | **A** — powiększenie proporcjonalne + „niska pewność” |
| 11.8-4 | Photoroom w porównaniu | **B** — tylko silniki darmowe (Photoroom nie jest używany nigdzie) |
| 11.8-5 | Model w przeglądarce (~100–220 MB) | **A** — akceptowalne. ⚠️ BiRefNet nie działa (15.4) → IS-Net (~205 MB z silnikiem) |
| 11.8-6 | Trwały cache obrobionych zdjęć | **A** — tylko sesja przeglądarki (klucz: SHA-256 bajtów oryginału + ustawienia) |
| skan | Czy był skan konta w zakładce 08 | Użytkownik przerwał go w połowie sam — etap 2 robiony na zdjęciach publicznych |

### 15.2 Co powstało

| Warstwa | Pliki | Uwagi |
|---|---|---|
| Czysta logika (testy bez sieci, `tests/tsconfig.json`) | `lib/image-resample.ts` (skalowanie deterministyczne — QC „po tym samym skalowaniu”), `lib/thumbnail-mask.ts` (silnik bez modelu, alfa, matowanie modelu, doprecyzowanie krawędzi kolorem, cień, składowe), `lib/thumbnail-compose.ts` (płótno 85%, skala 1:1, biel bez obwódki), `lib/thumbnail-qc.ts` (kontrola przed i po JPEG), `lib/thumbnail-process.ts` (kolejność silników, potok), `lib/thumbnail-fix-plan.ts` (ścieżki A/B/C, kolejność, pełna galeria, karta produktu), `lib/thumbnail-segmentation.ts` (model IS-Net: adres, SHA-256, wejście/wyjście, `ORT_VERSION`) | wszystkie dopisane do jawnej listy `files:` |
| Przeglądarka | `lib/thumbnail-fix-worker.ts` (Web Worker: oryginał → SHA-256 → silniki → JPEG → kontrola pliku; model z Cache Storage), `components/thumbnail-fix.tsx` (panel „3 · Poprawki”, ścieżki A/B/C, zgoda na model, dialog kosztu w dwóch trybach), `components/thumbnail-fix-parts.tsx` (karta poprawki) | zakładka 08 nadal ładowana na żądanie |
| Serwer (tylko odczyt Allegro) | `app/api/thumbnails/catalog` (nowa: karta produktu, ≤ 10 ofert, równoległość 2), `lib/thumbnail-scan.ts` → `lookupCatalog` (addytywnie), `app/api/thumbnails/classify` (+ `source: "catalog"` — listę zdjęć karty ustala SERWER) | 403 katalogu → `no_permission`, nie wyjątek |
| Raport/eksport | `lib/thumbnail-report.ts` (`ScanFix`, kategorie `FIX_*`, `reorderFix`, `processedFix`, `catalogStep`, `planClassifyWaves(…, imagesOf)`), eksport +10 kolumn | |
| Konfiguracja | `config/allegro-image-rules.json`: `composition.*` (85%, 400/2560 px, JPEG 95, decyzje 11.8), `backgroundRemoval.fill.*`, `qualityControl.*` (skalibrowane, 15.5) | |
| Build | zależność `onnxruntime-web@1.30.0` (dokładna wersja), `scripts/copy-onnxruntime.mjs` w `prebuild`/`predev` → `public/ort/1.30.0/` (w `.gitignore`) | 15.8 — dlaczego nie przez webpack |
| Testy | `tests/thumbnail-fix.test.js` (176), `tests/thumbnail-routes.test.js` +11 (36), atrapa `tests/helpers/allegro-mock.js` (+ `GET /sale/products…`, `products`, `productsForbidden`) | |
| Narzędzia | `scripts/thumbnails/compare-engines/` (harness w Chrome + raport), `scripts/thumbnails/ui-mock.js` (+ karty produktów: C gotowe / C obróbka / C dwa produkty pod EAN) | |

Usunięte: nic z istniejącego kodu. Funkcje chronione z `lib/allegro.ts` nietknięte.

### 15.3 Przepływ w zakładce 08

```
werdykt z etapu 1 → „Przygotuj poprawki (N)” (albo przycisk na karcie oferty)
  A  zła kolejność  → reorderFix: kandydat na 1., reszta w tej samej kolejności → GOTOWE (od razu, $0)
  B  do obróbki     → Worker: oryginał zdjęcia-kandydata → SHA-256 (sesja) → klasa tła (pełna rozdz.)
                        → silniki: bez modelu (tło jednolite) → IS-Net (gdy QC odrzuci albo scena; za zgodą)
                        → płótno 85% → QC → JPEG 95 → QC pliku → GOTOWE / NISKA PEWNOŚĆ / DO WERYFIKACJI / WYMAGA ZDJĘCIA
                        → kolejność: [NOWA, …galeria]; pełna galeria → NOWA zastępuje swój oryginał
  C  brak packshotu → /api/thumbnails/catalog (odczyt): powiązany produkt / wyszukanie po EAN
                        → piksele zdjęć karty (Worker etapu 1) → „Oceń zdjęcia kart produktu…” (PŁATNE, dialog ≥ 5 ofert)
                        → packshot na białym: GOTOWE (istniejący adres Allegro, bez wgrywania)
                        → packshot z innym tłem: obróbka jak B; brak packshotu / brak karty: WYMAGA ZDJĘCIA
                        → kilka produktów pod EAN, pełna galeria: WYMAGA DECYZJI; 403: BŁĄD (do ponowienia)
„Ponów nieudane” (+ „do weryfikacji” obrobione bez modelu, gdy model jest włączony); ponowienie C
nie płaci drugi raz za ocenę karty (przenosi ocenę, gdy zdjęcia karty się nie zmieniły).
```
Model: przycisk „Włącz model…” → dialog (205 MB jednorazowo, Apache-2.0, $0, tylko maska) →
pobranie przy pierwszym użyciu z postępem, SHA-256, Cache Storage (`ofertator-modele-v1`).
Gdy model już jest w przeglądarce, zgoda nie jest potrzebna (pobranie się nie powtórzy).

### 15.4 Silniki — porównanie (P-6 C, bez Photoroom wg 11.8-4 B)

28 zdjęć (16 packshotów z bieli przeniesionych na inne tła — wzorzec znany; 6 prawdziwych z tłem
do wymiany; 6 syntetycznych trudnych), Chrome + WebGPU, kod aplikacji:

| Silnik | Zdjęć | QC przeszła (z JPEG) | Mediana IoU wobec wzorca | Mediana błędu wobec wzorca | Mediana czasu |
|---|---|---|---|---|---|
| bez modelu | 22 (tylko tła jednolite) | 11 | 0,908 | 7,62 poz. (cienie zostają — QC je łapie) | 0,15 s |
| **IS-Net general use** | 28 | 17 | **0,989** | **2,32 poz.** | 2,5 s |
| ormbg | 28 | 17 | 0,936 | 6,84 poz. (produkt półprzezroczysty) | 1,7 s |

**Tryb automatyczny** (bez modelu → IS-Net): **13 gotowych + 7 gotowych z niską pewnością, 7 do
ręcznej weryfikacji, 1 wymaga zdjęcia** (napis przez produkt). Bez modelu wygrał 11×, IS-Net 9×.
Do weryfikacji trafiają: szkło Dior (dior-1, dior-3), kolaż 5 kredek z kropkami koloru, scena
L'Oréal 9, dior-2 na scenie, odbicie, packshot z cieniem gdzie IS-Net uciął fragment.

**BiRefNet_lite (MIT) — nie działa w przeglądarce.** onnxruntime-web 1.20/1.22/1.30, Chrome, Windows:
(1) `Concat` z 16–1024 wejściami i 59 × `Split` z 16–32 wyjściami przekraczają limit buforów WebGPU
(gwarantowane 8, ta karta 16) — obejście przepisaniem grafu działało (ten kod NIE został w repo);
(2) konwolucje deformowalne dekodera rozbite na `GatherND` → `std::bad_alloc` (4 GB WASM; część węzłów
int64 spada na CPU) albo błąd shadera JSEP `i32(vec4<u32>)`. Nie wracać bez nowej wersji ORT.
**Wybrany IS-Net general use** (Apache-2.0, plik identyczny bit w bit z wydaniem rembg; HF ma CORS,
GitHub nie): `jellybox/isnet-general-use@bc3706ce…`, SHA-256 `60920e99…`, 178,6 MB, fp32.
WebGPU: model 1,5 s; procesor (WASM): ~12 s. ⚠️ Repozytorium HF jest prywatnym kontem
(`jellybox`) — jeśli zniknie, plik trzeba wystawić gdzie indziej (sprawdzenie SHA-256 zostaje).

### 15.5 Kontrola jakości — progi (skalibrowane na 28 zdjęciach + testach)

| Próg | Wartość | Znaczenie |
|---|---|---|
| `maxProductPixelDiff` | 0 | rdzeń produktu (alfa 255) identyczny z oryginałem po tym samym skalowaniu |
| `jpegMarginPx` / `minEncodedExactWhiteShare` | 16 / 0,995 | po JPEG ≥ 99,5% tła = 255 poza 16 px od produktu (kolor podpróbkowany 2×) |
| `maxEncodedProductMeanDiff` | 4 | zmierzone 0,3–2,3 |
| detektor z etapu 1 | biel na pełnym rozmiarze i w 128 px | plik ma przejść nasze własne sito |
| `maxHaloShare` / `haloTolerance` | 0,15 obwodu / 12 | widoczna (≥ 12 poziomów) obwódka starego tła |
| `maxLostObjectShare` / `lostObjectTolerance` | 0,5% / 40 | ucięcie produktu (bez pikseli „cienia”) — tylko tło jednolite |
| `maxShadowShare` | 8% | cień starego tła zostawiony przy produkcie |
| `maxMaskComponents` | 8 | rozdrobnienie |
| `minMaskShare` / `maxMaskShare` | 1% / 97% | brak produktu / nie oddzielono tła |
| silnik bez modelu | `bgTolerance` 10 (sąsiedzi), `bgGlobalTolerance` 32 (mediana), `fgTolerance` 48, pas 2 px | idzie po gradiencie i winiecie |

Ostrzeżenia (wynik gotowy, „niska pewność”): powiększone, usunięty napis obok, prześwity (duże
obszary w kolorze tła zamknięte w produkcie — małe jasne litery nadruku się nie liczą), dotyka
krawędzi kadru, jasny produkt, miękka maska, tło niejednolite, „model widział napis”.
Napis stykający się z produktem albo nieoddzielony → **wymaga zdjęcia**.

### 15.6 Weryfikacja w przeglądarce (atrapa, izolacja, 2 konta × 12 ofert, prawdziwe zdjęcia)

| Sprawdzenie | Wynik |
|---|---|
| skan + ocena galerii (Haiku) | 16 ofert do oceny, koszt **$0,02** (drugie konto z cache); ponowny przebieg na czystej sesji: **$0** |
| A (18982111806 usta → konturówka, Cloudtopia, Erotyka) | gotowe, kolejność: kandydat na 1., reszta bez zmian |
| B essence-4 (247) | gotowe, 1170×1170, 36 kB, 1,2 s; kopia z 2. konta „z pamięci sesji” (SHA-256) |
| B Dior szkło (242) | bez modelu → IS-Net → do ręcznej weryfikacji (obwódka/cień/prześwity) |
| C essence (EAN jednego produktu) | gotowe — zdjęcie 1 karty na 1. miejsce, bez wgrywania |
| C Dior (karta z packshotem na szarym) | obróbka zdjęcia karty → do weryfikacji (to samo zdjęcie co B — z sesji) |
| C L'Oréal (2 produkty pod EAN) | wymaga decyzji, z listą kandydatów |
| model w panelu przeglądarki | pobranie + SHA-256 ~20 s, potem „w pamięci przeglądarki — gotowy” |
| wąski panel (467 px) | karta poprawki czytelna, bez przewijania w poziomie |
| znalezione i naprawione w tym teście | (1) ponowienie C gubiło opłaconą ocenę karty; (2) biały nadruk liter liczył się jako „prześwit” (fałszywa niska pewność); (3) „jest 2 produktów” → „Allegro ma 2 produkty” |

### 15.7 Czego etap 2 NIE sprawdził / ograniczenia

- **Prawdziwego konta sklepu** (wdrożenie tylko za zgodą) — liczby A/B/C dla ~50 tys. ofert nieznane.
- Uprawnień aplikacji do `GET /sale/products` na produkcji — przy 403 oferta C dostaje „błąd: brak dostępu do katalogu”.
- Ścieżka C wstawia do `images` adres zdjęcia, który jest też w karcie produktu — czy Allegro pokaże je
  podwójnie i czy policzy dwa razy do limitu 16 — **do sprawdzenia w etapie 4** (dokumentacja nie mówi).
- Przeglądarki bez WebGPU (model ~12 s/zdjęcie na procesorze) — działa, nie mierzone na innych komputerach.
- Sceny (tło niejednolite): QC nie umie sprawdzić ucięcia → zawsze „niska pewność”; wzorzec IoU przy
  produktach wypełniających kadr bywa niewiarygodny (maxfactor-1: IoU 0,52, a wynik wizualnie poprawny).
- Klasa tła dla obróbki liczona na pełnej rozdzielczości — może się różnić od werdyktu z `s80` (etap 1).

### 15.8 Pułapki etapu 2

- 🔴 **Next.js 14 + onnxruntime-web w Workerze:** webpack pakuje Worker jako klasyczny skrypt, a paczka ORT
  to moduł ES z `import.meta` → `npm run build` pada („'import.meta' cannot be used outside of module code”).
  Rozwiązanie: `scripts/copy-onnxruntime.mjs` (prebuild/predev) kopiuje `ort.webgpu.bundle.min.mjs` + `.wasm`
  do `public/ort/<wersja>/`, Worker ładuje je `import(/* webpackIgnore: true */ …)`. **Zmiana wersji
  `onnxruntime-web` = zmiana `ORT_VERSION` i `ORT_WASM_BYTES`** (test pilnuje zgodności z package.json).
- Wdrożenie: Vercel uruchamia `npm run build` → `prebuild` sam skopiuje pliki (public/ort jest w .gitignore,
  więc CLI ich nie wysyła). Sprawdzić w logach builda linię `onnxruntime-web 1.30.0 → public/ort/1.30.0/`.
- Panel przeglądarki: przy emulowanym rozmiarze kliknięcia trafiają obok; w wąskim panelu szyna jest w
  szufladzie (hamburger). Klik przez `javascript_tool` działa dopiero po hydracji (pojawia się „Zaloguj kolejne konto”).
- Heredoc w Bashu dalej sypie się na polskich cudzysłowach („…”) — skrypty edycji pisz narzędziem Write.
- 🔴 **Skan zawieszał się na dużym koncie (zgłoszenie 07.10, DrogeriaPrymulka, 19 402 oferty, tryb dokładny).**
  Objaw: „Zdjęcia (piksele) 18902/93649”, galerie 100%, licznik stoi, „Nie sprawdzono” = wszystkie oferty.
  Przyczyna: wątek pikseli (`lib/thumbnail-worker.ts`) robił `queue.push(...msg.jobs)`, a klient wysyłał
  wszystkie zdjęcia galerii JEDNĄ wiadomością (74 747). W wątku roboczym Chromium rozwinięcie ≥ 65 000
  argumentów rzuca `RangeError: Maximum call stack size exceeded` (zmierzone: 40 000 OK, 65 000 błąd;
  w głównym wątku 93 649 przechodzi) → paczka ginęła, a nic nie zgłaszało awarii wątku.
  Odtworzone na atrapie 25 000 ofert (109 335 zdjęć): stary kod stoi na 18223/109335 z tym błędem
  w konsoli; po poprawce skan kończy się w ~3,5 min, 109335/109335, konsola czysta.
  Poprawka: pętla zamiast rozwinięcia w wątku, wysyłka porcjami po 1000 (`WORKER_POST_CHUNK`),
  `onerror`/`onmessageerror` na wątku — awaria oznacza czekające zdjęcia jako „nie sprawdzone”
  z komunikatem, zamiast wiecznego czekania. Bez trybu dokładnego problem wystąpiłby tak samo, gdy
  sito odrzuci miniatury ofert mających łącznie ≥ 65 tys. zdjęć w galeriach.

### 15.10 Koszty oceny modelem — przełącznik, etapowanie, pomiar 360 px (2026-10-07, wdrożone: `e63b071` = `dpl_EumxAj9WQdLwZdRrMWKmVimQA4SU`)

Prośba użytkownika po zawieszonym skanie: „żeby póki co wszystko było darmowe, a przy opłatach dodatkowy
checkbox” + „drastycznie zmniejszyć koszty”.

- **Przełącznik „Włącz płatne funkcje”** (panel skanu, `paidEnabled`, stan sesji — domyślnie WYŁĄCZONY,
  po przeładowaniu znów wyłączony). Bez niego przyciski „Oceń modelem…” / „Oceń zdjęcia kart…” są
  zablokowane, a `runClassify` / `runCatalogClassify` same też odmawiają (druga zapora). Usunięty wyjątek
  „poniżej 5 ofert bez dialogu” — KAŻDA płatna ocena przechodzi przez dialog kosztu.
  Skan (także tryb dokładny), zmiana kolejności i wymiana tła były i są darmowe; opis trybu dokładnego
  poprawiony (nie sugeruje już, że płaci sam skan).
- **Etapowanie** (`nextClassifyUrls` w `lib/thumbnail-report.ts`, pole `only` w `/api/thumbnails/classify`,
  `source: "skipped"`): tura 1 = miniatura + zdjęcia z białym tłem (albo nieczytelne); tura 2 = reszta galerii
  TYLKO gdy wychodzi DO OBRÓBKI / BRAK PACKSHOTU. Kandydat ścieżki A musi mieć białe tło, więc gdy tura 1 da
  OK albo ZŁĄ KOLEJNOŚĆ, reszta nic nie zmienia. Dowód: test własności w `thumbnail-logic` (5000 losowych
  galerii, werdykt + kandydat + pewność identyczne jak przy ocenie całości). Oferta przerwana między turami
  zostaje „do oceny modelem” (werdykt z części galerii nie jest pokazywany); tura 1 jest wtedy w cache.
  Atrapa z prawdziwymi zdjęciami, żywy Haiku: 8 ofert, 30 zdjęć → wysłano 23 (16 + 7), $0,02, 12/12
  werdyktów zgodnych z oczekiwanymi. Oszczędność na koncie sklepu zależy od tego, ile ofert ma biały
  packshot dalej w galerii — nieznane do pierwszej oceny. Dialog pokazuje widełki od–do.
- **Pomiar 360 px vs 512 px** (Haiku 4.5, 43 zdjęcia z ręcznymi etykietami, po 2 przebiegi, $0,076):

  | | koszt / 1000 zdjęć | typ | nakładka | produkt | werdykty scenariuszy |
  |---|---|---|---|---|---|
  | 512 px (przebieg 1 / 2) | $0,52 | 38 / 38 | **43 / 42** | 37 / 34 | identyczne |
  | 360 px (przebieg 1 / 2) | $0,37 (−29%) | 37 / 38 | **39 / 42** | 37 / 41 | identyczne |

  Oszczędność −29% (nie −50%: narzut promptu jest stały), ale w jednym z dwóch przebiegów 360 px przegapiło
  4 nałożone napisy/logo (vinyl-2, vinyl-4, cloud-3, cloud-12) — a to najważniejszy błąd (zdjęcie z napisem
  wybrane na miniaturę). **Decyzja: zostaje 512 px.** Rozrzut między przebiegami tego samego rozmiaru jest
  duży (produkt 37 vs 34) — próbka za mała na mocniejszy wniosek.
  ⚠️ Pułapka pomiaru: magazyn plikowy ustala katalog `.data` przy pierwszym imporcie — skrypt musi zrobić
  `chdir` do katalogu tymczasowego PRZED `require`, inaczej oceny lądują w `.data/` repo i kolejne przebiegi
  biorą je z cache (koszt $0).
- Nie zrobione (propozycje): Batch API (−50%, wyniki asynchronicznie — przebudowa), `temperature: 0` dla
  powtarzalności ocen.

### 15.9 Następne kroki

1. Decyzja o wdrożeniu etapu 2 (za zgodą; „wdrażaj” = testy, build, commit, wdrożenie wg §13).
2. Skan konta sklepu → „Przygotuj poprawki” → przejrzeć gotowe i do weryfikacji (eksport ma kolumny poprawek).
3. ✅ **Etap 3** — ZROBIONY i wdrożony 21.10 (`ee95a32` = `dpl_pvWzgWyAa7gUiEqPSS68VLynVJCL`), §12.
4. **Etap 4** — kolejka akceptacji (zatwierdź/odrzuć/zaznaczone), kopia przed zmianą
   (`lib/image-backup-store.ts`, nowy `reason: "thumbnail"`), upload JPEG (`uploadOfferImageBinary`, bez
   `isAiCoCreated` — P-3), NOWY eksport w `lib/allegro.ts` z potwierdzeniem KOLEJNOŚCI (7.1), porównanie
   pełnej oferty przed/po (7.2). Wyniki z etapu 2 są w pamięci sesji — publikacja musi działać w tej samej
   sesji albo ponowić obróbkę (deterministyczna dla silnika bez modelu).

## 16. Model rozjaśniał produkt — poprawka (2026-10-23, wdrożona: `a5aa669` = `dpl_K135gDtvZBBquv9MJDtspyvy4kFw`)

**Zgłoszenie użytkownika (23.10, zrzut z 08: saszetka-uzupełnienie, „B · wymiana tła”, silnik „model
w przeglądarce”, pieczątki „tło niejednolite”, „miękka maska”, kontrola „przeszła”):** „nie przejaśniaj
tak tych zdjęć, bo widzę, że to jest notoryczne”. Nowa miniatura była wyraźnie bledsza niż oryginał.

**Przyczyna.** Wyjście IS-Net to PEWNOŚĆ („to jest produkt”), a potok używał go jako PRZEZROCZYSTOŚCI:
`matteToMask` rozciąga 0,1–0,9 na alfę 0–255 w CAŁYM kadrze, a `onWhite` dla piksela z alfą < 255 bez
tła w promieniu 4 px mieszał go z bielą (`I·a + 255·(1−a)`). Fragment, którego model był pewny w 60%,
dostawał 40% bieli — także w środku opakowania. Kontrola jakości sprawdzała „piksele bez zmian” tylko
w rdzeniu z alfą 255, więc to przepuszczała (pieczątka „miękka maska” była jedynym śladem).
Odtworzone na danych syntetycznych: część saszetki z pewnością 0,62 — średnio **+49 poziomów**
(213,102,38 → 228,155,114) na 100% jej pikseli, kontrola „przeszła”, `productMaxDiff` 0.

**Poprawka (tylko ścieżka modelu; silnik bez modelu i przezroczystość PNG bez zmian):**
- `hardenModelMask` (`lib/thumbnail-mask.ts`): produkt = alfa ≥ 128 (model ≥ ok. 50%); niepewna
  „dziura” zamknięta w produkcie i bez ani jednego piksela pewnego tła (alfa 0) = produkt (prawdziwy
  prześwit, np. środek pierścienia, ma w środku pewne tło i zostaje); miękka alfa tylko w pasie
  `bandPx` = `featherPx` (2) × powiększenie matowania (wejście modelu 1024 px) od granicy; dalej 255 / 0.
- `firmProductEdge`: piksel pasa po stronie produktu, który kolorem jest wyraźnie produktem (tak daleko
  od lokalnego tła jak rdzeń), dostaje alfę z koloru — zwykle 255. Bez tego na ciemnym tle zostawała
  jasna obwódka 1 px (205,98,38 → 255,152,91). Prawdziwie zmieszany piksel krawędzi zostaje miękki.
  Funkcja tylko podnosi alfę pikseli już po stronie produktu (para do `refineMaskEdges`, która tylko obniża).
- `onWhite`: przy `local` bez tła w pobliżu piksel po stronie produktu (alfa ≥ 128) zostaje bez zmian.
- Kontrola: metryka `unsureShare` (piksele z pewnością ok. 30–70% rozstrzygnięte progiem, w tym
  wypełnione dziury, / powierzchnia produktu) i ostrzeżenie `model_unsure` („model niepewny”) powyżej 5%
  — wynik przechodzi z „niską pewnością”, komunikat mówi, ile usunięto razem z tłem.
- Dotyczy wszystkich miejsc z Workerem `lib/thumbnail-fix-worker.ts`: 08, „Białe tło” w 04/07
  (`components/white-background-choice.tsx`) i krok 3 zakładki 09 (`components/ean-photo-editor.tsx`).

**Wynik na tych samych danych:** niepewna część saszetki **0 poziomów zmiany**; krawędź na ciemnym tle
bez obwódki; jasna butelka w tle z pewnością 0,40 — usunięta, a przy tle jednolitym kontrola zgłasza
„maska ucina produkt” (do weryfikacji). Testy `thumbnail-fix` 176 → 203 (+27). Na prawdziwym modelu
NIE sprawdzone (model nie był w pamięci panelu przeglądarki; pobranie 178,6 MB wymaga zgody użytkownika).

**Granice:** próg 50% to decyzja modelu — gdy myli się na dużym obszarze, wynik ma wycięty fragment albo
kawałek starego tła (zamiast wyblakłego produktu); dlatego ostrzeżenie `model_unsure`. Szkło lub folia na
kolorowym tle pokażą stare tło przez produkt tak jak w oryginale (wcześniej były rozbielone).

## 17. Rygor oceny: sędzia Sonnet 5.5 + sprawdzanie treści białych miniatur (2026-11-03, wariant A)

Zgłoszenie: TagoMago 18979934061 (Eveline gąbka) — miniatura = aranżacja na fiolecie, a w galerii jest packshot na
bieli (zdjęcie 6). Pomiar prawdziwym kodem (`scripts/thumbnails/measure-case-eveline.js`): Haiku 5.5 poprawnie w 1 z 3
przebiegów (nadruk na pudełku = „nakładka”, aranżacje = „packshot” → obróbka aranżacji); Sonnet 5.5 poprawnie
(zła kolejność, zdjęcie 6). Koszt galerii 6 zdjęć: Haiku $0,0004, Sonnet $0,008.

Zmiany:
- **Sędzia galerii** — `classification.model` = `claude-sonnet-5-5` (UI: „Model-sędzia”, klucz sesji `thumbnails:judgeModel`;
  stary `thumbnails:model` trzymał Haiku). Także ocena zdjęć karty (ścieżka C).
- **Sprawdzenie treści białej miniatury** — `classification.screenModel` = Haiku 5.5, sama miniatura
  (`/api/thumbnails/classify` z `source: "thumb"`: serwer bierze zdjęcie 1 z własnego odczytu, zwraca `erotica`;
  zakaz NIVEA jak w galerii). Osobny przycisk i dialog kosztu. Zastrzeżenie (`screenFlagged`) → galeria (darmowa) →
  „Do oceny modelem” → sędzia; o wyniku decyduje galeria, nie sprawdzenie. Bez zastrzeżeń → „OK” ze źródłem „model”.
  Działa też w trybie „Wybrane oferty”; w trybie dokładnym pomijane (sędzia i tak ocenia całe galerie).
- **Reguły werdyktu** (`lib/thumbnail-verdict.ts`): kandydat A musi mieć `shows_offered_product === true` (nie „?”);
  kandydat B (i obróbka zdjęcia karty w C) — `processableCandidate`: P/O, tło modelu ≠ scena, `multiple = 0`.
  Kolejność kandydatów B bez zmian (bez nakładki przed łatwiejszym tłem — test „B: packshot bez nakładki…”).
- Atrapa UI (`scripts/thumbnails/ui-mock.js`): oferta Eveline (sędzia → zła kolejność, 6) i 18900000008 (próbka na
  bieli → zastrzeżenie → sędzia → zła kolejność). Test w izolacji 03.11: oba przypadki zgodnie z oczekiwaniem, 375 px bez
  przewijania w poziomie; koszt testu ok. $0,07.

## 18. Zestawy bez zmian + przywracanie (2026-11-04, decyzja użytkownika)

Zgłoszenie zespołu: 08 zamieniało miniaturę ZESTAWU na zdjęcie pojedynczego produktu (werdykt woli kandydata z `multiple = 0`).
Decyzja: „zdjęcia zestawów (np. 4x, Zestaw, 4 sztuki) zostają takie, jakie są; zmienione — przywrócić”. Bez wpisu w „Co nowego”
(prośba użytkownika — wyjątek od zasady domu nr 10).

- `lib/thumbnail-multipack.ts`: `multipackReason` (słownik zestawów z Duplikatów bez „2w1”, plus duo/trio/multipak, ilości
  „4x”, „x3”, „2 x 50”, „N szt/sztuk” od 2, „2-pack”, „+ krem”, „gratis”); szeroki — fałszywy alarm zostawia miniaturę bez zmian.
  `thumbnailExclusionFor` = zakaz NIVEA albo zestaw — w trasach 08 `list`, `galleries`, `classify` (też `thumb`), `catalog`;
  zestaw = „pominięte (NIVEA, zestaw)”, 0 wywołań modelu.
- Zapis: `/api/ean-photos/apply` z trybem `THUMBNAIL_OP_MODE` → `keepMultipacks` — tytuł z ŚWIEŻEGO odczytu Allegro wskazuje
  zestaw → `skipped`, bez kopii i bez PATCH. 09 bez blokady (zmiana celowa).
- Przywracanie: `components/multipack-restore.tsx` w historii (08 krok 5 i 09 „Historia”) — „Znajdź zestawy do przywrócenia”
  przegląda operacje 08, wybiera pozycje `canUndo` z tytułem zestawu, pokazuje „przed → po” z zaznaczeniem; „Sprawdź bez
  zapisu” i „Przywróć” idą istniejącą trasą `/api/ean-photos/undo` (kopia sprzed zmiany, odmowa przy późniejszej zmianie
  galerii, zapis w historii); od 25 ofert potwierdzenie liczbą. Nie rozróżnia „pojedyncze” od „poprawione tło zestawu” —
  przegląd zdjęć i odznaczenie przed zapisem robi człowiek.

## 19. Zawieszenie skanu na powtórzonej ofercie z listy (2026-11-04)

Zgłoszenie: „death loop” skanu. Logi produkcji 04.11: lista 4 kont (ok. 61 stron) 09:54:34–09:55:12, potem 50 min bez
jednego `/api/thumbnails/galleries` — skan nie wyszedł z sita pikseli.

Przyczyna: `analyzePixels` rejestrował oczekiwanie pod identyfikatorem zadania = klucz oferty (`konto:id#t`). Lista
`GET /sale/offers` stronicowana offsetem oddaje tę samą ofertę na dwóch stronach, gdy w trakcie skanu przybywa ofert
(konta zasila też program IT). Drugie zadanie nadpisywało oczekiwanie pierwszego → licznik strony nie dochodził do zera →
`Promise.all(sieves)` nie kończył się nigdy. Odtworzone na `scripts/thumbnails/big-mock.js` (20 tys. ofert) z jedną
ofertą dołożoną na stronę 2: „Zdjęcia (piksele) 19792/19793” bez końca.

Naprawa (`components/thumbnail-fix.tsx`): identyfikator zadania w wątku = klucz + licznik wysłań (`pixelSeq`) — kolizja
niemożliwa dla każdego źródła zadań; lista pomija powtórzony klucz i dopisuje notatkę „lista zmieniała się w trakcie skanu
— N przyszło dwa razy”. Po naprawie ten sam test: 19 998 ofert (2 powtórzenia), piksele 48 801/48 801, galerie 9 670/9 670,
„Skan zakończony”.
