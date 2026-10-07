# Porównanie silników wymiany tła („Poprawa miniatur", etap 2)

Harness, który przepuszcza ~28 zdjęć przez **kod aplikacji** (`lib/thumbnail-mask.ts`,
`lib/thumbnail-compose.ts`, `lib/thumbnail-qc.ts`, `lib/thumbnail-process.ts`) i trzy silniki:
bez modelu, IS-Net, ormbg — w prawdziwym Chrome z WebGPU. Nie jest częścią aplikacji ani buildu
(plik `.mts` — poza `include` tsconfig). Wyniki z 2026-10-07: `docs/THUMBNAIL_FIX.md` §15.

Zestaw: 16 prawdziwych packshotów z bieli przeniesionych na inne tła (wzorzec = oryginał na bieli,
liczymy IoU maski i błąd wobec wzorca), 6 prawdziwych zdjęć z Allegro z tłem do wymiany,
6 syntetycznych przypadków trudnych (szkło, włosy, odbicie, napis obok i NA produkcie, biały produkt).
Zdjęcia: publiczne `a.allegroimg.com` (adresy z `tests/fixtures/thumbnails/manifest.json`).

## Uruchomienie

Narzędzia instaluj POZA repo (jak w `scripts/perf/`):

```bash
npm i --prefix <TMP>/tools esbuild@0 playwright-core@1
```

Modele (sprawdź SHA-256 — te same wartości co w `lib/thumbnail-segmentation.ts`):

```bash
mkdir -p <TMP>/work/model && cd <TMP>/work/model
curl -sL -o isnet_general.onnx "https://huggingface.co/jellybox/isnet-general-use/resolve/bc3706ce4ee38a3db2c3c58082a92582fcdfcfdc/isnet-general-use_1024.onnx"
curl -sL -o ormbg_model_fp16.onnx "https://huggingface.co/onnx-community/ormbg-ONNX/resolve/034e2d884afbab897e10e78fc5bb566b29533fd6/onnx/model_fp16.onnx"
sha256sum *.onnx   # 60920e99… (IS-Net), 06e4236d… (ormbg fp16)
```

Budowa, serwer statyczny (z `POST /save` do zapisu wyników), przebieg w Chrome:

```bash
ESBUILD=<TMP>/tools/node_modules/esbuild/lib/main.js node scripts/thumbnails/compare-engines/build.mjs <TMP>/work
node scripts/thumbnails/compare-engines/serve.js <TMP>/work 4590 &
PW=<TMP>/tools/node_modules/playwright-core TIMEOUT=2400000 node scripts/thumbnails/compare-engines/run-page.js "http://127.0.0.1:4590/harness.html?out=r-full.json&full=1"
```

Parametry adresu: `only=nazwa1,nazwa2` (podzbiór), `out=plik.json` (wyniki w `<work>/out/`),
`full=1` (zapisuje też pełne pliki JPEG). Strona raportu: `report.cjs` czyta `out/r-merged.json`
(scalone wyniki) i pisze `silniki-tla.html` obok siebie — ścieżki popraw w nagłówku pliku.

## Ustalenia, których nie trzeba powtarzać

- **BiRefNet_lite (MIT) nie działa w onnxruntime-web** (1.20, 1.22, 1.30, Chrome, Windows):
  `Concat` z 16–1024 wejściami i 59 × `Split` z 16–32 wyjściami przekraczają limit buforów WebGPU
  (8 gwarantowane, 16 na tej karcie) — to dało się obejść przepisaniem grafu; ale konwolucje
  deformowalne dekodera rozbite na `GatherND` kończą się `std::bad_alloc` (4 GB WASM) albo błędem
  shadera JSEP (`i32(vec4<u32>)`). Nie wracać bez nowej wersji ORT albo innego eksportu modelu.
- **ormbg** (Apache-2.0) działa, ale jest trenowany na ludziach — produkt bywa półprzezroczysty.
- **IS-Net general use** (Apache-2.0) — plik z HF jest identyczny bit w bit z wydaniem rembg
  (GitHub nie daje CORS, HF tak). WebGPU: model ~1,5 s, cały potok ~2,5 s; procesor (WASM) ~12 s.
