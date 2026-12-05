// Uji Galeri Drive — tanpa jaringan keluar & tanpa akun Google beneran:
//   node scripts/test-drive.mjs
// - Server mock Upstash REST lokal (in-memory), perintah diperluas untuk
//   indeks galeri: SET NX / DEL / LPUSH / LRANGE / LTRIM / HGET.
// - Server mock Google lokal: endpoint token + Drive v3 (cari folder,
//   buat folder, unggah multipart, atur izin) — alamatnya disuntikkan
//   lewat override KHUSUS TES (GOOGLE_TOKEN_URL & DRIVE_API_BASE) yang
//   memang disediakan api/_drive.js; bawaan produksi tetap Google resmi.
// - Unduhan hasil di-mock lewat intersepsi fetch untuk host
//   storage.googleapis.com; host jahat dihitung panggilannya (harus 0).
// - SITE_PASSWORD diisi supaya gerbang pemilik ikut teruji.
import { createServer } from "node:http";

process.env.VERCEL = "1";
process.env.FLORA_API_KEY = "test-key-bukan-asli";
process.env.SITE_PASSWORD = "test-pass-drive";
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.REDIS_URL;
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.GOOGLE_REFRESH_TOKEN;

// ---------- mock store (REST) ----------
const strings = new Map(), hashes = new Map(), lists = new Map(), hlls = new Map();
function execCmd(raw) {
  const [op, ...args] = raw.map((a) => String(a));
  switch (op.toUpperCase()) {
    case "INCR": { const v = (Number(strings.get(args[0])) || 0) + 1; strings.set(args[0], String(v)); return v; }
    case "GET": return strings.has(args[0]) ? strings.get(args[0]) : null;
    case "SET": {
      const nx = args.some((a) => a.toUpperCase() === "NX");
      if (nx && strings.has(args[0])) return null;
      strings.set(args[0], args[1]); return "OK";
    }
    case "DEL": { let n = 0; for (const k of args) { if (strings.delete(k)) n++; lists.delete(k); hashes.delete(k); } return n; }
    case "HSET": { const h = hashes.get(args[0]) || new Map(); let n = 0; for (let i = 1; i + 1 < args.length; i += 2) { if (!h.has(args[i])) n++; h.set(args[i], args[i + 1]); } hashes.set(args[0], h); return n; }
    case "HGET": { const h = hashes.get(args[0]); return h && h.has(args[1]) ? h.get(args[1]) : null; }
    case "HINCRBY": { const h = hashes.get(args[0]) || new Map(); const v = (Number(h.get(args[1])) || 0) + Number(args[2]); h.set(args[1], String(v)); hashes.set(args[0], h); return v; }
    case "HGETALL": { const h = hashes.get(args[0]); if (!h) return []; const out = []; for (const [k, v] of h) out.push(k, v); return out; }
    case "PFADD": { const s = hlls.get(args[0]) || new Set(); const before = s.size; for (const el of args.slice(1)) s.add(el); hlls.set(args[0], s); return s.size > before ? 1 : 0; }
    case "PFCOUNT": { const s = hlls.get(args[0]); return s ? s.size : 0; }
    case "LPUSH": { const l = lists.get(args[0]) || []; for (const v of args.slice(1)) l.unshift(v); lists.set(args[0], l); return l.length; }
    case "LRANGE": { const l = lists.get(args[0]) || []; const start = Number(args[1]), stop = Number(args[2]); const end = stop < 0 ? l.length + stop : stop; return l.slice(start, end + 1); }
    case "LTRIM": { const l = lists.get(args[0]) || []; const start = Number(args[1]), stop = Number(args[2]); const end = stop < 0 ? l.length + stop : stop; lists.set(args[0], l.slice(start, end + 1)); return "OK"; }
    default: throw new Error("perintah tidak dikenal: " + op);
  }
}
const mockStore = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url.endsWith("/pipeline")) res.end(JSON.stringify(body.map((cmd) => { try { return { result: execCmd(cmd) }; } catch (e) { return { error: e.message }; } })));
      else res.end(JSON.stringify({ result: execCmd(body) }));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  });
});
await new Promise((r) => mockStore.listen(0, "127.0.0.1", r));
const storePort = mockStore.address().port;

