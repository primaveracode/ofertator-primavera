# Audyt 04 — usuwanie zdjęć (2026-11-03)

Zgłoszenie: zdjęcia „nie chcą się usuwać”, raport pokazuje „niepotwierdzone — 4 zdjęcia ubyło (reszta
niepotwierdzona) Allegro przywraca te zdjęcia (3) na koniec galerii”.

## 1. Co mówią logi produkcji (`dpl_B5MqDKTuLMgpVGBcNAupsfUgnXEy`, 3.11, 10:13–10:18)

Każdy PATCH dostał **HTTP 200**; Allegro zapis wykonało, ale część zdjęć dokłada z powrotem na koniec galerii.

| Oferta | Przed | Wysłano | Po zapisie | Usunięte | Wróciły (zawsze te same) |
|---|---|---|---|---|---|
| 18484251898, próba 1 | 10 | 3 | 6 | 4 | `11be8d`, `11f1d9`, `113c86` |
| 18484251898, próba 2 | 6 | 4 | 6 | 0 | `11be8d`, `113c86` |
| 18484275989, próba 1 | 16 | 7 | 11 | 5 | `11d331`, `118324`, `1174ae`, `11d238` |
| 18484275989, próby 2–3 | 11 | 8 | 11 | 0 | `118324`, `1174ae`, `11d238` |

Wracające zdjęcia stały w środku galerii (np. poz. 2–4 i 7), po zapisie lądują za wysłanymi, w swojej
dawnej kolejności. Tak zachowuje się scalanie galerii oferty ze zdjęciami **karty produktu**
(`productSet[].product.images`). To bardzo prawdopodobne, ale niepotwierdzone: log nie zapisuje zdjęć karty.
Potwierdzenie: w 04 rozwinąć ofertę 18484251898 → sekcja „Dodatkowo N zdjęcie z karty produktu” — czy są tam
te 3 zdjęcia.

**Wniosek:** usuwanie działa (9 zdjęć zniknęło). Nie dają się usunąć zdjęcia, które Allegro przypina z karty
produktu; z poziomu oferty tego nie zmienimy (zmiana karty w katalogu Allegro albo odpięcie oferty od
produktu). „Błąd” z raportu to uczciwy status „niepotwierdzone”, nie awaria.

## 2. Luki w kodzie

1. **UI pozwala zaznaczyć zdjęcie z karty produktu.** `components/offer-cleanup.tsx` pokazuje `catalogImages`
   osobno (sekcja „Z KATALOGU”), ale nie porównuje ich (`imageId`) z galerią — to samo zdjęcie w galerii ma
   aktywny checkbox, a przy ocenie `VIOLATION` jest zaznaczane automatycznie (karty producentów to często
   infografiki). Serwer (`removeOfferImages`, `lib/allegro.ts:2003`) też tego nie sprawdza.
2. **Fałszywe „w razie potrzeby ponów”** (18484275989, 10:14:45 i 10:15:02). Gdy wracające zdjęcia stoją już
   na końcu, galeria po zapisie jest identyczna jak przed → `processed = false` → `retryUseless = false`
   (`lib/allegro.ts:2115–2119`) → komunikat zachęca do ponowienia, oferta trafia do „Ponów”, a
   `patchOfferImages` robi drugi PATCH + 2,5 s czekania. Dwa zbędne ponowienia w logach.
3. **Wiedza „Allegro to przywraca” ginie po odświeżeniu.** Znacznik `leftByAllegro` żyje tylko w stanie
   karty; po ponownym „Wczytaj zdjęcia” (10:17) znika i zdjęcia zaznaczono znowu (10:18).
4. **Efekt uboczny każdej próby: zmiana kolejności galerii** — zdjęcia z karty przeskakują na koniec
   (np. w 18484251898 zdjęcie z poz. 2 jest teraz na 5). Miniatura dotąd nienaruszona.
5. **Częściowy sukces wygląda jak porażka.** 4 z 7 zdjęć usunięte i potwierdzone odczytem, a status całej
   oferty to „niepotwierdzone” z ikoną ostrzeżenia.

Bez zarzutu: kopia przed zapisem (do 10 kopii na ofertę — stan sprzed pierwszej próby, 10 zdjęć, jest
zachowany), ochrona miniatury i „min. 1 zdjęcie”, liczenie usuniętych z odczytu po zapisie (po `imageId`),
odmowa 4xx, budżet czasu i pułap 10 ofert na żądanie.

## 3. Naprawa — wybrany wariant A (3.11, wdrożone: `84db6de` = `dpl_3qQKY6gAD71rKeLJeqKyX2EMuJ7H`)

Zrobione: `lib/catalog-locked-images.ts`; `removeOfferImages` i podgląd w `/api/cleanup/remove` pomijają zdjęcia z karty
(`catalogLocked`, komunikat w raporcie, bez zapisu i kopii, gdy nic innego nie zostało); log z polem `karta`; w UI
znacznik „Z KARTY PRODUKTU”, wyłączony checkbox, brak automatycznego zaznaczania. Luki 1, 3 i 4 zamknięte; luka 2 —
zamknięta dla zdjęć z karty (nie trafiają do zapisu); luka 5 bez zmian. Gdyby po wdrożeniu zdjęcia z 18484251898 nie
dostały znacznika, hipoteza karty upada i luka 2 wraca do analizy.

### Rozważane warianty

- **A (rekomendacja):** zdjęcie galerii o `imageId` z karty produktu dostaje znacznik „Z KARTY PRODUKTU —
  usuwa się w katalogu Allegro”, checkbox wyłączony, bez automatycznego zaznaczenia; serwer odfiltrowuje
  je przed zapisem i raportuje osobno (bez PATCH-a, bez zmiany kolejności); `stillPresent` ∩ karta →
  `retryUseless`; log z identyfikatorami zdjęć karty. Wymaga zmiany `removeOfferImages` (funkcja chroniona —
  zasada 7).
- **B:** tylko komunikaty: częściowy sukces jako osobny status i `retryUseless` także przy galerii bez zmian
  ze zdjęciami „extra” na końcu. Bez blokady zaznaczania.
- **C:** bez zmian w kodzie; takie zdjęcia zespół zgłasza do zmiany w karcie produktu Allegro.
