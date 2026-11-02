// Atrapa Allegro do testu UI zakładki 10 „Oferty z wznawianiem" (docs/OFERTY_Z_WZNAWIANIEM.md §4).
// 3 konta: tok-a (420 ofert), tok-b (260), tok-bad (30, każde żądanie = 401). Co 9. oferta ma wznawianie,
// co 17. jest ENDED, co 11. INACTIVE; oferta nr 5 każdego konta nie ma pola `republish`.
// Użycie (z katalogu repo): node scripts/republish/ui-mock.js . <plik-z-adresem-atrapy>
// Potem `.env.development.local` wg docs/TESTY_UI.md + ALLEGRO_API_BASE_OVERRIDE=<adres z pliku>
// i `.data/allegro-accounts.json` z kontami (env "sandbox") o tokenach tok-a, tok-b, tok-bad.
const fs = require("fs");
const path = require("path");
const repo = process.argv[2];
const out = process.argv[3];
const { startAllegroMock } = require(path.join(repo, "tests", "helpers", "allegro-mock.js"));

const names = ["Perfumy", "Krem do twarzy", "Tusz do rzęs", "Pomadka", "Balsam", "Szampon", "Puder", "Lakier"];
const offers = [];
let n = 0;
function add(token, count, prefix) {
  for (let i = 0; i < count; i++) {
    n++;
    const id = `${prefix}${String(i).padStart(4, "0")}`;
    offers.push({
      id,
      token,
      name: `${names[i % names.length]} ${prefix}-${i} 50 ml`,
      status: i % 17 === 0 ? "ENDED" : i % 11 === 0 ? "INACTIVE" : "ACTIVE",
      republish: i % 9 === 0 ? true : i === 5 ? null : false,
      stockAvailable: (i * 7) % 23,
    });
  }
}
add("tok-a", 420, "1400");
add("tok-b", 260, "1500");
add("tok-bad", 30, "1600");

startAllegroMock({ offers, listFiltersAndPages: true, unauthorizedTokens: ["tok-bad"] }).then((mock) => {
  fs.writeFileSync(out, mock.origin, "utf8");
  console.log("atrapa", mock.origin, "ofert", offers.length);
  // Ofertę bez wznawiania (1400 0001) zostawiamy jako kontrolną — nie powinna się pokazać.
  setTimeout(() => process.exit(0), 25 * 60 * 1000);
});
