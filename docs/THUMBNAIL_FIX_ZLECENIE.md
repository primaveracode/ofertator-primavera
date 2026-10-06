# Zlecenie użytkownika — „Poprawa miniatur” (oryginał z 2026-10-06)

> Tekst przekazany przez użytkownika na początku pracy, przepisany bez zmian treści.
> To jest SPECYFIKACJA całej funkcji (etapy 0–5). Stan prac i decyzje: `docs/THUMBNAIL_FIX.md`.
> Decyzje użytkownika z 06.10 (P-1…P-8) doprecyzowują i miejscami zawężają ten tekst — mają pierwszeństwo.

---

# Zadanie: automatyczna poprawa miniatur ofert Allegro (zdjęcie produktu na białym tle)

Pracujesz w ofertatorze Primavera. Zbuduj funkcję **„Poprawa miniatur”**. Ma znajdować na zalogowanych kontach Allegro oferty, których pierwsze zdjęcie (miniatura) nie spełnia zasad Allegro, i je poprawiać.

Przypadek wzorcowy: oferta **18982111806** – ESSENCE Poutline Soft Glide Lip Pencil 04 Cocoa (EAN 4059729585226). Jako miniatura ustawione jest zdjęcie pomalowanych ust zamiast samego produktu. Docelowo na pierwszym miejscu ma być konturówka na czystym białym tle, bez napisów.

Pracuj etapami. Po każdym etapie pokaż mi wyniki. Żadna zmiana na żywej ofercie nie może się wykonać bez mojej akceptacji.

---

## Etap 0: Zasady i rozpoznanie (bez zmian w kodzie)

1. Ustal aktualne zasady Allegro dla zdjęć, zwłaszcza zdjęcia głównego: wymóg białego tła (i w jakich kategoriach), zakaz napisów, logo, znaków wodnych, ramek i kolaży, minimalną rozdzielczość, proporcje, wypełnienie kadru. Korzystaj wyłącznie z oficjalnych źródeł: pomoc Allegro i dokumentacja `developer.allegro.pl`. Zapisz je w pliku konfiguracyjnym (np. `config/allegro-image-rules`) ze źródłem i datą, a nie wpisane na sztywno w kodzie.
2. Opisz, jak ofertator obsługuje dziś wiele kont Allegro (tokeny, odświeżanie, uprawnienia) i jakie endpointy już wykorzystuje: lista ofert, szczegóły oferty, upload zdjęć (`/sale/images`), edycja oferty (`/sale/product-offers/{id}`), katalog produktów (`/sale/products`).
3. Sprawdź, czy istnieją już elementy, które można wykorzystać: backup zdjęć z funkcji usuwania infografik, kolejki jobów, analiza zdjęć przez Claude, perceptual hash z sekcji duplikatów.

Wynik zapisz w `docs/THUMBNAIL_FIX.md` i pokaż mi przed etapem 1.

## Etap 1: Wykrywanie wadliwych miniatur (tylko odczyt)

Dla każdego zalogowanego konta pobierz aktywne oferty i ich zdjęcia. Oceniaj w kolejności od najtańszej metody, żeby nie płacić za API tam, gdzie wystarczy lokalna analiza.

1. **Heurystyki lokalne (zero kosztów API) na miniaturze ok. 256 px:**
   - białe tło: piksele przy krawędziach (pas kilku procent) prawie czysto białe, z progiem w konfiguracji,
   - przezroczystość (kanał alfa) lub ciemne, kolorowe tło,
   - rozdzielczość i proporcje względem zasad z etapu 0.
