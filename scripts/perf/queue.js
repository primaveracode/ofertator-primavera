/**
 * Kolejka pomiarów: node scripts/perf/queue.js <plik-kolejki.json> [budżet-s=270]
 * Plik = tablica argumentów suite.js (każdy wpis = jeden przebieg z --runs 1 --append). Wykonuje kolejne
 * wpisy, dopóki od startu nie minie budżet, i zapisuje resztę z powrotem — polecenia w tle giną po ~10 min,
 * więc długi pomiar idzie porcjami (run-suite.sh --queue …).
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const file = process.argv[2];
const budgetMs = Number(process.argv[3] || 270) * 1000;
const JOB_TIMEOUT_MS = Number(process.env.PERF_JOB_TIMEOUT_MS || 12 * 60 * 1000);
const t0 = Date.now();
let done = 0;
while (Date.now() - t0 < budgetMs) {
  const q = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!q.length) break;
  const job = q.shift();
  fs.writeFileSync(file, JSON.stringify(q, null, 1));
  // Twardy limit przebiegu: Playwright potrafi zawisnąć przy bezczynnej karcie (16–17.12: 50 i 15 min).
  const r = spawnSync(process.execPath, [path.join(__dirname, "suite.js"), ...job.split(/\s+/), "--runs", "1", "--append"], { stdio: "inherit", timeout: /--tool session/.test(job) ? 3 * JOB_TIMEOUT_MS : JOB_TIMEOUT_MS, killSignal: "SIGKILL" });
  if (r.error && /ETIMEDOUT/.test(String(r.error.code || r.error))) {
    console.log("PRZEKROCZONY limit przebiegu:", job);
    // Osierocone przeglądarki Playwrighta (tylko profil tymczasowy playwright_chromiumdev_profile).
    spawnSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -match 'playwright_chromiumdev_profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"]);
  }
  if (r.status !== 0) {
    console.log("NIEUDANE:", job);
    fs.appendFileSync(file.replace(/\.json$/, ".failed.txt"), job + "\n");
  }
  done++;
}
const left = JSON.parse(fs.readFileSync(file, "utf8")).length;
console.log(`kolejka: wykonano ${done}, zostało ${left}`);
