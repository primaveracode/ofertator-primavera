// Generuje stronę porównania silników tła: node report.cjs <katalog-roboczy> (czyta out/r-merged.json, pisze silniki-tla.html)
const fs = require("fs");
const m = JSON.parse(fs.readFileSync(require("path").join(process.argv[2] || ".", "out", "r-merged.json"), "utf8"));

const LABEL = {
  product_changed: "produkt zmieniony",
  background_not_white: "tło nie jest białe",
  halo: "obwódka starego tła",
  product_cut: "maska ucina produkt",
  mask_fragmented: "maska rozdrobniona",
  mask_empty: "nie znaleziono produktu",
  mask_full: "nie oddzielono tła",
  size: "wymiary",
  overlay_not_removed: "napis na produkcie",
  jpeg_background: "tło po kompresji",
  jpeg_product: "produkt po kompresji",
  jpeg_detector: "detektor tła",
  shadow_kept: "cień starego tła",
  upscaled: "powiększone",
  removed_elements: "usunięty napis obok",
  enclosed_background: "prześwity",
  touches_edge: "dotyka krawędzi kadru",
  light_product: "jasny produkt",
  soft_mask: "miękka maska",
  nonuniform_background: "tło niejednolite",
};
const ENG = [
  { id: "fill", name: "Bez modelu", sub: "wypełnienie tła od krawędzi" },
  { id: "isnet", name: "IS-Net", sub: "model w przeglądarce · wybrany" },
  { id: "ormbg", name: "ormbg", sub: "model w przeglądarce · odrzucony" },
];
const BG = {
  white: "białe",
  near_white: "złamana biel / szare",
  uniform_color: "kolor jednolity",
  dark: "ciemne",
  mixed: "scena / niejednolite",
  transparent: "przezroczyste",
};
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pass = (r) => r && r.passed && !(r.encFailures || []).length;
const fmt = (v, d = 1) => v.toFixed(d).replace(".", ",");

function autoOf(c) {
  const fr = c.engines.fill;
  const ir = c.engines.isnet;
  const over = [fr, ir].some((r) => r && (r.failures || []).includes("overlay_not_removed"));
  if (pass(fr)) return { s: fr.warnings.length ? "low" : "ready", eng: "fill" };
  if (pass(ir)) return { s: ir.warnings.length ? "low" : "ready", eng: "isnet" };
  return { s: over ? "photo" : "review", eng: null };
}
const STATUS = {
  ready: { t: "gotowe do akceptacji", cls: "ok" },
  low: { t: "gotowe · niska pewność", cls: "low" },
  review: { t: "do ręcznej weryfikacji", cls: "rev" },
  photo: { t: "wymaga zdjęcia", cls: "bad" },
};

// ---- liczby ----
const counts = { ready: 0, low: 0, review: 0, photo: 0 };
const autoEng = { fill: 0, isnet: 0 };
for (const c of m) {
  const a = autoOf(c);
  counts[a.s]++;
  if (a.eng) autoEng[a.eng]++;
}
const stats = ENG.map((e) => {
  const rs = m.map((c) => c.engines[e.id]).filter(Boolean);
  const ok = rs.filter(pass).length;
  const semi = m.filter((c) => c.kind === "semi" && c.engines[e.id] && c.engines[e.id].gt);
  const med = (a) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.floor(s.length / 2)] : null;
  };
  return {
    ...e,
    applicable: rs.length,
    ok,
    semi: semi.length,
    medIou: med(semi.map((c) => c.engines[e.id].gt.iou)),
    medErr: med(semi.map((c) => c.engines[e.id].gt.meanAbsErr)),
    medMs: med(rs.map((r) => r.ms)),
  };
});

const KIND = { semi: "packshot na innym tle (wzorzec znany)", real: "prawdziwe zdjęcie z Allegro", synthetic: "przypadek trudny (syntetyczny)" };

const cell = (c, e) => {
  const r = c.engines[e.id];
  if (!r) return `<figure class="shot na"><div class="ph">nie dotyczy<br><small>tło niejednolite</small></div><figcaption>${e.name}</figcaption></figure>`;
  const ok = pass(r);
  const fails = [...(r.failures || []), ...(r.encFailures || [])];
  const chosen = autoOf(c).eng === e.id;
  const gt = r.gt ? `<span class="num">IoU ${fmt(r.gt.iou, 3)} · błąd ${fmt(r.gt.meanAbsErr)}</span>` : "";
  return `<figure class="shot${chosen ? " chosen" : ""}">
  <img src="${r.after}" alt="${esc(e.name)} — wynik" loading="lazy">
  <figcaption><b>${e.name}</b>${chosen ? ' <span class="pick">wybór automatu</span>' : ""}
  <span class="v ${ok ? "ok" : "rev"}">${ok ? "kontrola przeszła" : "nie przeszła"}</span>
  ${fails.length ? `<span class="codes">${fails.map((f) => LABEL[f] || f).join(" · ")}</span>` : ""}
  ${r.warnings.length ? `<span class="codes w">${r.warnings.map((f) => LABEL[f] || f).join(" · ")}</span>` : ""}
  ${gt}<span class="num">${fmt(r.ms / 1000)} s</span></figcaption></figure>`;
};