// ---------- mock Google (token + Drive) ----------
const drive = { uploads: 0, folderCreates: 0, permissionCalls: 0, tokenCalls: 0, folderExists: false, lastUploadName: "" };
const mockGoogle = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const u = new URL(req.url, "http://localhost");
    const json = (obj, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (u.pathname === "/token" && req.method === "POST") {
      drive.tokenCalls++;
      const body = Buffer.concat(chunks).toString("utf8");
      if (body.includes("grant_type=authorization_code")) return json({ access_token: "ya29.test", refresh_token: "1//test-refresh-token", expires_in: 3600 });
      return json({ access_token: "ya29.test", expires_in: 3600 });
    }
    if (!String(req.headers.authorization || "").startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
    if (u.pathname === "/drive/v3/files" && req.method === "GET") {
      return json({ files: drive.folderExists ? [{ id: "folder_1", name: "RangerSagasix — Hasil Generate" }] : [] });
    }
    if (u.pathname === "/drive/v3/files" && req.method === "POST") {
      drive.folderCreates++; drive.folderExists = true;
      return json({ id: "folder_1" });
    }
    if (u.pathname === "/upload/drive/v3/files" && req.method === "POST") {
      drive.uploads++;
      const body = Buffer.concat(chunks).toString("utf8");
      const m = body.match(/"name"\s*:\s*"([^"]+)"/);
      drive.lastUploadName = m ? m[1] : "";
      return json({ id: "file_" + drive.uploads, name: drive.lastUploadName, mimeType: "image/png" });
    }
    if (/^\/drive\/v3\/files\/[\w-]+\/permissions$/.test(u.pathname) && req.method === "POST") {
      drive.permissionCalls++;
      return json({ id: "perm_1" });
    }
    return json({ error: "not found: " + u.pathname }, 404);
  });
});
await new Promise((r) => mockGoogle.listen(0, "127.0.0.1", r));
const googlePort = mockGoogle.address().port;
process.env.GOOGLE_TOKEN_URL = `http://127.0.0.1:${googlePort}/token`;
process.env.DRIVE_API_BASE = `http://127.0.0.1:${googlePort}`;

// ---------- intersepsi fetch: layanan generate + unduhan hasil ----------
const realFetch = globalThis.fetch;
let runSeq = 0, evilCalls = 0;
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith("https://app.flora.ai/api/v1")) {
    const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.endsWith("/workspaces")) return json({ workspaces: [{ id: "ws_test" }] });
    if (u.includes("/projects?")) return json({ projects: [{ name: "RangerSagasix", project_id: "prj_test" }] });
    if (u.endsWith("/generate")) return json({ run_id: "run_test_" + ++runSeq, status: "queued" });
    return json({});
  }
  if (u.startsWith("https://storage.googleapis.com/")) {
    return new Response(PNG_BYTES, { status: 200, headers: { "Content-Type": "image/png", "Content-Length": String(PNG_BYTES.length) } });
  }
  if (u.startsWith("https://evil.example.com/")) { evilCalls++; throw new Error("host jahat tidak boleh dihubungi"); }
  return realFetch(url, opts);
};

// ---------- muat handler ----------
// Setelah penggabungan fungsi (batas 12 fungsi plan Hobby Vercel):
// simpan galeri = POST /api/gallery (file yang sama dengan GET daftar),
// callback OAuth = cabang cb=1 di api/auth/google.js (rewrite dari
// /api/auth/google/callback), logout = cabang mode=logout di
// api/login.js (rewrite dari /api/logout).
const galleryHandler = (await import(new URL("../api/gallery.js", import.meta.url))).default;
const saveHandler = galleryHandler;
const genHandler = (await import(new URL("../api/generate.js", import.meta.url))).default;
const loginHandler = (await import(new URL("../api/login.js", import.meta.url))).default;
const gAuthHandler = (await import(new URL("../api/auth/google.js", import.meta.url))).default;
const gCbHandler = gAuthHandler;

const AUTH = { authorization: "Basic " + Buffer.from("rangersagasix:test-pass-drive").toString("base64") };
function mockRes() {
  return {
    status: null, headers: {}, body: "",
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(s, h) { this.status = s; Object.assign(this.headers, h || {}); },
    end(b) { this.body = b || ""; },
    json() { return JSON.parse(this.body || "null"); },
  };
}
async function call(handler, { method = "GET", headers = {}, body = null, url = "/", query = {} } = {}) {
  const res = mockRes();
  await handler({ method, headers, body, url, query }, res);
  return res;
}

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ✓", name); }
  else { fail++; console.log("  ✗ GAGAL:", name, extra); }
}

// Store dipasang untuk semua seksi.
process.env.KV_REST_API_URL = `http://127.0.0.1:${storePort}`;
process.env.KV_REST_API_TOKEN = "test-token";

