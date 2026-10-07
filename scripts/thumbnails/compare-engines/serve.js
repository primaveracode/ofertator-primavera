// Serwer statyczny harnessu porównania (scripts/thumbnails/compare-engines/README.md).
// Prosty serwer statyczny dla harnessu (scratchpad). Użycie: node serve.js <katalog> <port>
const http = require("http");
const fs = require("fs");
const path = require("path");
const root = path.resolve(process.argv[2] || ".");
const port = Number(process.argv[3] || 4590);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".onnx": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};
http
  .createServer((req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    if (req.method === "POST" && url === "/save") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const name = (req.headers["x-name"] || "out.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
        fs.mkdirSync(path.join(root, "out"), { recursive: true });
        fs.writeFileSync(path.join(root, "out", name), Buffer.concat(chunks));
        res.writeHead(200);
        res.end("ok");
      });
      return;
    }
    const file = path.join(root, url);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end("404");
      return;
    }
    res.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
      "Access-Control-Allow-Origin": "*",
    });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, "127.0.0.1", () => console.log("SERVE http://127.0.0.1:" + port));
