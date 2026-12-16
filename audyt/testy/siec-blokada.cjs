/**
 * Blokada sieci audytu: ładowana przez NODE_OPTIONS="--require <ten plik>".
 * Każde połączenie TCP/HTTP poza localhost/127.0.0.1/::1 rzuca błąd i zostaje
 * zapisane w pliku AUDYT_SIEC_LOG (jeśli ustawiony). Nie zmienia kodu aplikacji.
 */
const net = require("node:net");
const fs = require("node:fs");

const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0", ""]);

function note(host, how) {
  const line = `${new Date().toISOString()} pid=${process.pid} ${how} -> ${host} (${process.argv.slice(1).join(" ")})\n`;
  if (process.env.AUDYT_SIEC_LOG) {
    try { fs.appendFileSync(process.env.AUDYT_SIEC_LOG, line); } catch {}
  }
}

// Wyjątki tylko jawnie (np. fonty Google dla next/font w `next dev`): AUDYT_SIEC_ZEZWOL="fonts.googleapis.com,fonts.gstatic.com"
const ALLOW = new Set(String(process.env.AUDYT_SIEC_ZEZWOL ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));

function check(host, how) {
  const h = String(host ?? "").toLowerCase();
  if (LOCAL.has(h) || h.endsWith(".localhost")) return;
  if (ALLOW.has(h)) {
    note(h, `${how} (dozwolone)`);
    return;
  }
  note(h, how);
  throw new Error(`AUDYT: zablokowane połączenie na zewnątrz (${how} ${h})`);
}

const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let opts = args[0];
  if (Array.isArray(opts)) opts = opts[0];
  let host;
  if (opts && typeof opts === "object") {
    if (opts.path) return origConnect.apply(this, args); // gniazdo lokalne / potok
    host = opts.host ?? "localhost";
  } else if (typeof opts === "number" || typeof opts === "string") {
    if (typeof opts === "string" && !/^\d+$/.test(opts)) return origConnect.apply(this, args); // potok nazwany
    host = typeof args[1] === "string" ? args[1] : "localhost";
  }
  check(host, "tcp");
  return origConnect.apply(this, args);
};

if (typeof globalThis.fetch === "function") {
  const origFetch = globalThis.fetch;
  globalThis.fetch = function (input, init) {
    let url;
    try {
      url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    } catch {
      return origFetch(input, init);
    }
    if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "file:") return origFetch(input, init);
    try {
      check(url.hostname, "fetch");
    } catch (e) {
      return Promise.reject(e);
    }
    return origFetch(input, init);
  };
}
