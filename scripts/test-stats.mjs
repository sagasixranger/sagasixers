// Uji statistik generate — tanpa jaringan & tanpa store beneran:
//   node scripts/test-stats.mjs
// - Server mock Upstash REST lokal (in-memory): INCR/GET/HINCRBY/HSET/
//   HGETALL/PFADD/PFCOUNT. PFCOUNT di mock ini PERSIS (Set), sedangkan
//   HyperLogLog asli memang perkiraan — itu sesuai desain fitur.
// - fetch ke layanan generate di-mock (workspaces/projects/generate).
// - Handler api/generate.js & api/stats.js dipanggil langsung (req/res tiruan).
import { createServer } from "node:http";

// Env HARUS diatur sebelum modul api/ dimuat (mereka membaca env saat import).
process.env.VERCEL = "1"; // cache project ke /tmp, bukan folder proyek
process.env.FLORA_API_KEY = "test-key-bukan-asli";
delete process.env.SITE_PASSWORD;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.REDIS_URL; // suite ini khusus jalur REST — REDIS_URL diuji di test-stats-resp.mjs

// ---------- mock Upstash REST ----------
const strings = new Map(), hashes = new Map(), hlls = new Map();
function execCmd(raw) {
  const [op, ...args] = raw.map((a) => String(a));
  switch (op.toUpperCase()) {
    case "INCR": { const v = (Number(strings.get(args[0])) || 0) + 1; strings.set(args[0], String(v)); return v; }
    case "GET": return strings.has(args[0]) ? strings.get(args[0]) : null;
    case "HINCRBY": { const h = hashes.get(args[0]) || new Map(); const v = (Number(h.get(args[1])) || 0) + Number(args[2]); h.set(args[1], String(v)); hashes.set(args[0], h); return v; }
    case "HSET": { const h = hashes.get(args[0]) || new Map(); let n = 0; for (let i = 1; i + 1 < args.length; i += 2) { if (!h.has(args[i])) n++; h.set(args[i], args[i + 1]); } hashes.set(args[0], h); return n; }
    case "HGETALL": { const h = hashes.get(args[0]); if (!h) return []; const out = []; for (const [k, v] of h) out.push(k, v); return out; }
    case "PFADD": { const s = hlls.get(args[0]) || new Set(); const before = s.size; for (const el of args.slice(1)) s.add(el); hlls.set(args[0], s); return s.size > before ? 1 : 0; }
    case "PFCOUNT": { const s = hlls.get(args[0]); return s ? s.size : 0; }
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

// ---------- mock layanan generate (fetch diganti untuk host upstream saja) ----------
const realFetch = globalThis.fetch;
let runSeq = 0;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith("https://app.flora.ai/api/v1")) {
    const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.endsWith("/workspaces")) return json({ workspaces: [{ id: "ws_test" }] });
    if (u.includes("/projects?")) return json({ projects: [{ name: "RangerSagasix", project_id: "prj_test" }] });
    if (u.endsWith("/generate")) return json({ run_id: "run_test_" + ++runSeq, status: "queued" });
    return json({});
  }
  return realFetch(url, opts);
};

// ---------- muat handler ----------
const genHandler = (await import(new URL("../api/generate.js", import.meta.url))).default;
const statsHandler = (await import(new URL("../api/stats.js", import.meta.url))).default;
const { wibDateKey } = await import(new URL("../api/_stats.js", import.meta.url));

function mockRes() {
  return {
    status: null, headers: {}, body: "",
    setHeader(k, v) { this.headers[k] = v; },
    writeHead(s, h) { this.status = s; Object.assign(this.headers, h || {}); },
    end(b) { this.body = b || ""; },
    json() { return JSON.parse(this.body || "null"); },
  };
}
const post = (body, headers = {}) => ({ method: "POST", headers, body, query: {} });
const get = (headers = {}) => ({ method: "GET", headers, query: {} });
async function doGenerate(body, headers) { const res = mockRes(); await genHandler(post(body, headers), res); return res; }
async function doStats() { const res = mockRes(); await statsHandler(get(), res); return res; }

// ---------- kerangka assertion ----------
let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ✓", name); }
  else { fail++; console.log("  ✗ GAGAL:", name, extra); }
}
const day = wibDateKey();
const dayKey = (suffix) => `stats:day:${day}:${suffix}`;

// ---------- A: store terpasang — generate tercatat persis sekali ----------
console.log("A. Store terpasang (mock Upstash):");
process.env.KV_REST_API_URL = `http://127.0.0.1:${storePort}`;
process.env.KV_REST_API_TOKEN = "test-token";

let r = await doGenerate({ type: "image", kind: "image", prompt: "kucing", model: "t2i-test", model_name: "Nano Banana 2.1", vid: "visitor-alpha-1" });
check("generate gambar -> 201", r.status === 201, "status=" + r.status + " body=" + r.body);
check("counter hari image = 1", strings.get(dayKey("image")) === "1");
check("counter total image = 1", strings.get("stats:total:image") === "1");
check("hash model hari: Nano Banana 2.1 = 1", hashes.get(dayKey("models"))?.get("Nano Banana 2.1") === "1");
check("hash model total: Nano Banana 2.1 = 1", hashes.get("stats:total:models")?.get("Nano Banana 2.1") === "1");
check("peta model_id tersimpan", hashes.get("stats:models:ids")?.get("Nano Banana 2.1") === "t2i-test");
check("unik hari = 1 orang", (hlls.get(dayKey("uniq"))?.size || 0) === 1);

