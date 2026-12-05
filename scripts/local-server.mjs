// Server uji lokal — meniru routing Vercel (public/ statis + api/ fungsi)
// supaya proyek bisa dites tanpa deploy: `node scripts/local-server.mjs`
// Env dibaca dari environment proses (atau file .env sederhana di root proyek).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const PORT = Number(process.env.PORT || 5178);

// .env sederhana (tanpa dependensi) — nilai environment asli menang.
try {
  for (const line of readFileSync(join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
} catch { /* .env tidak ada — tidak apa-apa */ }

const routes = new Map();
async function loadRoutes() {
  const names = ["config", "login", "generate", "upload", "upload-init", "upload-complete", "download", "stats", "gallery"];
  for (const n of names) {
    const mod = await import(new URL(`../api/${n}.js`, import.meta.url));
    routes.set(`/api/${n}`, mod.default);
  }
  const gAuth = await import(new URL("../api/auth/google.js", import.meta.url));
  routes.set("/api/auth/google", gAuth.default);
  const runMod = await import(new URL("../api/runs/[id].js", import.meta.url));
  routes.set("RUNS", runMod.default);
}
await loadRoutes();

// Tiruan rewrite vercel.json (di Vercel rewrite transparan: browser &
// Google tetap melihat URL asal, fungsi yang dipanggil yang berubah):
//   /api/auth/google/callback -> /api/auth/google?cb=1
//   /api/logout               -> /api/login?mode=logout
const REWRITES = new Map([
  ["/api/auth/google/callback", { route: "/api/auth/google", add: { cb: "1" } }],
  ["/api/logout", { route: "/api/login", add: { mode: "logout" } }],
]);

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".mp4": "video/mp4", ".webm": "video/webm",
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = url.pathname;
  req.query = Object.fromEntries(url.searchParams);
  try {
    const runMatch = p.match(/^\/api\/runs\/([\w-]+)$/);
    if (runMatch) { req.query.id = runMatch[1]; return await routes.get("RUNS")(req, res); }
    const rw = REWRITES.get(p);
    if (rw) {
      const q = new URLSearchParams(url.searchParams);
      for (const [k, v] of Object.entries(rw.add)) q.set(k, v);
      req.url = `${rw.route}?${q.toString()}`;
      req.query = Object.fromEntries(q);
      return await routes.get(rw.route)(req, res);
    }
    if (routes.has(p)) return await routes.get(p)(req, res);
    if (p.startsWith("/api/")) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: false, error: { message: "Endpoint tidak ditemukan.", code: "not_found" } }));
    }
    const rel = p === "/" ? "/index.html" : p;
    const filePath = normalize(join(PUBLIC_DIR, rel));
    if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end("Forbidden"); }
    if (!existsSync(filePath)) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Tidak ditemukan."); }
    const content = await readFile(filePath);
    res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(content);
  } catch (e) {
    console.error(e);
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: { message: "Kesalahan server lokal.", code: "server_error" } }));
  }
}).listen(PORT, () => {
  console.log(`RangerSagasix (uji lokal) berjalan di http://localhost:${PORT}`);
  console.log(process.env.FLORA_API_KEY ? "API key: terdeteksi dari environment/.env (tidak ditampilkan)." : "API key: BELUM diatur — endpoint generate akan membalas 503 bersih.");
  if (process.env.SITE_PASSWORD) console.log("Kunci password: AKTIF (username: rangersagasix)");
});
