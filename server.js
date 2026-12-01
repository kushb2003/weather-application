"use strict";
// Minimal backend: serves the static weather app and proxies weather lookups to
// OpenWeatherMap so the API key never reaches the browser. Uses only Node core modules.
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.resolve(__dirname);
const OWM_API_KEY = process.env.OWM_API_KEY;

if (!OWM_API_KEY) {
  console.error("OWM_API_KEY environment variable is not set; refusing to start.");
  process.exit(1);
}

// Simple fixed-window per-IP rate limit for the proxy endpoint.
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 30;
const hits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of hits) {
    if (now - entry.start >= RATE_WINDOW_MS) hits.delete(ip);
  }
}, RATE_WINDOW_MS).unref();

function rateLimited(ip) {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.start >= RATE_WINDOW_MS) {
    hits.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_MAX;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp"
};

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function handleWeather(req, res, url) {
  const ip = req.socket.remoteAddress || "unknown";
  if (rateLimited(ip)) {
    return sendJson(res, 429, { cod: "429", message: "Too many requests" });
  }
  const q = url.searchParams.get("q");
  if (typeof q !== "string" || q.trim().length === 0 || q.length > 100) {
    return sendJson(res, 400, { cod: "400", message: "Invalid city" });
  }
  const upstream = new URL("https://api.openweathermap.org/data/2.5/weather");
  upstream.searchParams.set("units", "metric");
  upstream.searchParams.set("q", q);
  upstream.searchParams.set("appid", OWM_API_KEY);

  const upReq = https.get(upstream, (upRes) => {
    res.writeHead(upRes.statusCode || 502, { "Content-Type": "application/json; charset=utf-8" });
    upRes.pipe(res);
  });
  upReq.setTimeout(10000, () => upReq.destroy(new Error("timeout")));
  upReq.on("error", () => {
    if (!res.headersSent) sendJson(res, 502, { cod: "502", message: "Upstream weather service unavailable" });
    else res.end();
  });
}

function handleStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    res.writeHead(400);
    return res.end();
  }
  if (pathname === "/") pathname = "/index.html";
  const segments = pathname.split("/");
  if (pathname.includes("\0") || segments.some((s) => s.startsWith("."))) {
    res.writeHead(404);
    return res.end();
  }
  const filePath = path.resolve(ROOT, "." + pathname);
  const ext = path.extname(filePath).toLowerCase();
  if (!filePath.startsWith(ROOT + path.sep) || !MIME[ext] || filePath === path.join(ROOT, "server.js")) {
    res.writeHead(404);
    return res.end();
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { "Content-Type": MIME[ext] });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, "http://localhost");
  } catch (e) {
    res.writeHead(400);
    return res.end();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end();
  }
  if (url.pathname === "/api/weather") return handleWeather(req, res, url);
  return handleStatic(req, res, url);
});

server.listen(PORT, () => {
  console.log(`Weather app listening on port ${PORT}`);
});