2. **Klasyfikacja przez Claude, tylko gdy heurystyki nie wystarczą** (najtańszy model, miniatury, wszystkie zdjęcia oferty w jednym wywołaniu, odpowiedź w JSON). Dla każdego zdjęcia w galerii model zwraca:
   - `type`: `packshot` (sam produkt) / `swatch` (próbka koloru, np. usta, dłoń) / `lifestyle` / `model` / `infographic` / `packaging_only` / `other`,
   - `has_text_or_logo_overlay` (napisy dodane na zdjęcie, a nie nadruk na samym produkcie),
   - `background`: `white` / `transparent` / `dark` / `colored` / `scene`,
   - `shows_offered_product` (zgodność z tytułem oferty), `confidence`.
3. Wynik dla oferty: `OK` / `ZŁA_KOLEJNOŚĆ` (w galerii jest dobry packshot, ale nie na pierwszym miejscu) / `DO_OBRÓBKI` (packshot jest, ale ma złe tło) / `BRAK_PACKSHOTU`.

Uruchom to najpierw w trybie raportu na jednym koncie. Pokaż mi listę z podglądami i liczbą ofert w każdej kategorii. Sprawdź, czy oferta 18982111806 jest poprawnie sklasyfikowana.

## Etap 2: Ścieżki naprawy

Dla każdej oferty wybierz pierwszą pasującą ścieżkę:

**A. `ZŁA_KOLEJNOŚĆ`:** przenieś najlepszy packshot na pierwsze miejsce. Niczego nie przetwarzasz ani nie wgrywasz, zmieniasz tylko kolejność zdjęć.

**B. `DO_OBRÓBKI`:** wymień tło na białe zgodnie z poniższymi zasadami.

**C. `BRAK_PACKSHOTU`:**
1. Wyszukaj produkt w katalogu produktów Allegro po EAN/GTIN (dla przykładu: 4059729585226). Jeśli karta produktu ma zdjęcie packshot, użyj go (w razie potrzeby przez ścieżkę B).
2. Jeśli nie ma, oznacz ofertę jako **„wymaga zdjęcia”** z listą do ręcznej poprawy. **Nigdy nie generuj zdjęcia produktu przez AI.** Nie wolno go narysować, dorobić ani wyciąć ze zdjęcia, na którym widać tylko efekt (usta, swatch).

### Zasady wymiany tła (ścieżka B)

Cel: **produkt piksel w piksel taki sam jak w oryginale, wszystko poza produktem czysto białe.**

1. **Segmentacja, nie generowanie.** Maskę produktu wyznacz modelem do usuwania tła (np. rembg/BiRefNet lokalnie albo API typu remove.bg/Photoroom; porównaj jakość i koszt i zaproponuj wybór). Zakaz używania modeli generatywnych, które przerysowują obraz (inpainting, img2img, „AI enhance”).
2. **Kompozycja:** piksele produktu przenieś bez zmian, tło ustaw na `#FFFFFF`. Krawędzie wygładź tylko w wąskim paśmie antyaliasingu maski. Dla PNG z przezroczystością wystarczy nałożyć obraz na białe tło.
3. **Kadrowanie:** kwadratowe płótno, produkt wyśrodkowany i wypełniający kadr zgodnie z zasadami z etapu 0 (wartość w konfiguracji). Skalowanie dopuszczalne wyłącznie proporcjonalne, bez przycinania produktu.
4. **Usunięcie napisów i logo dodanych na zdjęcie:** dozwolone tylko wtedy, gdy leżą poza maską produktu (znikają razem z tłem). Napisów nadrukowanych na produkcie lub opakowaniu nie wolno ruszać. Jeśli nakładka zachodzi na produkt, oferta trafia do „wymaga zdjęcia”.
5. **Automatyczna kontrola jakości** (każdy warunek musi przejść, inaczej oferta trafia do ręcznej weryfikacji):
   - różnica pikseli w obszarze produktu względem oryginału (po tym samym skalowaniu) poniżej progu, czyli brak zmian koloru, kształtu i etykiety,
   - tło poza maską czysto białe, bez halo i resztek starego tła na krawędziach,
   - maska nie odcina fragmentów produktu (porównanie bounding boxów, odrzucenie rozdrobnionej maski),
   - rozdrobnienie i proporcje zgodne z zasadami.
   Przypadki trudne: produkt biały lub przezroczysty (szkło, folia), włosy i futro, odbicia. Pokaż je z obniżonym `confidence` do ręcznej oceny.