// ---------- A: Drive BELUM terhubung — semua tetap jalan ----------
console.log("A. Tanpa env Google:");
let r = await call(saveHandler, { method: "POST", headers: AUTH, body: { run_id: "run_a1", type: "image", model_name: "Seedream 5.5", result_url: "https://storage.googleapis.com/x/a.png" } });
check("POST /api/gallery (simpan) -> 200 configured:false", r.status === 200 && r.json().configured === false, r.body);
check("tidak ada unggahan ke Drive", drive.uploads === 0);
r = await call(genHandler, { method: "POST", headers: AUTH, body: { type: "image", prompt: "kucing", model: "t2i-test", model_name: "Nano Banana 2.1" } });
check("generate tetap 201 tanpa Drive", r.status === 201, "status=" + r.status);
r = await call(galleryHandler, { headers: {} });
check("gallery -> configured:true, items kosong", r.status === 200 && r.json().configured === true && r.json().items.length === 0, r.body);

// ---------- B: Drive terhubung — simpan sekali, dedupe, indeks ----------
console.log("B. Drive terhubung (mock Google):");
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.GOOGLE_REFRESH_TOKEN = "test-refresh-token";

r = await call(saveHandler, { method: "POST", headers: AUTH, body: { run_id: "run_b1", type: "image", model_name: "Seedream 5.5", result_url: "https://storage.googleapis.com/bucket/hasil1.png" } });
check("simpan pertama -> saved:true", r.status === 200 && r.json().saved === true, r.body);
check("tepat 1 unggahan ke Drive", drive.uploads === 1);
check("folder dibuat tepat sekali", drive.folderCreates === 1);
check("izin baca publik diatur sekali", drive.permissionCalls === 1);
check("nama file rapi (jenis + run_id)", /^rangersagasix-image-run_b1-\d{14}\.png$/.test(drive.lastUploadName), drive.lastUploadName);
check("klaim dedupe tersimpan", strings.get("gallery:saved:run_b1") === "1");
check("indeks galeri berisi 1 entri", (lists.get("gallery:items") || []).length === 1);
check("folder_id tersimpan di store", hashes.get("gallery:config")?.get("folder_id") === "folder_1");

r = await call(saveHandler, { method: "POST", headers: AUTH, body: { run_id: "run_b1", type: "image", model_name: "Seedream 5.5", result_url: "https://storage.googleapis.com/bucket/hasil1.png" } });
check("panggilan ulang run sama -> duplicate:true", r.status === 200 && r.json().duplicate === true, r.body);
check("unggahan TIDAK bertambah (tetap 1)", drive.uploads === 1);

r = await call(saveHandler, { method: "POST", headers: AUTH, body: { run_id: "run_b2", type: "motion", model_name: "Kling 3.0 Pro Motion Control", result_url: "https://storage.googleapis.com/bucket/hasil2.png" } });
check("simpan kedua (motion) -> saved:true", r.status === 200 && r.json().saved === true, r.body);
check("folder TIDAK dibuat ulang", drive.folderCreates === 1);
check("indeks galeri berisi 2 entri", (lists.get("gallery:items") || []).length === 2);

r = await call(galleryHandler, { headers: {} });
const items = r.json().items || [];
check("gallery -> 2 item", items.length === 2, r.body);
check("terbaru di depan (motion run_b2 dulu)", items[0]?.type === "motion" && items[0]?.fileId === "file_2");
check("item lama membawa model + tanggal WIB", items[1]?.model_name === "Seedream 5.5" && /\+07:00$/.test(items[1]?.created_at || ""));

// ---------- C: host hasil tidak diizinkan ----------
console.log("C. Validasi URL hasil:");
r = await call(saveHandler, { method: "POST", headers: AUTH, body: { run_id: "run_c1", type: "image", model_name: "X", result_url: "https://evil.example.com/x.png" } });
check("host asing -> 403", r.status === 403, "status=" + r.status);
check("host asing tidak pernah dihubungi", evilCalls === 0);
check("tidak ada klaim dedupe untuk run yang ditolak", !strings.has("gallery:saved:run_c1"));
check("unggahan tetap 2", drive.uploads === 2);

