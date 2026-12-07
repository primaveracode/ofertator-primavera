/**
 * Historia zmian widoczna w aplikacji (przycisk „AKTUALIZACJE” obok Ustawień; okno „Co nowego”).
 *
 * Piszemy dla OSÓB KORZYSTAJĄCYCH z narzędzia, nie dla programisty: co się zmieniło
 * w działaniu i na co uważać. Bez nazw plików, commitów i identyfikatorów wdrożeń.
 *
 * 🔴 Każda zmiana widoczna dla użytkownika, która trafia na produkcję, dostaje tu wpis
 * (najnowszy NA GÓRZE). `id` musi być unikalne — po nim przeglądarka pamięta, co już
 * widziano (`localStorage` `op_changelog_seen`). Kolejność i unikalność pilnuje test.
 */

export interface ChangelogEntry {
  /** Unikalny, stały identyfikator — nie zmieniaj po publikacji. */
  id: string;
  /** Data wdrożenia na produkcję, RRRR-MM-DD. */
  date: string;
  /** Zakładka, której dotyczy zmiana (np. „01 · Optymalizacja tytułów”), albo „Cała aplikacja”. */
  area: string;
  title: string;
  items: string[];
  /** Na co uważać po tej zmianie — pokazywane wyróżnione. */
  note?: string;
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: "2026-12-07-duplikaty-dokladniejsze-porownanie",
    date: "2026-12-07",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: dokładniejsze porównanie ofert i pamięć ocen AI",
    items: [
      "Liczba bez jednostki w jednym tytule i miara albo numer w drugim (np. „EDP 100” i „EDP 50 ml”) dają teraz „niepewne”, a nie „ten sam produkt”. „50 SPF” jest rozpoznawane jak „SPF 50”.",
      "Rozpoznawane są też wielopaki „3-pak”, „2 op.”, „×2” i stężenie „Parfum” (obok „EDT” albo „Eau de Parfum” to inny produkt). „1 szt.” nie jest już traktowane jak zestaw.",
      "Zapamiętana ocena AI pary przestaje obowiązywać także po zmianie opisu albo sygnatury oferty. Wybór innego modelu (np. Sonnet) zawsze ocenia od nowa, a ponowna ocena bez pewności usuwa poprzedni wynik.",
    ],
    note: "Pary, które AI oceniło wcześniej jako „ten sam produkt”, wracają do „niepewnych” — przed zamknięciem oceń je jeszcze raz („Oceń niepewne przez AI”). Wcześniejsze oceny „inny produkt” nadal chronią oferty przed zamknięciem. Przeładuj stronę (F5).",
  },
  {
    id: "2026-12-07-miniatury-uczciwe-wyniki",
    date: "2026-12-07",
    area: "08 · Poprawa miniatur",
    title: "Poprawa miniatur: uczciwsze wyniki oceny i publikacji",
    items: [
      "Gdy galeria jest pełna i nowa miniatura zastępuje oryginał, oryginał jest podmieniany także w opisie oferty (jeśli jest tam użyty). Wcześniej Allegro dokładało go z powrotem do galerii. Okno publikacji mówi, ile takich ofert jest w wyborze; kopia opisu zapisuje się przed zmianą.",
      "Nieudana ocena modelem nie kończy już oferty jako „ocenionej”: oferta zostaje w „do oceny modelem” z powodem i można ją ponowić bez nowego skanu.",
      "Zastrzeżenie ze sprawdzenia białej miniatury (np. aranżacja) nie znika, gdy ocena galerii się nie uda.",
      "Zestawy rozpoznawane szerzej: „2 opakowania”, „2 op.”, „zgrzewka” — ich zdjęcia zostają bez zmian.",
      "Eksport CSV (także w 06 Duplikaty): tytuł zaczynający się od „=”, „+”, „-” albo „@” nie uruchomi się w Excelu jako formuła.",
    ],
    note: "Przeładuj stronę (F5) przed kolejną publikacją miniatur.",
  },
  {
    id: "2026-12-07-duplikaty-zgody-per-oferta",
    date: "2026-12-07",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: bezpieczniejsze zamykanie (zgody tylko dla pokazanych ofert)",
    items: [
      "Zgoda „kończę wszystkie oferty produktu / grupy” dotyczy teraz wyłącznie ofert, które okno zamykania pokazało w ostrzeżeniu. Oferta, którą serwer dopiero przy zamykaniu uzna za inny produkt, zostaje pominięta z powodem.",
      "Każda zgoda w oknie zamykania (na niepewne, na cały produkt) wygasa po „Anuluj” — przy ponownym otwarciu trzeba ją zaznaczyć jeszcze raz.",
      "„Tryb próbny” pokazuje wynik bez żadnych zgód: niepewne i całe produkty widać jako pominięte, dopóki nie potwierdzisz ich w oknie zamykania.",
      "Gdy chwilowo nie da się odczytać zapisanych ocen AI, oferty, których te oceny dotyczą, są pomijane („ponów za chwilę”) zamiast zamykane.",
      "W trakcie skanu, oceny AI albo weryfikacji przyciski zamykania i skanu są nieaktywne. Po przerwanym skanie podpowiedzi nie zaznaczają się same — zaznacz je ręcznie albo dokończ skan.",
    ],
    note: "Przeładuj stronę (F5) — bez tego zamknięcie całej grupy zostanie wstrzymane z prośbą o odświeżenie.",
  },
  {
    id: "2026-12-03-duplikaty-weryfikacja-ai",
    date: "2026-12-03",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: weryfikacja wszystkich dubli przez AI",
    items: [
      "Nowy przycisk „Zweryfikuj duble przez AI” nad listą grup. Obejmuje wszystkie pewne duble i grupy do sprawdzenia.",
      "Najpierw ofertator odczytuje na nowo z Allegro stan każdej oferty. Oferty już zamknięte albo nieistniejące znikają z listy dubli, a grupa, w której została jedna aktywna oferta, przestaje być dublem.",
      "Potem AI (do wyboru Claude Haiku 5.5 albo Sonnet 5.5) sprawdza, czy pozostałe aktywne oferty to naprawdę ten sam produkt. Fałszywe alarmy są rozdzielane; liczą się tylko odpowiedzi z wysoką pewnością.",
      "Przed startem okno pokazuje szacowany koszt. Grupy sprawdzone wcześniej tym samym modelem przy tych samych danych nic nie kosztują.",
      "Oferty zamknięte wcześniej w tej sesji są sprawdzane ponownie — jeśli ktoś je wznowił, wracają na listę.",
      "Podsumowanie nad listą pokazuje, co zamknięto w Allegro, co wróciło i ile kosztowała weryfikacja. Nic nie jest zamykane automatycznie.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-12-03-zdjecia-po-ean-wybor-klikiem",
    date: "2026-12-03",
    area: "09 · Zmiana zdjęć po EAN",
    title: "Zdjęcia po EAN: wybierasz kliknięciem dowolne zdjęcia z galerii i opisu",
    items: [
      "Nowy tryb „Wybierz zdjęcia kliknięciem”: kliknij w ofercie dowolne zdjęcia — w galerii albo w opisie, jedno lub kilka. Wybrane dostają znaczniki W1, W2… w kolejności klikania; drugi klik odznacza.",
      "Wybrane 1 zastępuje nowe zdjęcie N1, wybrane 2 — N2 itd. Gdy nowych zdjęć jest więcej, dodatkowe wchodzą zaraz za ostatnim wybranym — tak jedno zdjęcie podmienisz na 2, 3 albo więcej.",
      "Bez nowych plików wybrane zdjęcia po prostu znikają z oferty (także z opisu, gdy opcja opisu jest włączona).",
      "Wybór jest osobny dla każdej oferty. „Ten sam wybór w zaznaczonych ofertach” przenosi go na inne zaznaczone oferty (ten sam plik albo ta sama pozycja w galerii).",
      "Kliknięcie zdjęcia w trybie „Podmień zdjęcie na pozycji” przełącza na nowy tryb. Duże grupy ofert przewijają się i reagują na kliknięcia płynniej.",
    ],
    note: "Przeładuj stronę (F5). Pierwszą zmianę zrób na jednej ofercie i sprawdź ją w Allegro.",
  },
  {
    id: "2026-12-03-miniatury-duplikaty-wydajnosc",
    date: "2026-12-03",
    area: "08 · Poprawa miniatur, 06 · Duplikaty ofert",
    title: "Miniatury i Duplikaty: dużo mniejsze obciążenie komputera",
    items: [
      "Podgląd nowej miniatury w raporcie to teraz mały obrazek. Pełny plik otwiera się po kliknięciu podglądu i to on idzie do publikacji — bez zmian w jakości.",
      "W trakcie skanu i przygotowywania poprawek raport odświeża się rzadziej (co 1–3 s przy dużych kontach), a odświeżają się tylko karty ofert, które się zmieniły. Pasek postępu biegnie jak dotąd.",
      "Model wymiany tła zwalnia pamięć komputera po minucie bez pracy. Kolejne przygotowanie poprawki uruchamia go ponownie z pamięci przeglądarki (kilka sekund, bez pobierania).",
      "Gdy obróbka zdjęcia przerwie się (np. zabraknie pamięci), zdjęcia oczekujące dostają błąd do ponowienia zamiast wiecznego „w toku”.",
      "Duplikaty: w trakcie skanu dużego konta lista grup odświeża się rzadziej; wynik po skanie bez zmian.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-12-03-duplikaty-bez-blokady",
    date: "2026-12-03",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: tylko skan i zamykanie — bez blokady i strażnika",
    items: [
      "Usunięto panel „Blokada zamkniętych ofert” razem ze strażnikiem. Ofertator nie sprawdza już w tle zamkniętych dubli i nie pokazuje komunikatów „wróciło do sprzedaży — zamknięto ponownie”. Zostało: skan, zaznaczenie i zamknięcie.",
      "Tuż PRZED zakończeniem dubla ofertator wyłącza mu automatyczne wznawianie Allegro (wcześniej robił to dopiero po zakończeniu, a wtedy Allegro mogło ofertę już wznowić). W wyniku widać, ilu ofertom wyłączono wznawianie i czy któraś się nie udała.",
      "„Skanuj całe konto” pobiera teraz naprawdę wszystkie aktywne oferty: gdy lista Allegro przesunie się w trakcie pobierania (część ofert nie przychodzi), ofertator dobiera brakujące drugim przejściem. Jeśli i tak czegoś brakuje — mówi wprost, ilu ofert.",
      "Przy zamykaniu serwer ocenia oferty na tych samych ustawieniach wykrywania co raport (próg podobieństwa tytułów, szukanie w opisach). Wcześniej po zmianie ustawień część pewnych dubli z raportu była pomijana jako „niepewna”.",
      "Zamknięte oferty można znów przywrócić przyciskiem „Przywróć zakończone” albo w Wyłączaniu ofert — bez zdejmowania blokady.",
    ],
    note: "Przeładuj stronę (F5). Oferty, które ktoś lub coś włącza z powrotem po zamknięciu (np. program do stanów), znajdzie kolejny skan.",
  },
  {
    id: "2026-12-03-miniatury-przygotuj-bez-skoku",
    date: "2026-12-03",
    area: "08 · Poprawa miniatur",
    title: "Miniatury: „Przygotuj poprawkę” nie przewija już listy na górę",
    items: [
      "Oferta, dla której klikniesz „Przygotuj poprawkę” na jej karcie, zostaje w tym samym miejscu raportu — nie trzeba przewijać z powrotem do miejsca, w którym była.",
      "Przygotowana w ten sposób oferta nie znika też z filtra kategorii, w którym ją kliknięto (np. „zła kolejność”).",
      "Zbiorczy przycisk „Przygotuj poprawki” działa jak dotąd: gotowe poprawki trafiają na górę raportu. Po nowym skanie kolejność jest liczona od nowa.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-11-23-duplikaty-pominiete-przy-zamykaniu",
    date: "2026-11-23",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: pominięte oferty nie zostają zaznaczone, a powody widać od razu",
    items: [
      "Po zakończeniu oferty, których serwer nie zamknął, są od razu odznaczane. Wcześniej zostawały zaznaczone i każde kolejne „Zakończ” kończyło się tą samą odmową.",
      "Nad wynikiem jest podsumowanie: ile ofert pominięto i z jakiego powodu (np. niepewne, inny produkt, lista wyjątków, raport nieaktualny) oraz co z tym zrobić. Komunikat po zakończeniu ma przycisk „Pokaż powody”, a eksport wyniku — kolumnę „Powód pominięcia”.",
      "Przy pominiętej ofercie w grupie widać znacznik z powodem. Do następnego skanu ofertator nie zaznacza jej ponownie w podpowiedziach.",
      "Oferty z listy wyjątków nie są już podpowiadane do zamknięcia.",
      "Gdy podpowiedź się zmieni (np. po ocenie AI albo zmianie ustawień wykrywania), oferty, których już nie obejmuje, są odznaczane — z komunikatem, ile ich było.",
      "Ocena AI „inny produkt” działa teraz także przy zamykaniu ofert, które reguły uznały za ten sam produkt — taka oferta nie zostanie zamknięta.",
    ],
    note: "Przeładuj stronę (F5). Pominięte oferty możesz nadal zaznaczyć ręcznie — powód jest w znaczniku przy ofercie.",
  },
  {
    id: "2026-11-23-duplikaty-przebudowa-i-blokada",
    date: "2026-11-23",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: dokładniejsze wykrywanie, ocena AI i blokada zamkniętych ofert",
    items: [
      "Oferty o tym samym kodzie są porównywane parami. Zestaw, tester, inna pojemność albo inny odcień pod tym samym EAN-em nie jest już dublem i nie blokuje podpowiedzi dla prawdziwych dubli obok. Każda oferta ma oznaczenie: „produkt A” (pewny dubel), „niepewna” albo „inny produkt” — z powodem, a pod grupą „Dlaczego?” pokazuje porównane pary.",
      "W każdym produkcie zostaje oferta z najlepszymi wynikami (sprzedane, obserwujący, promowanie, wizyty, wiek, a przy pełnym remisie niższy numer oferty), resztę ofertator zaznacza sam. Ofert niepewnych i innych produktów nigdy nie zaznacza.",
      "Oferty bez EAN-u są łączone z innymi po karcie produktu Allegro albo sygnaturze.",
      "Nowy przycisk „Oceń niepewne przez AI”: model ocenia tylko oferty niepewne, po pokazaniu kosztu i Twojej zgodzie. Twardych różnic (inna pojemność, zestaw) AI nie zmienia.",
      "Zakończenie jest pewniejsze: serwer zamyka ofertę tylko wtedy, gdy zostaje aktywna oferta TEGO SAMEGO produktu. Ofertę niepewną zamknie za Twoją zgodą w oknie albo po ocenie AI.",
      "Blokada zamkniętych ofert: każda oferta zakończona w Duplikatach trafia do blokady. Ofertator nie pozwoli jej włączyć (także przy przywracaniu i w zakładce Wyłączanie ofert), wyłącza jej automatyczne wznawianie, a gdyby i tak wróciła do sprzedaży — zamyka ją ponownie. Blokadę zdejmuje się tylko w panelu blokady, wpisując ODBLOKUJ. Do blokady można dodać oferty zamknięte wcześniej.",
      "Usunięto panele „Nowe duble” i „Duble na wszystkich kontach”. Został skan: z listy ID, całego konta albo szybki „Kandydaci z indeksu” (tylko oferty, które w indeksie ofert dzielą kod z inną ofertą).",
    ],
    note: "Przeładuj stronę (F5). Zeskanuj konto ponownie — wynik może się różnić od wcześniejszego: część grup „do weryfikacji” to teraz pewne duble, a część to „różne produkty”. Żeby przywrócić zamkniętą ofertę, najpierw zdejmij jej blokadę.",
  },
  {
    id: "2026-11-17-duplikaty-jedno-konczenie-naraz",
    date: "2026-11-17",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: dwie osoby nie zamkną razem wszystkich ofert produktu",
    items: [
      "Na jednym koncie może trwać naraz tylko jedno kończenie ofert. Gdy druga karta albo druga osoba kliknie „Zakończ” w tym samym czasie, zobaczy komunikat „trwa inne kończenie ofert” i nic nie zostanie wysłane. Wtedy trzeba poczekać, zeskanować oferty ponownie i dopiero zamknąć pozostałe.",
      "Przed zakończeniem sprawdzamy w Allegro, czy oferta, która według raportu ma zostać, jest nadal aktywna. Jeśli ktoś ją w międzyczasie zakończył, wskazana oferta nie jest kończona i wraca jako „pominięta” z wyjaśnieniem — produkt nie zniknie ze sprzedaży przez nieaktualny raport. Tryb próbny pokazuje to samo.",
      "Dziennik zakończeń: jedno zakończenie to jeden wpis, a przy braku miejsca najpierw wypadają wpisy trybu próbnego i pominięcia, nie zakończenia. Dziennik mieści teraz 1000 wpisów zamiast 500.",
    ],
    note: "Przeładuj stronę (F5). Zakończenie wszystkich ofert jednego EAN-u nadal jest możliwe po świadomym potwierdzeniu w oknie.",
  },
  {
    id: "2026-11-16-zdjecia-przywracanie-i-podmiana",
    date: "2026-11-17",
    area: "04 · Analiza zaśmieconych ofert",
    title: "Zdjęcia: pewniejsze przywracanie i cofanie podmian",
    items: [
      "Przywracanie zdjęć: gdy po kopii zdjęcie zostało podmienione albo dodane, podgląd ostrzega, że oferta miałaby stare i nowe zdjęcie naraz, i pozwala wybrać „Przywróć dokładnie stan z kopii”. Komunikat „galeria jest już taka jak w kopii” pojawia się tylko wtedy, gdy zgadza się także kolejność zdjęć.",
      "Podmianę zdjęcia w opisie da się cofnąć nowym przyciskiem „Przywróć poprzednie opisy”. Wcześniej okno podmiany odsyłało do przycisku od galerii, który opisu nie zmienia.",
      "Podmiana, której odczyt z Allegro nie potwierdził, ma status „Niepotwierdzone” zamiast „Błąd” i daje „Przywróć poprzednie zdjęcia” — zmiana mogła wejść, więc musi dać się cofnąć.",
      "Plik większy niż 4 MB jest zmniejszany przed wysłaniem (jak w zakładkach 08 i 09), zamiast kończyć się niejasnym błędem serwera.",
      "Analiza: oceny zdjęć zapisują się od razu, więc przerwana analiza długiej oferty nie każe płacić drugi raz za zdjęcia już ocenione. Zdjęcie wspólne dla kilku ofert analizowanych naraz jest oceniane raz. Zdjęcia, na które zabrakło czasu, wracają jako „bez oceny” z podanym powodem.",
      "Oferta bez tytułu nie jest analizowana — bez tytułu nie da się sprawdzić marek wyłączonych z analizy.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-11-16-szybsza-praca-przy-duzych-listach",
    date: "2026-11-16",
    area: "Cała aplikacja",
    title: "Szybsza praca przy dużych listach — przeglądarka nie powinna się już zawieszać",
    items: [
      "Analiza zaśmieconych ofert: miniatury i zdjęcia po rozwinięciu oferty wczytują się w mniejszej wersji zamiast w pełnym rozmiarze. To była główna przyczyna zawieszania się i zamykania karty przy setkach zdjęć. Ocena modelem i usuwanie działają na oryginałach, tak jak wcześniej.",
      "Zaznaczanie zdjęć i ofert w Analizie zaśmieconych ofert oraz wpisywanie tytułów w Optymalizacji tytułów działa płynnie także przy setkach wierszy.",
      "Długie listy (Optymalizacja tytułów — po 100, Kopiowanie, Opisy, Dodatkowe akapity — po 50) pokazują się porcjami; resztę odsłania „Pokaż kolejne” albo „Pokaż wszystkie”. Zaznaczenia, liczniki, zapis i eksport zawsze obejmują całą listę, nie tylko pokazaną część.",
    ],
    note: "Przeładuj stronę (F5), żeby zmiana zadziałała. Jeśli przeglądarka nadal się zawiesza — napisz, w której zakładce i przy ilu ofertach.",
  },
  {
    id: "2026-11-13-pewniejsze-polaczenie-z-allegro",
    date: "2026-11-13",
    area: "Cała aplikacja",
    title: "Połączenie z Allegro: mniej fałszywych błędów i zawieszonych operacji",
    items: [
      "Tytuły: gdy Allegro odpowie, że zapis jest jeszcze w toku, czekamy i sprawdzamy tytuł w ofercie, zamiast pokazywać „błąd”. O wyniku zawsze decyduje tytuł odczytany z Allegro.",
      "Wyłączanie ofert i przywracanie stanów: chwilowy brak odpowiedzi Allegro przy sprawdzaniu wyniku nie przerywa już całej operacji. Oferty bez potwierdzenia są oznaczone „bez potwierdzenia”, a oferta po wyzerowaniu stanu jest mimo to kończona.",
      "Zawieszone połączenie z Allegro jest przerywane po 30 sekundach — wcześniej potrafiło zablokować całą paczkę do limitu czasu i raport ginął.",
      "Sesja konta Allegro odświeża się wcześniej (6 minut przed wygaśnięciem) i także wtedy, gdy Allegro odrzuci token przed czasem. Dwa równoczesne odświeżenia nie wchodzą sobie w drogę, więc rzadziej trzeba logować konto ponownie.",
      "Zdjęcia: komunikat „zdjęcia są bez zmian” pojawia się tylko wtedy, gdy potwierdza to porównanie z galerią sprzed zapisu; w innym razie zapis jest „niepotwierdzony”. Podmiana zdjęcia pokazuje też zastrzeżenia zgłoszone przy zapisie.",
    ],
    note: "Przeładuj stronę (F5). Komunikat „sesja jest właśnie odświeżana — spróbuj ponownie za chwilę” oznacza, że wystarczy ponowić po kilku sekundach.",
  },
  {
    id: "2026-11-13-kopiowanie-bez-dubli",
    date: "2026-11-13",
    area: "02 · Kopiowanie ofert",
    title: "Kopiowanie: mniej okazji do zdublowania oferty",
    items: [
      "Gdy Allegro nie odpowie jednoznacznie na utworzenie oferty (błąd serwera, zerwane połączenie, brak odpowiedzi), oferta dostaje status „Nie wiadomo, czy powstała” zamiast „Błąd”. Taka oferta mogła powstać, więc nie trafia do „Ponów tylko nieudane” i jest pomijana przy kolejnym „Kopiuj”.",
      "Przy takim wyniku od razu sprawdzamy konto docelowe i podajemy numery ofert o tej samej nazwie — widać, czego szukać w panelu Allegro.",
      "„Przerwij” przy realnym kopiowaniu kończy bieżącą paczkę i nie zaczyna następnej. Wcześniej przerwana paczka i tak dobiegała do końca po stronie serwera, a numery nowych ofert ginęły z raportu.",
      "Numery utworzonych ofert zapisują się w dzienniku kopii po każdej ofercie, a nie po całej paczce — „Duplikaty ofert” rozpoznają je jako utworzone w ofertatorze także wtedy, gdy paczka została ucięta.",
    ],
    note: "Przeładuj stronę (F5). Ofertę „Nie wiadomo, czy powstała” sprawdź na koncie docelowym; dopiero gdy jej tam nie ma, zaznacz „Kopiuj ponownie mimo to”.",
  },
  {
    id: "2026-11-12-opisy-bezpieczniejsze-zapisy",
    date: "2026-11-12",
    area: "05 · Edycja opisów, 07 · Dodatkowe akapity",
    title: "Opisy i bloki: pewniejsze wyniki zapisu, praca nie ginie po zmianie zakładki",
    items: [
      "Gdy Allegro nie odpowie jednoznacznie na zapis opisu (błąd serwera albo zerwane połączenie), sprawdzamy ofertę odczytem: zapisany opis jest „zapisany”, a niepewny — „niepotwierdzony”. Wcześniej taki zapis wyglądał jak odrzucony, choć mógł dojść.",
      "Dodatkowe akapity: blok dodany przy takim błędzie trafia do ewidencji jako „niepotwierdzony” — da się go sprawdzić i wycofać. „Sprawdź ponownie” rozpoznaje też zmienioną wersję bloku: taki wpis trafia „do weryfikacji” zamiast zwalniać blok do ponownego dodania.",
      "Edycja opisów: podgląd, raport zapisu i lista do „Przywróć poprzednie opisy” zostają po przejściu do innej zakładki; zapis rozpoczęty przed wyjściem kończy się w tle.",
      "„Przywróć poprzednie opisy” nie nadpisze opisu, który zmienił się po podglądzie przywracania (np. dodany blok) — taka oferta zostaje pominięta.",
      "Drobne: zamiana cyfr w regule nie przestawia już chronionych fraz, zmiana samych cudzysłowów jest naprawdę sprawdzana odczytem, a dwa szybkie kliknięcia „Zapisz” dają jeden zapis.",
    ],
    note: "Przeładuj stronę (F5) — bez tego „Przywróć poprzednie opisy” w otwartej karcie poprosi o F5.",
  },
  {
    id: "2026-11-12-poprawki-po-przegladzie",
    date: "2026-11-12",
    area: "Cała aplikacja",
    title: "Poprawki po przeglądzie: bezpieczniejsze zapisy masowe i ponawianie",
    items: [
      "Edycja opisów: „Ponów” po przywracaniu opisów ponawia przywracanie. Wcześniej otwierało zapis edycji i mogło nadpisać dopiero co przywrócony opis.",
      "Od 25 ofert trzeba wpisać ich liczbę, żeby potwierdzić: zapis opisów, usuwanie i przywracanie zdjęć w „Analizie zaśmieconych ofert” oraz „Zakończ ponownie” w „Duplikatach” (ten przycisk ma teraz okno potwierdzenia).",
      "Duplikaty: gdy listy wyjątków nie uda się odczytać, „Zapisz” jest zablokowane — pusta lista nie nadpisze zapisanej. Nieudane przełączenie konta przy „Sprzątaj” nie zostawia już skanu w zawieszeniu.",
      "Dodatkowe akapity: „Sprawdź ponownie” działa także przy ponad 50 niepotwierdzonych wpisach.",
      "Tytuły: gdy połączenie z Allegro zerwie się w trakcie zapisu, tytuły już zapisane zachowują swój status zamiast „błąd”. Wklejony wiersz bez tabulatora zaczynający się od liczby („1000 ml krem…”) nie traci już początku tytułu.",
      "Analiza zaśmieconych ofert: okno z kosztem pojawia się od 5 ofert; po „Przerwij” i szybkim ponownym starcie przycisk „Przerwij” nadal działa.",
      "Pliki CSV: tekst zaczynający się od =, +, - lub @ dostaje apostrof, żeby Excel nie potraktował go jak formuły.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-11-10-zasmiecone-zdjecia-z-opisem",
    date: "2026-11-10",
    area: "04 · Analiza zaśmieconych ofert",
    title: "Infografiki z opisu oferty dają się wreszcie usunąć, nowy przycisk „Zaznacz wszystkie”",
    items: [
      "Przyczyna: Allegro trzyma w galerii każde zdjęcie, które jest użyte w opisie oferty. Usunięcie takiej infografiki z samej galerii Allegro przyjmowało, ale od razu dokładało ją z powrotem na koniec — dlatego część ofert „nie chciała się usunąć”.",
      "Teraz zaznaczone zdjęcie, które jest też w opisie, znika z galerii i z opisu jednym zapisem. Tekst opisu zostaje; znika tylko obraz (a sekcja, w której był sam obraz). Podgląd zmian pokazuje, ile zdjęć zniknie z opisu, a raport — czy Allegro to potwierdziło.",
      "Przed zmianą robiona jest kopia galerii i opisu. „Przywróć poprzednie zdjęcia” cofa oba — opis tylko wtedy, gdy nikt go w międzyczasie nie zmienił.",
      "Gdy opis składałby się wyłącznie z usuwanych zdjęć, opisu nie zmieniamy, a raport mówi wprost, że te zdjęcia zostaną.",
      "Nowy przycisk „Zaznacz wszystkie” w pasku usuwania zaznacza wszystkie zdjęcia ocenione jako naruszenie (bez niepewnych i bez oceny).",
    ],
    note: "Usuwanie działa po nowemu od razu, także w karcie otwartej przed aktualizacją. Przycisk „Zaznacz wszystkie” pojawi się po przeładowaniu strony (F5) — przed F5 zrób eksport XLSX wyników.",
  },
  {
    id: "2026-11-09-ean-zdjecia-z-opisem",
    date: "2026-11-09",
    area: "09 · Zmiana zdjęć po EAN",
    title: "Stare zdjęcia nie wracają już do galerii — zdjęcia w opisie zmieniają się razem z nią",
    items: [
      "Przyczyna błędu: Allegro trzyma w galerii każde zdjęcie, które jest użyte w opisie oferty. Gdy zmienialiśmy samą galerię, stare zdjęcie (np. tył opakowania) wracało na jej koniec, a w opisie zostawały stare zdjęcia.",
      "Teraz galeria i zdjęcia w opisie zapisują się razem. Zdjęcie z opisu dostaje nowe zdjęcie z tej samej pozycji galerii (nowy przód za stary przód). Gdy nowych zdjęć jest mniej niż starych, nadmiarowe znikają z opisu. Tekst opisu zostaje nietknięty.",
      "Opcja „Zmień też zdjęcia w opisie” jest przy wyborze trybu i jest domyślnie włączona — działa także przy „Zastąp całą galerię”. Po jej wyłączeniu podgląd pokazuje z pieczątką „O”, które zdjęcia zostaną w galerii przez opis.",
      "Przy każdej ofercie widać zdjęcia z opisu przed i po zmianie. Przed zapisem robiona jest też kopia opisu, a „Cofnij” w historii przywraca galerię i opis razem.",
    ],
    note: "Przeładuj stronę (F5). Oferty poprawione wcześniej tylko w galerii (stary tył na końcu) można przejść jeszcze raz — zacznij od jednej oferty i sprawdź ją w Allegro.",
  },
  {
    id: "2026-11-05-nowe-duble",
    date: "2026-11-05",
    area: "Duplikaty ofert",
    title: "Duplikaty: nowe duble wykrywane same, licznik w menu",
    items: [
      "Ofertator sam sprawdza wszystkie konta co 10 minut, gdy jest otwarty w przeglądarce, i raz w nocy. Każdy nowy dubel — także oferta wystawiona poza ofertatorem — trafia na listę „Nowe duble” na górze „Duplikatów”, a przy „Duplikatach ofert” w menu pojawia się licznik.",
      "Przy każdym dublu widać konto, oferty z datą utworzenia i sygnaturą, która oferta jest nowa oraz źródło: „Z ofertatora (kopiowanie)” albo „Zewnętrzne”.",
      "„Sprzątaj” przełącza konto i skanuje oferty tej grupy w „Skanie konta” — dalej jak zwykle: podpowiedź, „Tryb próbny”, zamknięcie z kopią. „Przejrzane” zdejmuje dubel z licznika, a posprzątany dubel znika z niego sam.",
      "Obecne duble są punktem startu — lista pokazuje tylko to, co powstanie od teraz. Do sprzątania istniejących służy panel „Duble na wszystkich kontach”.",
    ],
    note: "Przeładuj stronę (F5). Pierwsze sprawdzenie odbywa się kilkanaście sekund po otwarciu ofertatora i tylko zapamiętuje obecny stan. Konto bez zbudowanego indeksu ofert nie jest sprawdzane.",
  },
  {
    id: "2026-11-04-sprawdz-klucz-api",
    date: "2026-11-04",
    area: "Cała aplikacja",
    title: "Ustawienia: przycisk „Sprawdź klucz”",
    items: [
      "W Ustawieniach (koło zębate) przy kluczu Anthropic jest przycisk „Sprawdź klucz”. Aplikacja pyta Anthropic tym kluczem, którego naprawdę używa, i pokazuje, czy klucz działa oraz czy dostępne są modele Haiku 5.5 i Sonnet 5.5. Sprawdzenie nic nie kosztuje, a klucz nie jest pokazywany.",
      "Saldo konta Anthropic sprawdza dopiero płatna ocena — jeśli go zabraknie, komunikat oceny powie o tym wprost.",
    ],
    note: "Przeładuj stronę (F5), żeby zobaczyć przycisk.",
  },
  {
    id: "2026-11-04-miniatury-skan-bez-zawieszenia",
    date: "2026-11-04",
    area: "08 · Poprawa miniatur",
    title: "Skan wielu kont nie zawiesza się już na sprawdzaniu zdjęć",
    items: [
      "Gdy w trakcie skanu na koncie przybywało albo ubywało ofert, Allegro potrafiło oddać tę samą ofertę na dwóch stronach listy. Skan stawał wtedy na „Zdjęcia (piksele)” tuż przed końcem i nie przechodził do galerii.",
      "Powtórzona oferta jest teraz liczona raz, a skan idzie dalej. Pod przyciskiem skanu pojawia się informacja, ile ofert przyszło dwa razy — tyle samo nowych ofert mogło się nie załapać i sprawdzi je kolejny skan.",
    ],
    note: "Przeładuj stronę (F5) przed kolejnym skanem.",
  },
  {
    id: "2026-11-04-duplikaty-sprzatanie",
    date: "2026-11-04",
    area: "Duplikaty ofert",
    title: "Duplikaty: sprzątanie dubli z panelu wszystkich kont i nowe zasady wyboru",
    items: [
      "W panelu „Duble na wszystkich kontach” przy każdym koncie jest przycisk „Sprzątaj”. Przełącza konto i od razu skanuje w „Skanie konta” oferty z grup twardych — dalej działa jak zwykle: podpowiedzi, „Tryb próbny”, zamknięcie z kopią i sprawdzeniem w Allegro, możliwość przywrócenia.",
      "Nowa kolejność wyboru oferty, która zostaje: sprzedane, potem obserwujący, promowanie (wyróżnienie), wizyty, a na końcu starsza oferta. Dzięki temu remis rzadziej zostawia grupę bez podpowiedzi. Przy każdej ofercie widać datę utworzenia i promowanie.",
      "Podpowiedź nie zostawia oferty, która nie jest na pewno aktywna, a brak danych blokuje ją tylko wtedy, gdy są potrzebne do wyboru.",
      "Dokładniejsze wykrywanie: inna pojemność lub filtr („SPF 30 50 ml” i „SPF 50 50 ml”) trafia do weryfikacji, rozpoznawane są zestawy typu „100ml+krem”, „2-pack”, „duo”, „coffret”, „z kosmetyczką”, a „opakowanie 50 ml” i „paleta cieni” nie są już brane za zestaw. EAN z samych zer i oferty z kilkoma produktami nie dają czystego duplikatu.",
    ],
    note: "Przeładuj stronę (F5). Nic nie jest kończone automatycznie — zaznaczenie zawsze zatwierdza się ręcznie w „Skanie konta”.",
  },
  {
    id: "2026-11-04-miniatury-rygor-sedzia",
    date: "2026-11-04",
    area: "08 · Poprawa miniatur",
    title: "Surowsza ocena miniatur: dokładniejszy model i sprawdzanie treści białych miniatur",
    items: [
      "Galerie ocenia teraz domyślnie Claude Sonnet 5.5. Tańszy Haiku 5.5 mylił się na galeriach z aranżacjami: nadruk na pudełku brał za doklejony napis, a zdjęcia gąbek na fioletowym tle za packshot. Przez to zamiast przestawić zdjęcie produktu na bieli na 1. miejsce proponował obróbkę aranżacji. Ocena jednej galerii kosztuje teraz ok. $0,008 zamiast ok. $0,0004.",
      "Nowy przycisk „Sprawdź treść miniatur…”: miniatury, które piksele uznały za białe, ogląda tanio model — szuka aranżacji, próbek koloru, napisów i zdjęć innego produktu na białym tle. Wcześniej takie oferty dostawały „OK” bez patrzenia na treść. Oferty z zastrzeżeniem trafiają od razu do „Do oceny modelem”.",
      "Zaostrzone zasady: zdjęcia ze sceną, aranżacją albo kilkoma sztukami w kadrze nie są już obrabiane na miniaturę, a na 1. miejsce trafia tylko zdjęcie, na którym model na pewno widzi produkt z oferty. Gdy w galerii nie ma takiego zdjęcia, oferta idzie do karty produktu albo „wymaga zdjęcia”.",
    ],
    note: "Przeładuj stronę (F5). Wyniki ocen sprzed zmiany są w pamięci ocen Haiku — przy kolejnym skanie sędzia (Sonnet) oceni galerie od nowa, więc koszt pierwszej oceny będzie pełny.",
  },
  {
    id: "2026-11-03-duble-wszystkie-konta",
    date: "2026-11-03",
    area: "Duplikaty ofert",
    title: "Duplikaty: duble na wszystkich kontach naraz",
    items: [
      "Na górze „Duplikatów” jest nowy panel „Duble na wszystkich kontach”. Przycisk „Policz duble” w kilka sekund pokazuje duble na każdym koncie: ile jest grup, ile ofert jest nadmiarowych i ile przypadków trzeba ocenić ręcznie.",
      "Dubel twardy to dwie aktywne oferty tego samego produktu (ten sam EAN) na jednym koncie, bez zestawu i bez różnicy wariantu w tytule. Dubel prawdopodobny wymaga oceny: zestaw albo inny wariant przy tym samym EAN-ie, albo brak EAN-u przy tej samej karcie produktu, sygnaturze lub miniaturze.",
      "Ten sam produkt na różnych kontach nie jest dublem. Osobno widać produkty, które mają 3 lub więcej aktywnych ofert na różnych kontach — Allegro liczy limit 2 ofert tego samego produktu w podkategorii na całą firmę, niezależnie od liczby kont.",
      "„Dociągnij daty” odczytuje z Allegro, kiedy powstała każda oferta z grupy, i pokazuje odstęp między dublami. Wynik można pobrać do pliku CSV.",
      "Panel tylko liczy i pokazuje — niczego nie zaznacza ani nie kończy. Wynik jest tak aktualny jak indeks ofert z „Zmiany zdjęć po EAN”.",
    ],
    note: "Przeładuj stronę (F5). Konta bez zbudowanego indeksu są oznaczone jako „niezbudowany” — ich dubli raport nie widzi.",
  },
  {
    id: "2026-11-03-czyszczenie-zdjecia-z-karty",
    date: "2026-11-03",
    area: "Analiza zaśmieconych ofert",
    title: "Zdjęcia z karty produktu oznaczone i pomijane przy usuwaniu",
    items: [
      "Zdjęcie w galerii, które pochodzi z karty produktu Allegro, ma znacznik „Z KARTY PRODUKTU” i nie da się go zaznaczyć do usunięcia. Allegro i tak przywraca takie zdjęcie na koniec galerii po każdym zapisie, więc wcześniej usuwanie kończyło się „niepotwierdzone”, a kolejność zdjęć w ofercie się zmieniała.",
      "Takie zdjęcia nie są już zaznaczane automatycznie, nawet gdy model uzna je za infografikę. Pozostałe zaznaczone zdjęcia oferty usuwają się normalnie.",
      "Jeśli zdjęcie z karty było zaznaczone wcześniej, raport mówi wprost, że je pominięto. Zmienić je można tylko w karcie produktu w katalogu Allegro.",
    ],
    note: "Przeładuj stronę (F5) i wczytaj zdjęcia ofert ponownie — znacznik pojawia się po wczytaniu galerii.",
  },
  {
    id: "2026-11-02-oferty-z-wznawianiem",
    date: "2026-11-02",
    area: "Oferty z wznawianiem",
    title: "Nowe narzędzie: oferty z wznawianiem",
    items: [
      "W grupie „Oferty na kontach” jest nowe narzędzie „Oferty z wznawianiem”. Po kliknięciu „Szukaj” pokazuje oferty ze wszystkich kont z opcją „po zakończeniu wystaw ponownie ofertę z pełną liczbą sztuk”.",
      "Tabela pokazuje konto, numer oferty (link do Allegro), tytuł, liczbę sztuk i status. Kliknij nagłówek „Konto”, żeby posortować, albo przycisk z nazwą konta, żeby zobaczyć tylko jego oferty. Przy każdym koncie widać, ile ofert znaleziono.",
      "Jeśli któreś konto ma wygasłą sesję albo Allegro zwróci błąd, komunikat jest przy tym koncie, a wyszukiwanie na pozostałych kontach idzie dalej.",
      "Narzędzie tylko odczytuje oferty i niczego w nich nie zmienia. Obejmuje oferty aktywne i szkice, bez zakończonych.",
    ],
    note: "Przeładuj stronę (F5). Pierwsze „Szukaj” musi raz odczytać każdą ofertę — na wszystkich kontach to ok. 20–30 minut. Wynik pojawia się po kolei, konto po koncie. Zostaw kartę otwartą (można przejść do innego narzędzia). Kolejne wyszukiwania trwają kilka sekund.",
  },
  {
    id: "2026-10-29-duplikaty-limit-allegro",
    date: "2026-10-29",
    area: "Duplikaty ofert",
    title: "Duplikaty: skan odporny na limit zapytań Allegro",
    items: [
      "Skan pyta Allegro spokojniej, więc rzadziej trafia na komunikat „The maximum number of queries per application has been exceeded”. 2000 ofert to ok. minuta.",
      "Gdy Allegro mimo to chwilowo ograniczy zapytania, skan sam pobierze brakujące oferty po minucie (do 3 razy) — widać to pod paskiem postępu. Nie zamykaj wtedy karty.",
      "Pod listą ofert, których nie udało się pobrać, jest przycisk „Pobierz ponownie nieudane” — dokłada je do raportu bez ponownego skanu całości.",
    ],
    note: "Przeładuj stronę (F5). Limit zapytań Allegro jest wspólny dla całego zespołu — nie uruchamiajcie kilku dużych skanów naraz.",
  },
  {
    id: "2026-10-29-duplikaty-inne-tytuly",
    date: "2026-10-29",
    area: "Duplikaty ofert",
    title: "Duplikaty: inny tytuł to nadal czysty duplikat, zamykanie bez paczek",
    items: [
      "Oferty z tym samym EAN-em, które różnią się tylko sposobem napisania tytułu, są teraz czystymi duplikatami — trafiają na górę listy, a słabsze oferty są od razu zaznaczone. Podobnie, gdy liczba albo kolor jest tylko w jednym tytule (np. „50 ml” w jednym, w drugim brak) lub gdy ceny się różnią — to widać w opisie grupy, ale nie blokuje.",
      "Do weryfikacji trafiają tylko grupy z dodatkową informacją: zestaw, gratis, „+ krem” i podobne dopiski, wielopak, a także sprzeczny wariant w tytułach (np. 50 ml i 100 ml, czerwony i różowy).",
      "„Zakończ zaznaczone” wysyła wszystko jednym poleceniem, do 200 ofert naraz — bez paczek po 20. Gdy zaznaczysz więcej, jednym kliknięciem zostawisz zaznaczone pierwsze 200.",
      "Po zamknięciu ofertator dłużej sprawdza w Allegro, czy oferty naprawdę się wyłączyły, a te jeszcze niepotwierdzone sprawdza sam przez ok. 2 minuty. Jeśli któraś dalej jest aktywna, w wyniku pojawi się przycisk „Zakończ ponownie”.",
      "„Przywróć zakończone” działa teraz także dla więcej niż 20 ofert naraz.",
    ],
    note: "Przeładuj stronę (F5) i zeskanuj oferty ponownie — wiele grup dotąd „do weryfikacji” przejdzie do czystych duplikatów. Przed pierwszym dużym zamknięciem użyj „Tryb próbny”.",
  },
  {
    id: "2026-10-27-ofertator-2-0",
    date: "2026-10-27",
    area: "Cała aplikacja",
    title: "Ofertator 2.0 — nowy wygląd",
    items: [
      "Jasny, spokojny wygląd: nawigacja i górny pasek leżą na jednym tle, a narzędzie na białym arkuszu. Pomarańcz z ikony aplikacji oznacza główną akcję ekranu i ważne liczby — reszta jest neutralna, żeby nic nie odciągało od pracy.",
      "Narzędzia w nawigacji są w trzech grupach: Treść ofert, Zdjęcia, Oferty na kontach (zamiast numerów 01–09).",
      "Konto Allegro wybiera się w jednym miejscu — w górnym pasku. Każde konto ma swój monogram i kolor (np. TM, DP), te same w Ustawieniach. Listy kont w nagłówkach zakładek zniknęły, bo robiły dokładnie to samo.",
      "Wszystkie narzędzia i przyciski działają tak jak wcześniej.",
    ],
    note: "Przeładuj stronę (F5). Wszyscy zaczynają od jasnego motywu — kto woli ciemny, przełączy go raz ikoną księżyca w prawym górnym rogu.",
  },
  {
    id: "2026-10-23-biale-tlo-bez-rozjasniania",
    date: "2026-10-23",
    area: "08 · Poprawa miniatur (także „Białe tło” w 04, 07 i 09)",
    title: "Wymiana tła modelem nie rozjaśnia już produktu",
    items: [
      "Model, który rozpoznaje produkt na zdjęciu, nie zawsze jest go pewny — np. na błyszczącym opakowaniu. Dotąd takie fragmenty były mieszane z bielą i produkt wychodził wyblakły. Teraz o tym, co jest produktem, rozstrzyga próg 50%, a produkt zostaje piksel w piksel jak w oryginale; biel dochodzi tylko na samej krawędzi.",
      "Na ciemnym tle zniknęła jasna obwódka wokół produktu.",
      "Gdy model był niepewny na większym fragmencie zdjęcia, poprawka dostaje „niską pewność” i opis „model niepewny” — sprawdź wtedy w podglądzie, czy nic nie zniknęło (np. drugi produkt w tle).",
    ],
    note: "Przeładuj stronę (F5) i przygotuj poprawki „B · wymiana tła” jeszcze raz — te sprzed zmiany są rozjaśnione. Ponowna „Ocena modelem” tych samych ofert nie kosztuje drugi raz (oceny są zapamiętane).",
  },
  {
    id: "2026-10-22-przycisk-aktualizacje",
    date: "2026-10-22",
    area: "Cała aplikacja",
    title: "Przycisk „Aktualizacje” zamiast samej ikonki",
    items: [
      "Historię zmian otwiera teraz przycisk z napisem „AKTUALIZACJE” w prawym górnym rogu, obok Ustawień (wcześniej była tam sama ikonka gwiazdek).",
      "Liczba przy napisie mówi, ile zmian pojawiło się od ostatniego otwarcia okna w tej przeglądarce. Po otwarciu okna znika, a nowe wpisy są oznaczone pieczątką „nowe”.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-22-duplikaty-podpowiedzi",
    date: "2026-10-22",
    area: "06 · Duplikaty ofert",
    title: "Duplikaty: słabsze oferty zaznaczone od razu",
    items: [
      "Po skanie ofertator sam zaznacza w każdej grupie oferty o słabszych wynikach — zostaje ta z największą sprzedażą, przy remisie z większą liczbą wizyt, potem obserwujących.",
      "Przy każdej ofercie widać pieczątkę „zostaje — najlepsze wyniki” albo „do zamknięcia” z powodem (np. „wizyty: 0 (zostaje oferta z 1)”). Każde zaznaczenie można odznaczyć.",
      "Nic nie jest zaznaczane, gdy wybór nie jest jednoznaczny: remis, brak danych sprzedażowych, zestaw albo grupa do weryfikacji — wtedy decyzja należy do Ciebie.",
      "„Zakończ zaznaczone” zamyka wszystko jednym potwierdzeniem, paczkami po 20, z postępem i przyciskiem „Przerwij”. Od 25 ofert trzeba wpisać ich liczbę.",
      "Przycisk „Zaznacz podpowiedzi” przywraca zaznaczenie ofertatora po ręcznych zmianach.",
    ],
    note: "Przeładuj stronę (F5). Zanim zamkniesz dużo ofert, użyj „Tryb próbny” i przejrzyj kilka grup.",
  },
  {
    id: "2026-10-21-next-16",
    date: "2026-10-21",
    area: "Cała aplikacja",
    title: "Nowa wersja silnika aplikacji",
    items: [
      "Aplikacja działa na nowej generacji silnika (Next.js 16, React 19) — z bieżącymi poprawkami bezpieczeństwa.",
      "Działanie wszystkich narzędzi bez zmian; sesje logowania pozostają ważne.",
      "Drobna poprawka tekstu w panelu „Białe tło”, gdy wersja na białym nie wyjdzie.",
    ],
    note: "Przeładuj stronę (F5). Gdyby coś działało inaczej niż wcześniej — daj znać od razu.",
  },
  {
    id: "2026-10-21-biale-tlo-przy-wgrywaniu",
    date: "2026-10-21",
    area: "04 · Analiza zdjęć, 07 · Dodatkowe akapity",
    title: "Propozycja białego tła przy wgrywaniu własnego zdjęcia",
    items: [
      "Gdy wgrywasz zdjęcie z dysku (podmiana zdjęcia w 04, zdjęcie bloku w 07), a jego tło nie jest białe (kolorowe, ciemne, szare, przezroczyste), ofertator od razu przygotowuje wersję na białym tle i pokazuje obie obok siebie: „Oryginał” i „Białe tło”.",
      "Ty wybierasz, którą wersję zapisać. Produkt zostaje piksel w piksel, zmienia się tylko tło — nic nie jest dorysowywane. Gdy kontrola jakości nie przejdzie, zostaje oryginał (z wyjaśnieniem).",
      "Przy podmianie miniatury (zdjęcie nr 1) domyślnie zaznaczone jest białe tło, bo tego wymaga Allegro; przy pozostałych zdjęciach — oryginał.",
      "Zdjęcia na tle sceny albo z cieniem może poprawić model segmentacji — przycisk „Spróbuj z modelem” pobiera go jednorazowo (ok. 205 MB). Wszystko dzieje się w przeglądarce, bez opłat.",
      "Zdjęcie z białym tłem wgrywa się jak dotąd, bez dodatkowego pytania.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-21-aktualizacja-bloku",
    date: "2026-10-21",
    area: "07 · Dodatkowe akapity",
    title: "Zmieniony blok można zaktualizować w ofertach",
    items: [
      "Po edycji bloku, który już jest w ofertach, w „Zastosowaniach” pojawia się „Zaktualizuj w ofertach” — w opisach podmienia się wyłącznie sekcja tego bloku, reszta opisu zostaje nietknięta.",
      "Najpierw można kliknąć „Sprawdź aktualizację bez zapisywania” — raport pokaże, co by się zmieniło, nic nie zapisując.",
      "Oferty z poprzednią wersją bloku mają przy sobie pieczątkę „poprzednia wersja bloku”. Gdy w opisie nie da się jednoznacznie odnaleźć bloku, oferta zostaje bez zmian i trafia do ręcznej decyzji.",
      "Wcześniej trzeba było blok wycofać ze wszystkich ofert i dodać od nowa.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-21-haiku-w-04-i-zabezpieczenia",
    date: "2026-10-21",
    area: "04 · Analiza zdjęć, cała aplikacja",
    title: "Tańsza pełna analiza zdjęć i dodatkowe zabezpieczenia",
    items: [
      "04: pełna analiza zdjęć (nie tylko infografiki) domyślnie używa modelu Claude Haiku 5.5 — ok. 15× taniej niż Sonnet 5. Sonnet 5 nadal można wybrać. Przejrzyj zdjęcia oznaczone jako naruszenie, zanim je usuniesz.",
      "Aplikacji nie da się już osadzić w ramce na obcej stronie (ochrona przed podszywaniem się pod przyciski).",
      "Aktualizacja silnika aplikacji z poprawkami bezpieczeństwa; usunięte dwa nieużywane, ryzykowne adresy (m.in. ten, który jednym wywołaniem kasował wszystkie konta).",
      "Ponowne zalogowanie konta Allegro nie tworzy już jego duplikatu, gdy Allegro nie poda identyfikatora konta — pojawi się komunikat zamiast.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-21-bezpieczenstwo-logowania",
    date: "2026-10-21",
    area: "Cała aplikacja",
    title: "Bezpieczeństwo logowania",
    items: [
      "Po 10 nieudanych próbach wpisania hasła logowanie z tego samego adresu jest blokowane na 15 minut.",
      "Sesja jest teraz zapisana w podpisanym ciasteczku, które wygasa po 30 dniach. Zmiana hasła aplikacji wylogowuje wszystkich.",
      "Po zalogowaniu aplikacja wraca tylko na własne strony — link z obcym adresem nie przekieruje nigdzie indziej.",
    ],
    note: "Po tej aktualizacji każdy musi raz zalogować się ponownie.",
  },
  {
    id: "2026-10-20-drobne-braki-08-09",
    date: "2026-10-20",
    area: "08 · Poprawa miniatur, 09 · Zmiana zdjęć po EAN",
    title: "Drobne braki uzupełnione (miniatury i zdjęcia po EAN)",
    items: [
      "08: publikacja poprawek trwa dalej po przełączeniu zakładki — po powrocie widać postęp i działa „Przerwij”. Oferta w trakcie publikacji nie da się zaznaczyć drugi raz, a nowy skan jest zablokowany do końca publikacji.",
      "08: nowy skan czyści zaznaczenie i wyniki publikacji z poprzedniego raportu.",
      "08: obrobione zdjęcie większe niż 4 MB jest przed wgraniem zmniejszane (jak w zakładce 09), zamiast kończyć się błędem.",
      "08: eksport (CSV/XLSX) ma kolumny ze statusem i komunikatem publikacji.",
      "08: kafelek „Do oceny modelem” i baner kosztu pokazują tę samą liczbę; baner mówi, ile ofert doszło przez „Tryb dokładny”.",
      "08: przy ofertach „wymaga zdjęcia” jest wskazówka, jak wgrać nowe zdjęcie w zakładce 09.",
      "08 i 09: okno „Cofnij” ma przycisk „Sprawdź bez zapisu” — pokazuje, ile ofert da się cofnąć, nic nie zmieniając. Serwer odmawia zapisu galerii z więcej niż 16 zdjęciami.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-20-drobne-braki-01-03",
    date: "2026-10-20",
    area: "01 · Optymalizacja tytułów, 02 · Kopiowanie ofert, 03 · Wyłączanie ofert",
    title: "Drobne braki uzupełnione (tytuły, kopiowanie, wyłączanie)",
    items: [
      "01: przed optymalizacją modelem ponad 25 tytułów pojawia się okno z liczbą tytułów i szacowanym kosztem. W trakcie można kliknąć „Przerwij” — tytuły, do których jeszcze nie doszło, nie są wysyłane (i nic za nie nie płacisz). Na koniec komunikat podaje osobno gotowe, nieudane i przerwane.",
      "03: zakończenie, trwałe wyłączenie i przywracanie stanów dla 25 ofert lub więcej wymaga wpisania liczby ofert w oknie potwierdzenia.",
      "03: wynik można wyeksportować (CSV/XLSX) — z wynikiem dla każdej oferty — a oferty z błędem albo bez potwierdzenia ponowić jednym przyciskiem (pole z numerami zostaje bez zmian).",
      "03: „Trwałe wyłączenie” mówi osobno, dla ilu ofert Allegro nie potwierdziło zakończenia (stan wyzerowano, ale oferta mogła nie zostać zakończona).",
      "02: wynik kopiowania można wyeksportować do CSV — numer oferty źródłowej obok numeru nowej oferty. Przy dużej paczce aktywacja nie przekracza już limitu czasu, więc numery utworzonych ofert nie giną z raportu.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-20-drobne-braki-04-07",
    date: "2026-10-20",
    area: "04 · Analiza zdjęć, 05 · Edycja opisów, 06 · Duplikaty, 07 · Dodatkowe akapity",
    title: "Drobne braki uzupełnione",
    items: [
      "04: problem z kontem Anthropic (klucz, brak środków) zatrzymuje analizę od razu z jednym komunikatem, zamiast oznaczać każdą ofertę jako „nie sprawdzono”. Wczytywanie zdjęć można przerwać, a oferty, których nie wczytano, są widoczne z przyciskiem ponowienia.",
      "04: podmiana zdjęcia sprawdza plik (format, wymiary) PRZED wgraniem do Allegro; podmiana zdjęcia w opisie odmawia, gdy opis zmienił się w międzyczasie. Eksport pokazuje „NIE SPRAWDZONO” przy ofertach bez analizy.",
      "05: raport zapisu można wyeksportować do CSV/XLSX. Słowa zawierające nazwę koloru w środku (np. „kremowy” w innym słowie) nie blokują już zapisu. Zamiana z wyrażeniem regularnym obsługuje $1–$9.",
      "06: „Przywróć zakończone” najpierw pokazuje, co zostanie przywrócone, a po zapisie sprawdza stan w Allegro i wpisuje to do dziennika. Przywrócone oferty wracają do raportu, a przycisk nie wyśle polecenia drugi raz. Wynik zamykania można wyeksportować (CSV/XLSX).",
      "06: dodatkowe słowa „zestawu” z ustawień chronią też przy zamykaniu; skan całego konta blokuje przycisk od pierwszej chwili.",
      "07: oferty „niepotwierdzone” można sprawdzić ponownie jednym przyciskiem (sam odczyt); brak odpowiedzi serwera nie jest już zgłaszany jako błąd, tylko jako stan nieznany.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-20-zdjecia-mniej-niepotwierdzonych",
    date: "2026-10-20",
    area: "04 · Analiza zdjęć, 08 · Poprawa miniatur, 09 · Zmiana zdjęć po EAN",
    title: "Mniej fałszywych „niepotwierdzone” przy zdjęciach",
    items: [
      "Allegro potrafi zostawić w galerii stare zdjęcie (zwykle z karty produktu) na końcu listy. Usuwanie i przywracanie zdjęć kończy się wtedy „usunięto” / „przywrócono” z żółtą informacją, a nie fałszywym „niepotwierdzone”.",
      "Gdy zaznaczone do usunięcia zdjęcie samo wraca do galerii, raport mówi wprost, że Allegro je przywraca i ponawianie nic nie da — taka oferta nie trafia do „Ponów”.",
      "Lista zdjęć oferty w zakładce 04 po usunięciu i podmianie pokazuje to, co faktycznie jest w Allegro; zdjęcie zostawione przez Allegro ma pieczątkę „zostawione przez Allegro (karta produktu)”.",
      "Zakładki 08 i 09: komunikat o dołożonym zdjęciu mówi prawdę — to poprzednie zdjęcie zostawione na końcu galerii, a nie „kopia z bazy”.",
      "Zakładka 09, krok 3: zdjęcia z karty produktu są widoczne obok galerii i oznaczone literą „K”.",
      "Ponowienie tej samej zmiany nie dopisuje kolejnych identycznych kopii zdjęć — kopia sprzed pierwszej zmiany nie wypada z historii.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-19-bezpieczniejsze-zapisy",
    date: "2026-10-19",
    area: "Cała aplikacja",
    title: "Bezpieczniejsze zapisy: opisy, tytuły, duplikaty, stany magazynowe i kopiowanie",
    items: [
      "04 · Analiza zdjęć: raport, zaznaczenia i lista „Przywróć” zostają po przejściu do innej zakładki, a rozpoczęta analiza lub usuwanie biegnie dalej — po powrocie widać postęp i działa „Przerwij”.",
      "05 · Edycja opisów: zapis nie nadpisze już zmian zrobionych w Allegro po podglądzie (np. dodanego bloku z zakładki 07) — taka oferta jest pomijana z prośbą o odświeżenie podglądu. Po zapisie Ofertator czyta opis z Allegro; gdy się nie zgadza, oferta dostaje „niepotwierdzone”. Zapis da się przerwać.",
      "05 · „Przywróć poprzednie opisy” obejmuje tylko oferty zapisane w tej sesji, najpierw pokazuje podgląd (która kopia, ile się zmieni), a przed przywróceniem zapisuje kopię bieżącego opisu.",
      "01 · Tytuły: chwilowy limit zapytań Allegro nie daje już fałszywego „błąd”, po zapisie tytuł jest sprawdzany odczytem („niepotwierdzone”, gdy się nie zgadza), a stary tytuł trafia do kopii.",
      "06 · Duplikaty: ostrzeżenie o dużej części konta nie zamyka już okna po cichu. Gdy zaznaczysz WSZYSTKIE oferty jednego EAN-u, karta grupy i okno potwierdzenia ostrzegają, że produkt zniknie ze sprzedaży — trzeba to świadomie potwierdzić.",
      "03 · Wyłączanie: ponowne „Trwałe wyłączenie” nie nadpisuje kopii stanów zerem — „Przywróć stany magazynowe” wraca do prawdziwej ilości; duże przywracanie mieści się w czasie.",
      "02 · Kopiowanie: oferty skopiowane w tej sesji na to samo konto są pomijane przy kolejnym „Kopiuj” (żeby nie powstały duplikaty), „Ponów tylko nieudane” nie czyści pola z ID, tryb próbny niczego nie wgrywa na konto docelowe, a błąd przy aktywacji nie gubi numerów utworzonych ofert.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-14-podmiana-zdjecia-poprawka",
    date: "2026-10-14",
    area: "04 · Analiza zaśmieconych ofert",
    title: "Podmiana zdjęcia: koniec fałszywego błędu „odczyt nie potwierdził”",
    items: [
      "Gdy Allegro przyjmie nowe zdjęcie, ale zostawi w galerii poprzednie (przesuwa je na koniec — zwykle to zdjęcie z karty produktu, którego z oferty nie da się usunąć), podmiana kończy się teraz „Podmieniono” z żółtą informacją, a nie czerwonym błędem.",
      "Lista zdjęć oferty w zakładce od razu pokazuje to, co faktycznie jest w Allegro — łącznie z zostawionym zdjęciem.",
      "Gdy Allegro naprawdę nie zapisze zmiany, nadal pojawia się błąd z prośbą o sprawdzenie oferty.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-14-miniatury-publikacja",
    date: "2026-10-14",
    area: "08 · Poprawa miniatur",
    title: "Poprawki miniatur można opublikować w Allegro",
    items: [
      "W raporcie przy każdej poprawce „gotowe do akceptacji” jest pole „do publikacji”, a nad raportem przyciski „Zaznacz wszystkie gotowe” i „Opublikuj zaznaczone”. Nic nie publikuje się samo.",
      "Przed zapisem okno podsumowania (ile ofert, jakie poprawki, ile kont), opcjonalna notatka, a od 25 ofert trzeba wpisać ich liczbę. „Sprawdź bez zapisu” sprawdza, czy galerie w Allegro są nadal takie jak w skanie — bez żadnej zmiany.",
      "Zmiana kolejności przestawia zdjęcia; wymiana tła wgrywa nowe zdjęcie na konto oferty i stawia je na 1. miejscu — oryginał zostaje w galerii. Zmieniana jest wyłącznie lista zdjęć.",
      "Ofertator czyta każdą ofertę przed zapisem: jeśli jej galeria zmieniła się od skanu, oferta jest pomijana. Po zapisie sprawdza, czy Allegro ma dokładnie wysłane zdjęcia w tej kolejności — inaczej oferta dostaje „niepotwierdzone”.",
      "Pod raportem „Historia publikacji” z „Cofnij” dla jednej oferty albo całej operacji (historia wspólna z zakładką 09).",
      "Przy okazji: aplikacja rzadziej odpytuje bazę danych (lista kont i klucz Anthropic są chwilę pamiętane), co wyraźnie zmniejsza zużycie limitu Upstash.",
    ],
    note: "Przeładuj stronę (F5). Obrobione zdjęcia (wymiana tła) żyją tylko w otwartej karcie — publikuj w tej samej karcie, w której przygotowałeś poprawki.",
  },
  {
    id: "2026-10-13-miniatury-tyl-opakowania",
    date: "2026-10-13",
    area: "08 · Poprawa miniatur",
    title: "Tył opakowania nie może już zostać miniaturą",
    items: [
      "Model rozróżnia teraz przód i tył produktu. Zdjęcie tyłu opakowania (skład, instrukcja, kod kreskowy) dostaje osobny typ „tył opakowania” i nigdy nie jest proponowane na miniaturę ani do wymiany tła.",
      "Wcześniej tył saszetki potrafił trafić do poprawek jako „gotowe do akceptacji”. Na tym samym przykładzie (szampon L’Oréal Dream Long) model wskazuje teraz tył poprawnie, a jako miniaturę proponuje front na białym tle.",
      "Opis kandydata brzmi jednoznacznie, np. „Zdjęcie 3 (packshot) jest na białym tle…” — zamiast mylącego „Zdjęcie 2 to samo opakowanie”.",
    ],
    note: "Wcześniejsze oceny modelu nie wiedziały nic o tyle opakowania, więc są nieważne — przy następnym „Oceń modelem…” oferty zostaną ocenione ponownie (płatnie; koszt pokaże okno przed startem). Przygotowanych wcześniej poprawek nie akceptuj — przeskanuj konto jeszcze raz.",
  },
  {
    id: "2026-10-13-wszystko-szybciej",
    date: "2026-10-13",
    area: "Wszystkie narzędzia",
    title: "Pozostałe narzędzia też działają kilka razy szybciej",
    items: [
      "01 · Tytuły: AI poprawia 8 tytułów naraz zamiast 3, a zapis w Allegro idzie kilkoma paczkami jednocześnie (w każdej po 5 ofert naraz).",
      "02 · Kopiowanie: oferty z paczki kopiują się po 3 naraz; przebieg 30 ofert to 3 żądania zamiast 6.",
      "03 · Wyłączanie: przy dużych listach (ponad 1000 ofert) wszystkie paczki są wysyłane i sprawdzane jednocześnie. Kopia stanów przed „Trwałym wyłączeniem” czyta stany szybciej, więc mniej ofert zostaje bez kopii.",
      "05 · Opisy: podgląd liczy kilka ofert naraz (8 bez AI, 5 z AI), zapis i przywracanie też idą równolegle. Kopie opisów są teraz trzymane osobno dla każdej oferty — zapis jest szybszy, a duży przebieg nie wypycha kopii z tego samego przebiegu.",
      "06 · Duplikaty: skan pobiera kilka porcji ofert jednocześnie — duże konto sprawdza się kilka razy szybciej. Wyniki są identyczne jak wcześniej.",
      "07 · Dodatkowe akapity, 08 · Poprawa miniatur, 09 · Zmiana zdjęć po EAN: oferty w paczce (w 09 — konta) przetwarzane równolegle.",
      "Koszty AI się nie zmieniają — te same wywołania, tylko w krótszym czasie. Wszystkie zabezpieczenia (tryb próbny, potwierdzanie odczytem z Allegro, kopie przed zmianą) działają jak wcześniej.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-13-analiza-szybciej",
    date: "2026-10-13",
    area: "04 · Analiza zaśmieconych ofert",
    title: "Analiza i usuwanie infografik kilka razy szybciej",
    items: [
      "Analiza sprawdza teraz do 12 ofert jednocześnie zamiast jednej po drugiej. Koszt się nie zmienia — te same zdjęcia, ta sama liczba wywołań modelu, tylko w krótszym czasie.",
      "Gdy konto Anthropic zgłosi limit zapytań, analiza sama zwalnia, a potem wraca do pełnej prędkości. Wyniki są kompletne; na końcu pojawi się o tym informacja.",
      "Pojedynczy błąd serwera nie przerywa już całej analizy — oferta trafia na listę jako „nie sprawdzono” z przyczyną, a reszta idzie dalej.",
      "Usuwanie zdjęć idzie kilkoma paczkami naraz. Przy ofertach, w których Allegro po zapisie zostawia część zdjęć (np. z karty produktu), ofertator nie czeka już niepotrzebnie na drugą próbę — wynik „niepotwierdzone” pojawia się od razu.",
      "Lista wyników pokazuje 100 ofert naraz (przycisk „Pokaż kolejne”), dzięki czemu strona nie zwalnia przy tysiącach ofert.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-12-ean-publikacja-poprawka",
    date: "2026-10-12",
    area: "09 · Zmiana zdjęć po EAN",
    title: "Poprawka: „niepotwierdzone” przy udanej zmianie zdjęć",
    items: [
      "Gdy Allegro zapisze zdjęcia pod nieco innym adresem albo dołoży do galerii zdjęcie, które już miało w swojej bazie, oferta nie jest już oznaczana jako „niepotwierdzone”. Jeśli miniatura i kolejność naszych zdjęć się zgadzają — „zmieniono”, z informacją, ile zdjęć Allegro dołożyło.",
      "Krok 3 ostrzega, gdy wgrywane „nowe” zdjęcie jest już w galerii którejś z ofert (np. zapisane wcześniej z Allegro) — wtedy Allegro może dołożyć jego kopię zamiast potraktować je jak nowe.",
    ],
    note: "Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-12-ean-publikacja",
    date: "2026-10-12",
    area: "09 · Zmiana zdjęć po EAN",
    title: "Publikacja zmiany zdjęć na wszystkich kontach, historia i „Cofnij”",
    items: [
      "Przycisk „Opublikuj” w kroku 3 zapisuje nowe zdjęcia w zaznaczonych ofertach na wszystkich kontach naraz. Przed zapisem pokazuje podsumowanie (konta, liczba ofert, ile miniatur się zmieni); przy 25 i więcej ofertach trzeba wpisać ich liczbę.",
      "Zdjęcie jest wgrywane osobno na każde konto. Przed zmianą ofertator czyta każdą ofertę jeszcze raz — jeśli ktoś w międzyczasie zmienił jej galerię, oferta jest pomijana z komunikatem, a nie nadpisywana.",
      "Przy każdej ofercie widać wynik: „zmieniono” (potwierdzone odczytem z Allegro), „niepotwierdzone”, „galeria się zmieniła” albo błąd z opisem. Można przerwać w trakcie.",
      "Opcjonalnie to samo zdjęcie podmieni się też w opisie oferty (tylko obrazy z tym samym plikiem; tekst opisu zostaje nietknięty).",
      "Nowy krok 4 „Historia zmian”: każda publikacja z notatką (np. numer zgłoszenia BOK), wynikiem dla każdej oferty i galerią przed → po. „Cofnij” przywraca galerię sprzed zmiany — dla jednej oferty albo całej operacji. Jeśli ktoś zmienił zdjęcia po publikacji, cofnięcie pominie tę ofertę, żeby nie skasować jego pracy.",
    ],
    note: "To zapis na żywych ofertach — zacznij od jednej oferty (odznacz resztę) i sprawdź ją na Allegro. Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-12-ean-zmiana-podglad",
    date: "2026-10-12",
    area: "09 · Zmiana zdjęć po EAN",
    title: "Zmiana zdjęć: nowe zdjęcia, tryby i podgląd „przed → po” (jeszcze bez publikacji)",
    items: [
      "Przy wyniku wyszukiwania i w każdej grupie linii jest przycisk „Zmień zdjęcia”. Otwiera krok 3: oferty z tym EAN-em są czytane na żywo z Allegro (aktualna galeria, status).",
      "Dodaj nowe zdjęcia z dysku (przeciągnij albo wybierz) i wybierz tryb: nowe zdjęcie główne (stare główne znika), podmiana wskazanego zdjęcia (kliknij je w galerii), wstawienie na pozycję albo zastąpienie całej galerii.",
      "Przy każdej ofercie widać galerię przed i po zmianie. Oferty, których karta produktu Allegro blokuje zdjęcia, oraz oferty bez własnych zdjęć są oznaczone i pominięte. Oferty „prawdopodobnie ten sam produkt” nie są zaznaczane automatycznie.",
      "„Białe tło” robi wersję z czystą bielą na tym komputerze (koszt 0 zł); gdy tło zdjęcia nie jest białe, ofertator podpowie to przy miniaturze.",
      "Gdy to samo zdjęcie główne trafiłoby do ofert z różnymi EAN-ami, pojawi się ostrzeżenie do potwierdzenia.",
    ],
    note: "Na razie nic nie trafia do Allegro — przycisk „Opublikuj” zostanie włączony w kolejnym kroku (z kopią i „Cofnij”). Przeładuj stronę (F5).",
  },
  {
    id: "2026-10-09-ean-wyszukiwanie",
    date: "2026-10-09",
    area: "09 · Zmiana zdjęć po EAN",
    title: "Wyszukiwanie po ofercie i po linii produktów, szybsza budowa spisu ofert",
    items: [
      "Wklej numer albo link aukcji z dowolnego konta — zobaczysz wszystkie oferty z tym samym EAN-em na wszystkich kontach, z miniaturą, statusem i liczbą zdjęć. Oferty, które mają inne zdjęcia niż większość, są oznaczone jako „inne zdjęcia”.",
      "Oferty bez EAN-u, ale z tą samą kartą produktu albo sygnaturą, pokazujemy osobno jako „prawdopodobnie ten sam produkt — sprawdź”.",
      "Wyszukiwanie linii (np. „Essence Poutline”) grupuje warianty po EAN; można filtrować po koncie, statusie i pokazać tylko grupy z różniącymi się zdjęciami.",
      "Budowa spisu ofert jest kilka razy szybsza. Trwająca budowa sama przejdzie na nową wersję — postęp jest zachowany.",
    ],
    note: "Przeładuj stronę (F5), żeby zobaczyć wyszukiwanie. Zmiana zdjęć z poziomu ofertatora dojdzie w kolejnym kroku.",
  },
  {
    id: "2026-10-09-ean-indeks",
    date: "2026-10-09",
    area: "09 · Zmiana zdjęć po EAN",
    title: "Nowa zakładka: indeks ofert ze wszystkich kont",
    items: [
      "Pierwszy krok narzędzia do podmiany zdjęć po EAN na wszystkich kontach naraz. Allegro nie wyszukuje ofert po EAN, więc ofertator buduje własny spis ofert (aktywne i szkice) ze wszystkich zalogowanych kont.",
      "Spis tylko czyta oferty — niczego w Allegro nie zmienia. Pierwsze zbudowanie trwa dłużej (przy ok. 50 tys. ofert ok. 1,5 h), można je przerwać i wznowić. Potem spis odświeża się sam: w nocy oraz co 15 minut, gdy zakładka jest otwarta.",
      "Wyszukiwanie po numerze oferty i po linii produktów oraz sama zmiana zdjęć dojdą w kolejnych krokach.",
    ],
    note: "Przeładuj stronę (F5), wejdź w zakładkę 09 i kliknij „Zbuduj / dokończ indeks”. Zostaw kartę otwartą do końca budowy (można przejść do innej zakładki, byle nie zamykać karty).",
  },
  {
    id: "2026-10-09-ikona",
    date: "2026-10-09",
    area: "Cała aplikacja",
    title: "Własna ikona aplikacji",
    items: [
      "Karta przeglądarki, zakładki i skróty pokazują teraz ikonę Ofertatora (pomarańczowy dokument z listkiem) zamiast domyślnej kuli ziemskiej.",
    ],
    note: "Jeśli nadal widać starą ikonę, przeładuj stronę (Ctrl+F5) — przeglądarka zapamiętuje ikony dłużej niż resztę strony.",
  },
  {
    id: "2026-10-09-changelog",
    date: "2026-10-09",
    area: "Cała aplikacja",
    title: "Okno „Co nowego”",
    items: [
      "Przycisk obok koła zębatego pokazuje historię zmian w aplikacji. Kropka na przycisku oznacza zmiany od ostatniego otwarcia tego okna.",
    ],
  },
  {
    id: "2026-10-09-odmowa-tytulow",
    date: "2026-10-09",
    area: "01 · Optymalizacja tytułów",
    title: "Odmowa modelu nie trafia już do tabeli jako tytuł",
    items: [
      "Gdy model odmówi optymalizacji (zdarza się przy produktach erotycznych), oferta dostaje czytelny błąd z podpowiedzią, żeby spróbować innym modelem, np. Claude Sonnet.",
      "Wcześniej tekst odmowy mógł się pojawić w kolumnie „Tytuł nowy” jak zwykła propozycja.",
    ],
  },
  {
    id: "2026-10-09-haiku-5-5",
    date: "2026-10-09",
    area: "Cała aplikacja",
    title: "Nowy, dużo tańszy model domyślny: Claude Haiku 5.5",
    items: [
      "Wszystkie płatne funkcje domyślnie używają Claude Haiku 5.5: tytuły ok. 10× taniej, opisy AI ok. 7×, ocena miniatur ok. 8×, wyszukiwanie infografik ok. 20×.",
      "Tytuły pilnują limitu 75 znaków: za długi tytuł wraca do modelu do skrócenia (najwyżej 2 razy). Model nie może też dopisywać odcieni ani parametrów, których nie ma w oryginale.",
      "Starsze modele (Sonnet, Haiku 4.5) nadal są do wyboru na listach.",
    ],
    note:
      "Po aktualizacji przeładuj stronę (F5). Jeśli model w tytułach był kiedyś wybrany ręcznie, przeglądarka go pamięta — wybierz raz „Claude Haiku 5.5 (najtańszy)”. W wyszukiwaniu infografik Haiku 5.5 częściej oznacza czyste zdjęcie — przejrzyj zaznaczone przed usunięciem.",
  },
  {
    id: "2026-10-07-audyt",
    date: "2026-10-07",
    area: "01 · Optymalizacja tytułów · 04 · Analiza zaśmieconych ofert",
    title: "Drobne zabezpieczenia przed niepotrzebnymi kosztami",
    items: [
      "Tytuł dłuższy niż 500 znaków (np. sklejone kilka kolumn z Excela) jest odrzucany przed wysłaniem do modelu.",
      "Przed płatną optymalizacją pojawia się ostrzeżenie o wierszach bez numeru oferty — takie tytuły da się tylko skopiować, nie zapisać w Allegro.",
      "Wyniki analizy zdjęć są pamiętane osobno dla każdego zdjęcia, więc powtórna analiza tych samych zdjęć nie płaci drugi raz także przy dużych kontach.",
    ],
  },
  {
    id: "2026-10-07-miniatury-etap-2",
    date: "2026-10-07",
    area: "08 · Poprawa miniatur",
    title: "Propozycje poprawek miniatur",
    items: [
      "Dla każdej wadliwej miniatury aplikacja proponuje poprawkę: przestawienie dobrego zdjęcia na pierwsze miejsce, wymianę tła na czysto białe albo zdjęcie z karty produktu Allegro.",
      "Wymiana tła działa w Twojej przeglądarce i jest darmowa. Przy trudnych zdjęciach (sceny, cienie) można jednorazowo pobrać model do wycinania tła (ok. 180 MB).",
      "Każda propozycja przechodzi kontrolę jakości: gotowa, do weryfikacji albo „wymaga zdjęcia”. Nic nie trafia jeszcze do Allegro — publikacja to kolejny etap.",
      "Przełącznik „Włącz płatne funkcje” (domyślnie wyłączony): bez niego skan jest całkowicie darmowy.",
      "Skan bardzo dużego konta nie zawiesza się już w połowie.",
    ],
  },
  {
    id: "2026-10-06-miniatury-etap-1",
    date: "2026-10-06",
    area: "08 · Poprawa miniatur",
    title: "Nowa zakładka: Poprawa miniatur",
    items: [
      "Wyszukuje oferty, których pierwsze zdjęcie łamie zasady Allegro: tło inne niż białe, napisy i nakładki, zła kolejność zdjęć, za mała rozdzielczość.",
      "Tylko odczyt — zakładka niczego nie zmienia w ofertach. Oferty NIVEA są pomijane.",
    ],
  },
  {
    id: "2026-10-02-duplikaty-wydajnosc",
    date: "2026-10-02",
    area: "06 · Duplikaty ofert",
    title: "Szybsze Duplikaty przy dużych kontach",
    items: [
      "Lista grup jest stronicowana po 50 („Pokaż kolejne 50”), miniatury ładują się lżejsze — przeglądanie tysięcy ofert jest płynne.",
      "Wyniki skanu, ustawienia i zaznaczenia zostają po przejściu do innej zakładki i z powrotem; skan trwa dalej w tle. Przeładowanie strony je czyści.",
      "Naprawione: lista ofert do „Skanuj całe konto” i „Wybierz z listy” czasem pokazywała nieaktualny stan.",
    ],
  },
  {
    id: "2026-09-30-zdjecia-usuwanie",
    date: "2026-09-30",
    area: "04 · Analiza zaśmieconych ofert",
    title: "Bezpieczniejsze usuwanie i przywracanie zdjęć",
    items: [
      "„Przywróć poprzednie zdjęcia” najpierw pokazuje podgląd w trybie próbnym i dotyczy tylko ofert zmienionych w tej sesji. Zdjęcia wracają na swoje dawne miejsca.",
      "Przed przywróceniem zapisywana jest kopia bieżącego stanu, więc i to da się cofnąć.",
      "Naprawione: podmiana zdjęcia zaraz po usunięciu innego mogła trafić w złe zdjęcie.",
    ],
  },
  {
    id: "2026-09-30-infografiki",
    date: "2026-09-30",
    area: "04 · Analiza zaśmieconych ofert",
    title: "Tryb „tylko infografiki” i zakaz analizy NIVEA",
    items: [
      "Nowy, domyślny tryb wyszukuje wyłącznie infografiki (zdjęcie produktu + tekst obok) — kilka razy taniej niż pełna analiza. Napis nadrukowany na opakowaniu nie jest infografiką.",
      "Oferty z „NIVEA” w tytule nigdy nie trafiają do analizy — są w raporcie jako „pominięte — zakaz analizy”.",
      "Oferty, których nie udało się sprawdzić, są widoczne jako „nie sprawdzono”, zamiast udawać czyste. Eksport nie oznacza już nieocenionych zdjęć jako zgodnych.",
      "Naprawione błędy przy wyborze niektórych nowszych modeli w opisach AI i tytułach.",
    ],
  },
  {
    id: "2026-09-16-bloki-galeria",
    date: "2026-09-16",
    area: "07 · Dodatkowe akapity",
    title: "Wycofanie bloku sprząta też galerię",
    items: [
      "Przy wycofywaniu bloku można (domyślnie włączone) zdjąć jego zdjęcie także z galerii oferty — wcześniej zostawało na karcie oferty.",
      "Miniatura (pierwsze zdjęcie) nigdy nie jest usuwana automatycznie, a oferta nigdy nie zostaje bez zdjęć.",
    ],
  },
  {
    id: "2026-09-16-duplikaty-audyt",
    date: "2026-09-16",
    area: "06 · Duplikaty ofert · 03 · Wyłączanie ofert",
    title: "Zamknięcie oferty potwierdzane w Allegro",
    items: [
      "Oferta jest oznaczana jako zamknięta dopiero wtedy, gdy Allegro to potwierdzi. W przeciwnym razie widać „niepotwierdzone” albo „rozbieżność” — nie fałszywy sukces.",
      "Warianty z tym samym EAN-em (inny kolor, pojemność, odcień) trafiają do ręcznej weryfikacji, zamiast wychodzić jako czysty duplikat.",
      "Raport pokazuje wizyty, sprzedane sztuki i obserwujących, a oferta z największą sprzedażą w grupie ma pieczątkę — łatwiej nie zamknąć tej „rozkręconej”.",
    ],
  },
  {
    id: "2026-09-15-akapity",
    date: "2026-09-15",
    area: "07 · Dodatkowe akapity",
    title: "Nowa zakładka: Dodatkowe akapity",
    items: [
      "Hurtowe doklejanie jednego bloku treści (zdjęcie + tekst albo sam komunikat) na górze lub na dole opisu wielu ofert.",
      "Równie hurtowe wycofanie — także gdy opisy były w międzyczasie ręcznie edytowane. Przy wątpliwościach opis zostaje nietknięty, a oferta trafia do ręcznej decyzji.",
    ],
  },
  {
    id: "2026-09-14-usuwanie-zdjec",
    date: "2026-09-14",
    area: "04 · Analiza zaśmieconych ofert",
    title: "Usuwanie zdjęć sprawdzane po zapisie",
    items: [
      "Po usunięciu zdjęć aplikacja odczytuje ofertę z Allegro i porównuje. Gdy zdjęcie nadal jest w ofercie, widać „niepotwierdzone” zamiast „usunięto”, a przycisk „Ponów nieudane i niepotwierdzone” ponawia zapis.",
    ],
  },
  {
    id: "2026-09-02-atelier-noir",
    date: "2026-09-02",
    area: "Cała aplikacja",
    title: "Nowy wygląd aplikacji",
    items: [
      "Ciemny motyw domyślnie (jasny dostępny przyciskiem słońca/księżyca), nawigacja w lewej kolumnie z numerami zakładek, konto Allegro na dole kolumny.",
      "Wszystkie funkcje i przyciski zostały na swoich miejscach w zakładkach.",
    ],
  },
  {
    id: "2026-09-02-duplikaty-nieaktywne",
    date: "2026-09-02",
    area: "06 · Duplikaty ofert",
    title: "Zakończone oferty nie wracają jako duplikaty",
    items: [
      "Oferty zakończone i szkice nie tworzą już grup duplikatów. Pod podsumowaniem skanu widać, ile takich ofert pominięto.",
    ],
  },
  {
    id: "2026-08-31-tytuly-reczne",
    date: "2026-08-31",
    area: "01 · Optymalizacja tytułów",
    title: "Ręczna edycja tytułów i import z pliku",
    items: [
      "Przycisk „Edytuj ręcznie (bez AI)” — tabela do poprawiania tytułów bez kosztów.",
      "„Importuj z pliku” (CSV, TXT, XLSX): plik z kolumnami „ID oferty” (albo „Numer oferty”) i „Tytuł”.",
    ],
  },
  {
    id: "2026-08-27-kopiowanie",
    date: "2026-08-27",
    area: "02 · Kopiowanie ofert",
    title: "Masowe kopiowanie aktywnych ofert",
    items: [
      "Kopiowanie do 30 ofert w jednym przebiegu, z paskiem postępu i „Ponów tylko nieudane”.",
      "Cennik dostawy, zwroty, rękojmię i gwarancję konta docelowego można wskazać ręcznie — oferty wychodzą aktywne, a nie jako szkice, nawet gdy ustawienia mają na kontach różne nazwy.",
      "Tryb próbny podpowiada, dlaczego oferta wyszłaby jako szkic.",
    ],
  },
  {
    id: "2026-08-24-zabezpieczenia",
    date: "2026-08-24",
    area: "Cała aplikacja",
    title: "Tryb próbny i zapis paczkami",
    items: [
      "Wyłączanie ofert działa domyślnie w trybie próbnym — zmiana następuje dopiero po potwierdzeniu.",
      "Zapis tytułów idzie paczkami, a oferty, do których nie zdążono, są jasno oznaczone.",
      "Edycja opisów: przy ofercie wstrzymanej przez ochronę wariantu można zaznaczyć „Zapisz mimo utraty chronionej frazy”.",
    ],
  },
  {
    id: "2026-08-14-duplikaty",
    date: "2026-08-14",
    area: "06 · Duplikaty ofert · 03 · Wyłączanie ofert",
    title: "Nowa zakładka: Duplikaty ofert",
    items: [
      "Grupowanie aktywnych ofert po EAN i ręczne wygaszanie zbędnych — bez AI i bez kosztów.",
      "Przed „Trwałym wyłączeniem” zapisywany jest stan magazynowy, który da się przywrócić przyciskiem „Przywróć stany magazynowe”.",
      "Przed płatną analizą zdjęć powyżej 5 ofert pojawia się okno z szacowanym kosztem.",
    ],
  },
  {
    id: "2026-08-12-opisy-zdjecia",
    date: "2026-08-12",
    area: "04 · Analiza zaśmieconych ofert · 05 · Edycja opisów",
    title: "Edycja opisów i zarządzanie zdjęciami",
    items: [
      "Nowa zakładka „Edycja opisów”: edytor wizualny jak na Allegro, znajdź-i-zamień, szablony oraz tryb AI — z ochroną nazwy, linii i koloru produktu.",
      "Zdjęcia ofert: darmowe wczytanie galerii, usuwanie zaznaczonych zdjęć i podmiana zdjęcia plikiem z dysku, także w opisie.",
      "Numery ofert można wklejać prosto z kolumny Excela.",
    ],
  },
  {
    id: "2026-07-23-trwale-wylaczenie",
    date: "2026-07-23",
    area: "03 · Wyłączanie ofert",
    title: "Trwałe wyłączenie ofert",
    items: [
      "Tryb „Trwałe wyłączenie”: zakończenie oferty i wyzerowanie stanu magazynowego. Allegro nie pozwala usunąć wystawionej oferty, więc to najmocniejsza dostępna opcja.",
    ],
  },
  {
    id: "2026-07-22-wylaczanie",
    date: "2026-07-22",
    area: "03 · Wyłączanie ofert",
    title: "Nowa zakładka: Wyłączanie ofert",
    items: [
      "Masowe kończenie i przywracanie ofert — z listy konta, z pliku albo wklejonych numerów.",
    ],
  },
  {
    id: "2026-06-24-kopiowanie",
    date: "2026-06-24",
    area: "02 · Kopiowanie ofert",
    title: "Nowa zakładka: Kopiowanie ofert",
    items: ["Kopiowanie oferty między kontami Allegro z wyborem kopiowanych pól."],
  },
  {
    id: "2026-06-15-start",
    date: "2026-06-15",
    area: "01 · Optymalizacja tytułów",
    title: "Start: optymalizacja tytułów pod SEO",
    items: [
      "Tytuły ofert przepisywane przez AI pod wyszukiwarkę Allegro, z zapisem bezpośrednio na koncie. Logowanie hasłem, wiele kont Allegro.",
    ],
  },
];

/**
 * Ile wpisów (od góry listy) jest nowszych niż ostatnio obejrzany `seenId`.
 * Pierwsza wizyta (brak `seenId`) — nowe są tylko wpisy z najświeższego dnia,
 * żeby cała historia nie świeciła się jako „nowa”.
 */
export function unseenCount(entries: ChangelogEntry[], seenId: string | null): number {
  if (entries.length === 0) return 0;
  if (!seenId) return entries.filter((e) => e.date === entries[0].date).length;
  const index = entries.findIndex((e) => e.id === seenId);
  // Nieznany identyfikator (np. wpis usunięty) — nie zgadujemy, nic nie oznaczamy.
  return index === -1 ? 0 : index;
}

/** „2026-10-09” → „9 października 2026”. */
export function formatChangelogDate(date: string): string {
  const months = [
    "stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca",
    "lipca", "sierpnia", "września", "października", "listopada", "grudnia",
  ];
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d || m > 12) return date;
  return `${d} ${months[m - 1]} ${y}`;
}
