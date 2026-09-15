# CONTEXT.md — Dodatkowe akapity (bloki treści w opisach)

Rekonesans i twarde ograniczenia. **Przeczytaj w całości, zanim tkniesz ten moduł.**
Ostatnia aktualizacja: **2026-09-15** (koniec Etapu 1).

---

## 1. Po co to jest

Doklejanie **jednego bloku treści** do opisów ISTNIEJĄCYCH ofert — hurtowo, na wielu
ofertach naraz — i tak samo hurtowe jego wycofanie. Dwa scenariusze użytkownika:

- **A. Blok stały/marketingowy** (`IMAGE_TEXT`, `BOTTOM`): zdjęcie kartonika + tekst
  o ekologicznym pakowaniu. Wisi tygodniami.
- **B. Komunikat tymczasowy** (`TEXT_ONLY`, `TOP`): „Przed świętami doręczamy paczki
  zamówione do czwartku". Po świętach musi zniknąć jednym kliknięciem.

> 🔴 **Moduł jest projektowany POD USUWANIE, nie pod dodawanie.** Dodanie bloku do 500 ofert
> jest łatwe. Wyjęcie go po tygodniu, gdy część opisów ktoś ręcznie edytował — to jest
> problem, który ten moduł rozwiązuje. Jeśli musisz wybrać między wygodą dodawania
> a pewnością usuwania, wybierasz pewność usuwania.

## 2. Sześć ustaleń z repo, które ukształtowały rozwiązanie

### 2.1 🔴 NIE MA BAZY DANYCH — migracji nie da się napisać
Trwałość to `lib/storage.ts`: klucz → dokument JSON (Upstash Redis na produkcji, pliki
`.data/` lokalnie). Zero SQL, zero ORM, **zero kluczy obcych i zero ograniczeń UNIQUE**.
Unikalność pary `(blockId, offerId)` wymuszamy w kodzie, w `withLock` — jak `appendDedupAudit`.
Ciężkie dane (kopie opisów) idą pod OSOBNE klucze, bo jedna wielka tablica przestałaby się
mieścić w wartości Redisa (ta sama lekcja co przy `dedup-snapshot:`).

### 2.2 🔴 NIE MA KOLEJKI ANI WORKERA
Next.js 14 na Vercelu, `maxDuration = 300`. Wzorzec operacji masowej w tym repo jest
**sterowany klientem**: `components/offer-copy.tsx` wysyła paczki po 5, pokazuje postęp,
ma „Przerwij" przez `AbortController`, a trasa pilnuje własnego budżetu czasu.
Konsekwencja do zaakceptowania: **zamknięcie karty przerywa job**.

### 2.3 🔴 `applyOfferDescription` ZABRANIA dodawania zdjęć — i tak ma zostać
`lib/offer-description.ts` rzuca `images_changed`, gdy liczba lub kolejność obrazów się zmieni.
Blok `IMAGE_TEXT` **dodaje** zdjęcie, więc ta ścieżka jest dla nas nieprzejezdna.
**Nie rozluźniaj jej.** Moduł woła `patchOfferDescription` bezpośrednio, z WŁASNĄ, węższą
bramką `verifyOnlyChange` (`lib/content-blocks.ts`): *„opis po zmianie różni się DOKŁADNIE
o jedną sekcję, na wskazanej pozycji, o oczekiwanym fingerprincie; wszystkie pozostałe sekcje
mają identyczne fingerprinty, w niezmienionej kolejności"*.
Precedens: `replaceDescriptionImage` uchyla tę samą regułę dla jednej wskazanej pozycji.

### 2.4 Dozwolony HTML jest WĘŻSZY, niż zwykle się zakłada
`lib/allegro-description-html.ts`, `ALLOWED_TAGS`: **`h1`, `h2`, `p`, `ul`, `ol`, `li`, `b`, `br`**
— i nic więcej. Nie ma `h3`–`h5`, `<i>`, `<em>`, atrybutów **ani komentarzy HTML**.
To dlatego sekcji **nie da się otagować** i całe rozpoznawanie musi stać na treści.
Limit jednego `content`: 30 000 znaków.

### 2.5 ⚠️ Wgrane zdjęcie znika, jeśli nie trafi do oferty
`POST /sale/images` zwraca `{ location, expiresAt }`, a `expiresAt` znaczy dosłownie:
*plik zostanie usunięty, jeśli nie użyjesz go w ofercie*. Blok potrafi leżeć w bibliotece
tygodniami. Dlatego trzymamy ORYGINAŁ pliku (`content-block-source:{blockId}`, base64,
limit 700 kB) i wgrywamy go ponownie tuż przed PATCH-ami. Aplikacja nie ma żadnego
magazynu plików — `.data/` na Vercelu nie istnieje, Vercel Blob nie jest podpięty.