r = await doGenerate({ type: "video", kind: "video", prompt: "hujan", model: "t2v-test", model_name: "Kling 3.0", vid: "visitor-alpha-1" });
check("generate video -> 201", r.status === 201);
check("counter hari video = 1", strings.get(dayKey("video")) === "1");
check("pengunjung sama tidak menggandakan unik", (hlls.get(dayKey("uniq"))?.size || 0) === 1);

r = await doGenerate({ type: "video", kind: "motion", prompt: "gerak", model: "mc-test", model_name: "Kling 3.0 Pro Motion Control", vid: "visitor-beta-2" });
check("generate motion -> 201", r.status === 201);
check("motion tercatat sebagai motion (bukan video)", strings.get(dayKey("motion")) === "1" && strings.get(dayKey("video")) === "1");
check("unik hari = 2 orang", (hlls.get(dayKey("uniq"))?.size || 0) === 2);

r = await doGenerate({ type: "image", kind: "image", prompt: "lagi", model: "t2i-test", model_name: "Nano Banana 2.1" });
check("generate tanpa vid -> 201", r.status === 201);
check("counter hari image = 2", strings.get(dayKey("image")) === "2");
check("tanpa vid: unik tetap 2", (hlls.get(dayKey("uniq"))?.size || 0) === 2);
check("model Nano Banana 2.1 hari = 2", hashes.get(dayKey("models"))?.get("Nano Banana 2.1") === "2");

// ---------- B: /api/stats mengagregasi dengan benar ----------
console.log("B. Endpoint /api/stats:");
r = await doStats();
const s = r.json();
check("stats -> 200 + configured:true", r.status === 200 && s.configured === true, r.body);
check("today.image = 2", s.today?.image === 2);
check("today.video = 1", s.today?.video === 1);
check("today.motion = 1", s.today?.motion === 1);
check("today.unique = 2", s.today?.unique === 2);
check("today.date = kunci WIB hari ini", s.today?.date === day);
check("model hari terurut desc (Nano Banana 2.1 dulu)", s.today?.models?.[0]?.name === "Nano Banana 2.1" && s.today?.models?.[0]?.count === 2);
check("model hari membawa model_id", s.today?.models?.[0]?.id === "t2i-test");
check("total sama dengan akumulasi hari ini", s.total?.image === 2 && s.total?.video === 1 && s.total?.motion === 1);
check("total.models terisi 3 model", Array.isArray(s.total?.models) && s.total.models.length === 3);

// ---------- C: store TIDAK terpasang — semua tetap jalan ----------
console.log("C. Tanpa store:");
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
r = await doStats();
check("stats -> configured:false", r.status === 200 && r.json().configured === false, r.body);
r = await doGenerate({ type: "image", kind: "image", prompt: "tetap jalan", model: "t2i-test", model_name: "Nano Banana 2.1", vid: "visitor-alpha-1" });
check("generate tetap 201 tanpa store", r.status === 201, "status=" + r.status);
check("tidak ada catatan baru saat store mati", strings.get(dayKey("image")) === "2");

// ---------- D: store terpasang tapi MATI — generate tidak boleh ikut rusak ----------
console.log("D. Store tidak terjangkau:");
process.env.KV_REST_API_URL = "http://127.0.0.1:1";
process.env.KV_REST_API_TOKEN = "test-token";
r = await doGenerate({ type: "image", kind: "image", prompt: "store mati", model: "t2i-test", model_name: "Nano Banana 2.1" });
check("generate tetap 201 saat store mati", r.status === 201, "status=" + r.status);
r = await doStats();
check("stats -> configured:false + unavailable saat store mati", r.json().configured === false && r.json().unavailable === true, r.body);
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;

// ---------- E: kunci tanggal WIB ----------
console.log("E. Tanggal Asia/Jakarta:");
check("16:59:59Z = 23:59 WIB -> hari yang sama", wibDateKey(new Date("2026-12-05T16:59:59Z")) === "2026-12-05", wibDateKey(new Date("2026-12-05T16:59:59Z")));
check("17:00:00Z = 00:00 WIB -> hari berikutnya", wibDateKey(new Date("2026-12-05T17:00:00Z")) === "2026-12-06", wibDateKey(new Date("2026-12-05T17:00:00Z")));
check("00:00:00Z = 07:00 WIB -> hari yang sama", wibDateKey(new Date("2026-01-01T00:00:00Z")) === "2026-01-01");

console.log(`\nHasil: ${pass} lulus, ${fail} gagal, total ${pass + fail} pemeriksaan.`);
mockStore.close();
globalThis.fetch = realFetch;
process.exit(fail ? 1 : 0);