// ---------- D: rute hubungkan Drive (gerbang pemilik) ----------
console.log("D. Rute /api/auth/google:");
r = await call(gAuthHandler, { headers: { host: "sagasix.top" }, url: "/api/auth/google" });
check("tanpa login -> 401", r.status === 401, "status=" + r.status);
r = await call(gAuthHandler, { headers: { host: "sagasix.top", ...AUTH }, url: "/api/auth/google" });
const loc = r.headers.Location || "";
check("dengan login -> 302 ke Google", r.status === 302 && loc.startsWith("https://accounts.google.com/o/oauth2/v2/auth"), loc);
check("scope hanya drive.file + offline + consent", loc.includes("scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.file") && loc.includes("access_type=offline") && loc.includes("prompt=consent"), loc);
check("redirect_uri = domain situs + /callback", loc.includes("redirect_uri=https%3A%2F%2Fsagasix.top%2Fapi%2Fauth%2Fgoogle%2Fcallback"), loc);
r = await call(gCbHandler, { headers: { host: "sagasix.top" }, url: "/api/auth/google?cb=1&code=abc", query: { cb: "1", code: "abc" } });
check("callback (rewrite ?cb=1) tanpa login -> 401", r.status === 401, "status=" + r.status);
r = await call(gCbHandler, { headers: { host: "sagasix.top", ...AUTH }, url: "/api/auth/google?cb=1&code=abc", query: { cb: "1", code: "abc" } });
check("callback (rewrite ?cb=1) -> 200 HTML berisi refresh token sekali tampil", r.status === 200 && String(r.headers["Content-Type"]).includes("text/html") && r.body.includes("1//test-refresh-token") && r.body.includes("GOOGLE_REFRESH_TOKEN"), "status=" + r.status);
r = await call(saveHandler, { method: "POST", headers: {}, body: { run_id: "run_d1", type: "image", model_name: "X", result_url: "https://storage.googleapis.com/x/a.png" } });
check("POST /api/gallery (simpan) tanpa login -> 401", r.status === 401, "status=" + r.status);
delete process.env.GOOGLE_CLIENT_ID;
r = await call(gAuthHandler, { headers: { host: "sagasix.top", ...AUTH }, url: "/api/auth/google" });
check("CLIENT_ID kosong -> 503 bersih", r.status === 503, "status=" + r.status);
process.env.GOOGLE_CLIENT_ID = "test-client-id";

// ---------- E: penggabungan fungsi (batas 12 fungsi plan Hobby) ----------
console.log("E. Penggabungan fungsi serverless:");
{
  const { readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const apiDir = fileURLToPath(new URL("../api/", import.meta.url));
  const countFns = (dir) => {
    let n = 0;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) n += countFns(join(dir, e.name));
      else if (e.name.endsWith(".js") && !e.name.startsWith("_")) n++;
    }
    return n;
  };
  const fnCount = countFns(apiDir);
  check("jumlah file fungsi di api/ (di luar _helper) == 11", fnCount === 11, "terhitung=" + fnCount);
}
// /api/auth/google/callback mencapai cabang callback: tanpa parameter cb
// handler memberi 302 (izin), dengan cb=1 memberi halaman token (teruji
// di seksi D). Di sini ditegaskan lagi pembedanya dari sisi bentuk balas.
r = await call(gAuthHandler, { headers: { host: "sagasix.top", ...AUTH }, url: "/api/auth/google?cb=1" });
check("cb=1 tanpa code -> halaman batal (bukan 302 izin)", r.status === 200 && String(r.headers["Content-Type"]).includes("text/html") && r.body.includes("belum selesai"), "status=" + r.status);
// /api/logout membersihkan cookie lewat target rewrite /api/login?mode=logout.
r = await call(loginHandler, { method: "POST", headers: {}, url: "/api/login?mode=logout", query: { mode: "logout" } });
check("logout via rewrite -> 200 { ok:true }", r.status === 200 && r.json().ok === true, "status=" + r.status);
check("logout via rewrite -> Set-Cookie penghapus sesi (Max-Age=0)", String(r.headers["Set-Cookie"] || "").includes("Max-Age=0"), JSON.stringify(r.headers));
r = await call(loginHandler, { method: "POST", headers: {}, body: { username: "rangersagasix", password: "test-pass-drive" }, url: "/api/login" });
check("login biasa tidak ikut ter-logout (mode kosong -> sesi diterbitkan)", r.status === 200 && String(r.headers["Set-Cookie"] || "").includes("Max-Age=604800"), "status=" + r.status);

console.log(`\nHasil: ${pass} lulus, ${fail} gagal, total ${pass + fail} pemeriksaan.`);
mockStore.close();
mockGoogle.close();
globalThis.fetch = realFetch;
process.exit(fail ? 1 : 0);