const rows = m
  .map((c, i) => {
    const a = autoOf(c);
    return `<article class="case" id="c${i + 1}">
  <header><span class="idx num">${String(i + 1).padStart(2, "0")}</span>
  <div class="hd"><h3>${esc(c.name.replace(/\+/g, " · "))}</h3><p>${esc(c.note)} · tło: ${BG[c.bgClass] || c.bgClass}</p></div>
  <span class="status ${STATUS[a.s].cls}">${STATUS[a.s].t}</span></header>
  <div class="strip"><figure class="shot before"><img src="${c.before}" alt="Oryginał" loading="lazy"><figcaption><b>Oryginał</b><span class="num">${c.size[0]}×${c.size[1]} px</span></figcaption></figure>
  ${ENG.map((e) => cell(c, e)).join("")}</div></article>`;
  })
  .join("\n");

const html = `<title>Porównanie silników tła</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Manrope:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap">
<style>
/* Układ: kolumna raportu (werdykt → liczby → tabela silników → przypadki obok siebie) w barwach Atelier Noir aplikacji. */
:root {
  --bg: #f6f1f3; --surface: #ffffff; --ink: #24131f; --muted: #6f5a67; --rule: #e3d6dc;
  --accent: #8a6a2f; --accent-soft: #f1e6cf; --plum: #5c2a4d;
  --ok: #1f6b4f; --ok-bg: #e2f2ea; --low: #8a5a10; --low-bg: #f8ecd2; --rev: #8c3b1e; --rev-bg: #f8e1d8; --bad: #9b1c35; --bad-bg: #f7dde3;
  --font-display: "Fraunces", Georgia, "Times New Roman", serif;
  --font-body: "Manrope", "Segoe UI", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, Consolas, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
  --bg: #140b12; --surface: #1d1119; --ink: #f3e9ee; --muted: #b59fab; --rule: #3a2533;
  --accent: #d9b77a; --accent-soft: #3a2c19; --plum: #e2b7d4;
  --ok: #7fd6ae; --ok-bg: #12301f; --low: #f0c472; --low-bg: #3a2a10; --rev: #f0a284; --rev-bg: #3a1c12; --bad: #f19aae; --bad-bg: #3b1520; color-scheme: dark } }
:root[data-theme="dark"] {
  --bg: #140b12; --surface: #1d1119; --ink: #f3e9ee; --muted: #b59fab; --rule: #3a2533;
  --accent: #d9b77a; --accent-soft: #3a2c19; --plum: #e2b7d4;
  --ok: #7fd6ae; --ok-bg: #12301f; --low: #f0c472; --low-bg: #3a2a10; --rev: #f0a284; --rev-bg: #3a1c12; --bad: #f19aae; --bad-bg: #3b1520; color-scheme: dark }
* { box-sizing: border-box }
body { background: var(--bg); color: var(--ink); font: 15px/1.6 var(--font-body); }
.wrap { max-width: 1180px; margin: 0 auto; padding-inline: max(16px, 3vw); padding-block: 40px 72px; display: grid; gap: 44px }
.eyebrow { font: 600 11px/1 var(--font-body); letter-spacing: .14em; text-transform: uppercase; color: var(--accent) }
h1 { font: 600 clamp(30px, 4.4vw, 46px)/1.08 var(--font-display); margin: 10px 0 14px; text-wrap: balance; letter-spacing: -.01em }
h2 { font: 600 22px/1.25 var(--font-display); margin: 0 0 14px; text-wrap: balance }
h3 { font: 600 15px/1.35 var(--font-body); margin: 0 }
p { margin: 0 0 10px; max-width: 70ch }
.lead { font-size: 17px; color: var(--ink) }
.muted { color: var(--muted) }
.num { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 12px }
.thread { height: 1px; background: linear-gradient(90deg, var(--accent), transparent 70%); margin-top: 18px }
.tally { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px }
.tile { background: var(--surface); border: 1px solid var(--rule); border-radius: 12px; padding: 14px 16px; display: grid; gap: 4px }
.tile .n { font: 600 34px/1 var(--font-display) }
.tile.ok .n { color: var(--ok) } .tile.low .n { color: var(--low) } .tile.rev .n { color: var(--rev) } .tile.bad .n { color: var(--bad) }
.tile span:last-child { font-size: 13px; color: var(--muted) }
.decisions { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 18px }
.decisions section { min-width: 0 }
.decisions ul { margin: 0; padding-left: 18px; display: grid; gap: 6px }
.tbl { overflow-x: auto; border: 1px solid var(--rule); border-radius: 12px; background: var(--surface) }
table { border-collapse: collapse; width: 100%; min-width: 640px }
th, td { text-align: left; padding: 10px 14px; border-bottom: 1px solid var(--rule); vertical-align: top }
th { font: 600 11px/1.3 var(--font-body); letter-spacing: .1em; text-transform: uppercase; color: var(--muted) }
tr:last-child td { border-bottom: 0 }
td.n { font-family: var(--font-mono); font-variant-numeric: tabular-nums }
tr.win td:first-child b { color: var(--accent) }
.case { display: grid; gap: 12px; padding-block: 22px; border-top: 1px solid var(--rule) }
.case header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px 14px }
.case .idx { color: var(--accent); font-size: 13px }
.case .hd { flex: 1 1 320px; min-width: 0 }
.case .hd p { margin: 2px 0 0; font-size: 13px; color: var(--muted) }
.status { font: 600 11px/1 var(--font-body); letter-spacing: .08em; text-transform: uppercase; padding: 6px 10px; border-radius: 999px }
.status.ok { color: var(--ok); background: var(--ok-bg) } .status.low { color: var(--low); background: var(--low-bg) }
.status.rev { color: var(--rev); background: var(--rev-bg) } .status.bad { color: var(--bad); background: var(--bad-bg) }
.strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px }
@media (max-width: 760px) { .strip { grid-template-columns: repeat(2, minmax(0, 1fr)) } }
.shot { margin: 0; display: grid; gap: 6px; align-content: start; min-width: 0 }
.shot img, .shot .ph { width: 100%; aspect-ratio: 1; object-fit: contain; background: #fff; border-radius: 10px; border: 1px solid var(--rule); display: block }
.shot .ph { display: grid; place-content: center; text-align: center; background: var(--surface); color: var(--muted); font-size: 13px }
.shot.chosen img { outline: 2px solid var(--accent); outline-offset: 2px }
.shot.before img { background: repeating-conic-gradient(var(--rule) 0 25%, transparent 0 50%) 0 0/16px 16px }
figcaption { display: grid; gap: 2px; font-size: 12.5px; color: var(--muted) }
figcaption b { color: var(--ink); font-weight: 600 }
.pick { font: 600 10px/1 var(--font-body); letter-spacing: .08em; text-transform: uppercase; color: var(--accent) }
.v.ok { color: var(--ok) } .v.rev { color: var(--rev) }
.codes { font-size: 12px } .codes.w { opacity: .85 }
.note { background: var(--accent-soft); border-radius: 12px; padding: 16px 18px }
.note p:last-child { margin-bottom: 0 }
a { color: var(--plum) }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
</style>
<main class="wrap">
<header>
  <div class="eyebrow">Ofertator Primavera · Poprawa miniatur · etap 2</div>
  <h1>Porównanie silników tła</h1>
  <p class="lead">${m.length} zdjęć, każde przepuszczone przez ten sam kod, który działa teraz w zakładce 08: maska, płótno 85%, kontrola jakości przed i po kompresji JPEG. W tym ${m.filter((c) => c.kind === "semi").length} prawdziwych packshotów przeniesionych na inne tła, dla których znamy wzorzec (oryginał na bieli).</p>
  <p class="muted">Pomiar 7.10.2026, Chrome z WebGPU, ten sam komputer. Nic nie zostało wysłane do Allegro. Koszt: 0 zł.</p>
  <div class="thread"></div>
</header>

<section>
  <h2>Wynik trybu automatycznego</h2>
  <p class="muted">Najpierw silnik bez modelu; gdy kontrola jakości odrzuci wynik albo tło jest niejednolite, model IS-Net. Bez modelu wygrał w ${autoEng.fill} przypadkach, IS-Net w ${autoEng.isnet}.</p>
  <div class="tally">
    <div class="tile ok"><span class="n">${counts.ready}</span><span>gotowe do akceptacji</span></div>
    <div class="tile low"><span class="n">${counts.low}</span><span>gotowe, niska pewność (do obejrzenia)</span></div>
    <div class="tile rev"><span class="n">${counts.review}</span><span>do ręcznej weryfikacji</span></div>
    <div class="tile bad"><span class="n">${counts.photo}</span><span>wymaga zdjęcia (napis przez produkt)</span></div>
  </div>
</section>

<section>
  <h2>Silniki</h2>
  <div class="tbl"><table>
    <thead><tr><th>Silnik</th><th>Zdjęć</th><th>Kontrola przeszła</th><th>Zgodność z wzorcem (mediana IoU)</th><th>Błąd wobec wzorca (mediana)</th><th>Czas (mediana)</th></tr></thead>
    <tbody>${stats
      .map(
        (s) => `<tr class="${s.id === "isnet" ? "win" : ""}"><td><b>${s.name}</b><br><span class="muted">${s.sub}</span></td>
      <td class="n">${s.applicable}</td><td class="n">${s.ok} z ${s.applicable}</td>
      <td class="n">${s.medIou !== null ? fmt(s.medIou, 3) : "—"} <span class="muted">(${s.semi} zdj.)</span></td>
      <td class="n">${s.medErr !== null ? fmt(s.medErr, 2) + " poz." : "—"}</td><td class="n">${fmt(s.medMs / 1000, 2)} s</td></tr>`,
      )
      .join("")}</tbody>
  </table></div>
  <p class="muted" style="margin-top:10px">Bez modelu nie dotyczy teł niejednolitych (scena, gradient), stąd mniej zdjęć. Jego wyższy błąd wobec wzorca to zostawiony cień — kontrola jakości to wyłapuje i automat przechodzi wtedy na IS-Net. IoU porównuje maskę z wzorcem: 1,000 to zgodność idealna. Przy szminkach Max Factor wzorzec jest niewiarygodny (produkt wypełnia cały kadr oryginału), więc liczymy medianę.</p>
</section>

<section class="decisions">
  <section>
    <h2>Co się zmieniło wobec planu</h2>
    <ul>
      <li><b>BiRefNet nie działa w przeglądarce.</b> Sprawdzone na onnxruntime-web 1.20, 1.22 i 1.30: konwolucje deformowalne modelu kończą się błędem shadera albo brakiem pamięci (limit 4 GB). Po przepisaniu grafu ominąłem pierwszą przeszkodę, druga jest w samym modelu.</li>
      <li><b>Zamiast niego IS-Net general use</b> (licencja Apache-2.0) — ten sam plik, którego używa rembg, SHA-256 identyczny z oficjalnym wydaniem. Pobranie jednorazowe ok. 205 MB, potem z pamięci przeglądarki. Około 2,5 s na zdjęcie z kartą graficzną.</li>
      <li><b>ormbg odrzucony.</b> Trenowany na zdjęciach ludzi; na kosmetykach zostawia produkt półprzezroczysty (np. obudowa szminki).</li>
      <li><b>Photoroom pominięty</b> zgodnie z Twoją decyzją (tylko silniki darmowe).</li>
    </ul>
  </section>
  <section>
    <h2>Zasady, które pilnuje kontrola jakości</h2>
    <ul>
      <li>Piksele produktu identyczne z oryginałem (różnica 0) — skala 1:1, chyba że produkt jest mniejszy niż minimum Allegro.</li>
      <li>Tło dokładnie 255; po kompresji JPEG co najmniej 99,5% pikseli tła ma 255 (z pominięciem 16 px przy produkcie), a detektor tła z etapu 1 uznaje plik za biały.</li>
      <li>Bez obwódki i cienia starego tła, maska nie ucina produktu, nie rozpada się na więcej niż 8 części.</li>
      <li>Napis obok produktu usuwany; napis przechodzący przez produkt → „wymaga zdjęcia”.</li>
      <li>Trudne przypadki (szkło, odbicie, scena, jasny produkt) trafiają do ręcznej weryfikacji albo dostają niską pewność.</li>
    </ul>
  </section>
</section>

<section class="note">
  <p><b>Jak czytać przypadki.</b> Ramka w kolorze szampana to wynik wybrany przez automat. Szachownica pod oryginałem pokazuje przezroczystość. „Nie dotyczy” przy silniku bez modelu oznacza tło niejednolite.</p>
</section>

<section>
  <h2>Przypadki</h2>
  ${rows}
</section>
</main>`;

fs.writeFileSync(require("path").join(process.argv[2] || ".", "silniki-tla.html"), html);
console.log("ok", (html.length / 1024 / 1024).toFixed(2), "MB");