## Etap 3: Zdjęcia referencyjne dodawane ręcznie

Ten sam pipeline podłącz do miejsca, w którym użytkownik dodaje zdjęcie w ofertatorze. Jeśli zdjęcie ma przezroczyste, czarne lub kolorowe tło, ofertator proponuje wersję na białym tle z podglądem przed/po. Użytkownik wybiera, którą wersję zapisać.

## Etap 4: Publikacja zmian na Allegro

1. **Kolejka akceptacji w UI:** lista ofert z podglądem „obecna miniatura → nowa miniatura”, przyciski „zatwierdź”, „odrzuć”, „zatwierdź zaznaczone”. Domyślnie nic nie publikuje się samo. Tryb w pełni automatyczny dodaj jako opcję w konfiguracji, wyłączoną.
2. **Backup przed każdą zmianą:** pełna lista zdjęć oferty (URL-e, kolejność) i oryginalne pliki zapisane lokalnie lub na backendzie, z funkcją **„cofnij”** dla pojedynczej oferty.
3. **Publikacja:** upload nowego zdjęcia przez `/sale/images`, a następnie aktualizacja kolejności zdjęć w ofercie. Zmień **wyłącznie** listę zdjęć. Tytuł, opis, parametry i cena muszą zostać nietknięte. Sprawdź to porównaniem stanu oferty przed i po, pobranego z API.
4. Obsłuż rate limiting, wygasłe tokeny, oferty zakończone lub zablokowane i błędy częściowe. Raportuj status każdej oferty.

## Etap 5: Test na ofercie 18982111806

1. Zrób backup oferty.
2. Przeprowadź pełny przepływ: klasyfikacja galerii → wybór ścieżki A, B lub C → wygenerowanie nowej miniatury. Pokaż mi wynik, kontrolę jakości i dokładny plan zmian. **Czekaj na moje „OK”.**
3. Po akceptacji opublikuj zmianę i zweryfikuj ją przez API: nowa miniatura na pierwszym miejscu, reszta zdjęć i pól oferty bez zmian.
4. Przetestuj „cofnij” i przywróć ofertę do stanu sprzed testu, chyba że powiem, żeby zostawić poprawkę.

## Koszty i wydajność

- Heurystyki lokalne przed jakimkolwiek wywołaniem API. Do Claude tylko przypadki niejednoznaczne, na miniaturach i z wszystkimi zdjęciami oferty w jednym wywołaniu.
- Cache wyników po perceptual hashu: to samo zdjęcie w wielu ofertach i na wielu kontach analizujemy i przetwarzamy raz.
- Przetwarzanie w tle (worker lub kolejka), nigdy w głównym wątku przeglądarki. Pamiętaj o problemach wydajności z sekcji „Duplikaty”.
- Loguj koszt na ofertę (`usage` z API Anthropic oraz koszt API do usuwania tła, jeśli jest płatne).

## Rezultat

- Działająca funkcja „Poprawa miniatur” (skanowanie kont, kolejka akceptacji, publikacja, cofanie) oraz obsługa zdjęć referencyjnych.
- Testy jednostkowe dla heurystyk, kompozycji i kontroli jakości. Zestaw testowy minimum 20 zdjęć z różnymi tłami, w tym przypadki trudne.
- `docs/THUMBNAIL_FIX.md` z zasadami Allegro (ze źródłami), opisem pipeline'u, wynikami testu na ofercie 18982111806, kosztem na ofertę i listą ofert „wymaga zdjęcia”.

Jeśli zasady Allegro w danej kategorii są niejasne albo nie wiesz, jaki próg jakości przyjąć, zapytaj mnie, zamiast zgadywać.