### 2.6 ⚠️ Cron rozbije się o bramkę hasła
`middleware.ts` zwraca 401 dla KAŻDEGO `/api/*` bez ciasteczka sesji. Vercel Cron ciasteczka
nie ma. Dlatego `expires_at` **proponuje** wycofanie w UI, a nie wykonuje je samo (D-9).

## 3. Mapa plików

| Plik | Rola | Czysty? |
|---|---|---|
| `lib/content-blocks.ts` | budowa sekcji, kanonizacja, SHA-256, walidatory, **bramka `verifyOnlyChange`** | ✅ tak |
| `lib/content-blocks-locate.ts` | **kaskada wycofywania** (4 ścieżki) | ✅ tak |
| `lib/content-blocks-store.ts` | biblioteka, ewidencja, kopie, raporty jobów | ❌ I/O |
| `lib/content-blocks-apply.ts` | apply/remove na JEDNEJ ofercie + odczyt potwierdzający | ❌ I/O |
| `lib/export-blocks.ts` | eksport raportu CSV/XLSX | — |
| `app/api/blocks/*` | trasy API | ❌ |
| `components/offer-blocks.tsx`, `components/block-editor.tsx` | UI zakładki 07 | ❌ |
| `tests/content-blocks.test.js` | **109 testów** logiki | — |

> Oba czyste moduły są dopisane do `files:` w `tests/tsconfig.json`. Nowy czysty moduł
> BEZ tego wpisu jest dla testów niewidzialny.

## 4. Klucze magazynu

```
content-blocks                        biblioteka bloków (dziesiątki pozycji)
content-block-source:{blockId}        ORYGINAŁ pliku zdjęcia (base64, ≤ 700 kB)
block-applications:{blockId}          ewidencja zastosowań, BEZ kopii opisów
block-snapshot:{blockId}:{offerId}    pełne kopie opisu przed i po (retencja 90 dni)
block-jobs                            raporty jobów (ostatnie 100)
block-job-items:{jobId}               pozycje raportu per oferta
```

## 5. Czego NIE WOLNO dotykać

Pełna lista obowiązuje ta sama, co w `docs/dedup/CONTEXT.md` 2.5. Dla tego modułu najważniejsze:

- **`lib/offer-description.ts`** — reużywamy `parseDescription`, `countDescription`,
  `validateDescriptionPayload`, `patchOfferDescription`. **Nie zmieniamy ich zachowania**,
  a w szczególności nie rozluźniamy bramki obrazów w `applyOfferDescription` (2.3).
- **`lib/allegro.ts`** — wolno tylko DODAWAĆ eksporty. Korzystamy z istniejących:
  `allegroFetchForAccount`, `readAllegroError`, `uploadOfferImageBinary`,
  `ALLEGRO_IMAGE_TYPES`, `isAllegroImageType`, `listOffersForAccount`, `getConnectionStatus`.
  **Nie twórz drugiego klienta HTTP.**
- **`middleware.ts`, `lib/auth.ts`, `lib/token-store.ts`, `lib/storage.ts`** — nietykalne.
- **`components/offer-description-edit.tsx`** i reszta zakładki „Edycja opisów" — nietykalne.
- `tests/description-logic.test.js`, `tests/dedup-logic.test.js` — wolno tylko dopisywać.

## 6. Trzy fakty, o których łatwo zapomnieć

1. **Opis czytamy ZAWSZE świeżo z Allegro**, tuż przed modyfikacją. Nigdy z cache'u ani
   z podglądu sprzed minuty — opis mógł się w międzyczasie zmienić, a wtedy `sectionIndex`
   i fingerprint z ewidencji wskazują w próżnię.
2. **`description_before` NIE JEST metodą wycofywania.** Jego zapis skasowałby wszystko,
   co zrobił człowiek po dodaniu bloku. Służy diagnostyce i ręcznemu ratunkowi JEDNEJ oferty,
   zawsze z wyraźnym ostrzeżeniem o utracie późniejszych zmian.
3. **Lokalny `.env.local` wskazuje na PRODUKCYJNY Redis.** `npm run dev` na tym komputerze
   pracuje na prawdziwych kontach i ofertach. Przepis na izolację — `CLAUDE.md`,
   „Weryfikacja i pułapki środowiska" (puste zmienne Upstash są tam najważniejsze).
