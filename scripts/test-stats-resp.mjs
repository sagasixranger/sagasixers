// Uji statistik lewat transport RESP (REDIS_URL) — pendamping
// test-stats.mjs yang menguji jalur REST:
//   node scripts/test-stats-resp.mjs
// - Server mock Redis lokal (node:net) yang berbicara RESP secukupnya:
//   AUTH/SELECT/PING/INCR/GET/HINCRBY/HSET/HGETALL/PFADD/PFCOUNT.
//   PFCOUNT di mock ini PERSIS (Set), sedangkan HyperLogLog asli memang
//   perkiraan — itu sesuai desain fitur.
// - URL uji memakai redis:// biasa (tanpa TLS) ke mock lokal; produksi
//   memakai rediss:// (TLS) — parser & kliennya sama, hanya socket-nya.
// - fetch ke layanan generate di-mock; handler dipanggil langsung.
import { createServer } from "node:net";

// Env HARUS diatur sebelum modul api/ dimuat (mereka membaca env saat import).
process.env.VERCEL = "1"; // cache project ke /tmp, bukan folder proyek
process.env.FLORA_API_KEY = "test-key-bukan-asli";
delete process.env.SITE_PASSWORD;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.REDIS_URL;

// ---------- mock Redis (RESP) ----------
const rStrings = new Map(), rHashes = new Map(), rHlls = new Map();
let authSeen = null;
const bulk = (s) => (s == null ? "$-1\r\n" : `$${Buffer.byteLength(s, "utf8")}\r\n${s}\r\n`);
function execResp(raw) {
  const [op, ...args] = raw.map((a) => String(a));
  switch (op.toUpperCase()) {
    case "AUTH": authSeen = args; return "+OK\r\n";
    case "SELECT": return "+OK\r\n";
    case "PING": return "+PONG\r\n";
    case "INCR": { const v = (Number(rStrings.get(args[0])) || 0) + 1; rStrings.set(args[0], String(v)); return `:${v}\r\n`; }
    case "GET": return bulk(rStrings.has(args[0]) ? rStrings.get(args[0]) : null);
    case "HINCRBY": { const h = rHashes.get(args[0]) || new Map(); const v = (Number(h.get(args[1])) || 0) + Number(args[2]); h.set(args[1], String(v)); rHashes.set(args[0], h); return `:${v}\r\n`; }
    case "HSET": { const h = rHashes.get(args[0]) || new Map(); let n = 0; for (let i = 1; i + 1 < args.length; i += 2) { if (!h.has(args[i])) n++; h.set(args[i], args[i + 1]); } rHashes.set(args[0], h); return `:${n}\r\n`; }
    case "HGETALL": { const h = rHashes.get(args[0]); if (!h) return "*0\r\n"; const flat = []; for (const [k, v] of h) flat.push(k, v); return `*${flat.length}\r\n` + flat.map(bulk).join(""); }
    case "PFADD": { const s = rHlls.get(args[0]) || new Set(); const before = s.size; for (const el of args.slice(1)) s.add(el); rHlls.set(args[0], s); return `:${s.size > before ? 1 : 0}\r\n`; }
    case "PFCOUNT": { const s = rHlls.get(args[0]); return `:${s ? s.size : 0}\r\n`; }
    default: return `-ERR perintah tidak dikenal: ${op}\r\n`;
  }
}
// Parser permintaan RESP: satu perintah = array berisi bulk string.
function tryParseRequest(buf) {
  if (buf.length === 0 || buf[0] !== 0x2a) return null; // '*'
  const lineEnd = buf.indexOf("\r\n");
  if (lineEnd === -1) return null;
  const n = Number(buf.toString("utf8", 1, lineEnd));
  if (!Number.isInteger(n) || n <= 0) return null;
  const args = [];
  let cur = lineEnd + 2;
  for (let i = 0; i < n; i++) {
    if (cur >= buf.length || buf[cur] !== 0x24) return null; // '$'
    const le = buf.indexOf("\r\n", cur);
    if (le === -1) return null;
    const len = Number(buf.toString("utf8", cur + 1, le));
    const start = le + 2;
    if (buf.length < start + len + 2) return null;
    args.push(buf.toString("utf8", start, start + len));
    cur = start + len + 2;
  }
  return { args, next: cur };
}
const respServer = createServer((sock) => {
  let buf = Buffer.alloc(0);
  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    let out = "";
    for (;;) {
      const r = tryParseRequest(buf);
      if (!r) break;
      out += execResp(r.args);
      buf = buf.subarray(r.next);
    }
    if (out) sock.write(out);
  });
  sock.on("error", () => {});
});
await new Promise((r) => respServer.listen(0, "127.0.0.1", r));
const respPort = respServer.address().port;
// redis:// polos ke mock lokal (produksi: rediss://). Password sengaja
// unik supaya bisa diverifikasi bahwa klien mengirim AUTH yang benar.
process.env.REDIS_URL = `redis://default:testpass-resp@127.0.0.1:${respPort}`;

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

// ---------- F: hanya REDIS_URL — generate tercatat lewat RESP ----------
console.log("F. Store RESP (mock Redis, hanya REDIS_URL):");
let r = await doGenerate({ type: "image", kind: "image", prompt: "kucing", model: "t2i-test", model_name: "Nano Banana 2.1", vid: "visitor-alpha-1" });
check("generate gambar -> 201", r.status === 201, "status=" + r.status + " body=" + r.body);
check("klien mengirim AUTH user 'default' + password dari URL", Array.isArray(authSeen) && authSeen[0] === "default" && authSeen[1] === "testpass-resp", JSON.stringify(authSeen));
check("counter hari image = 1", rStrings.get(dayKey("image")) === "1");
check("counter total image = 1", rStrings.get("stats:total:image") === "1");
check("hash model hari: Nano Banana 2.1 = 1", rHashes.get(dayKey("models"))?.get("Nano Banana 2.1") === "1");
check("hash model total: Nano Banana 2.1 = 1", rHashes.get("stats:total:models")?.get("Nano Banana 2.1") === "1");
check("peta model_id tersimpan", rHashes.get("stats:models:ids")?.get("Nano Banana 2.1") === "t2i-test");
check("unik hari = 1 orang", (rHlls.get(dayKey("uniq"))?.size || 0) === 1);

r = await doGenerate({ type: "video", kind: "video", prompt: "hujan", model: "t2v-test", model_name: "Kling 3.0", vid: "visitor-alpha-1" });
check("generate video -> 201", r.status === 201);
check("counter hari video = 1", rStrings.get(dayKey("video")) === "1");
check("pengunjung sama tidak menggandakan unik", (rHlls.get(dayKey("uniq"))?.size || 0) === 1);

r = await doGenerate({ type: "video", kind: "motion", prompt: "gerak", model: "mc-test", model_name: "Kling 3.0 Pro Motion Control", vid: "visitor-beta-2" });
check("generate motion -> 201", r.status === 201);
check("motion tercatat sebagai motion (bukan video)", rStrings.get(dayKey("motion")) === "1" && rStrings.get(dayKey("video")) === "1");
check("unik hari = 2 orang", (rHlls.get(dayKey("uniq"))?.size || 0) === 2);

r = await doGenerate({ type: "image", kind: "image", prompt: "lagi", model: "t2i-test", model_name: "Nano Banana 2.1" });
check("generate tanpa vid -> 201", r.status === 201);
check("counter hari image = 2", rStrings.get(dayKey("image")) === "2");
check("tanpa vid: unik tetap 2", (rHlls.get(dayKey("uniq"))?.size || 0) === 2);
check("model Nano Banana 2.1 hari = 2", rHashes.get(dayKey("models"))?.get("Nano Banana 2.1") === "2");

// ---------- G: /api/stats mengagregasi lewat RESP ----------
console.log("G. Endpoint /api/stats via RESP:");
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

// ---------- H: REDIS_URL menunjuk port mati — semua tetap anggun ----------
console.log("H. REDIS_URL tidak terjangkau:");
process.env.REDIS_URL = "redis://default:testpass-resp@127.0.0.1:1";
r = await doGenerate({ type: "image", kind: "image", prompt: "store mati", model: "t2i-test", model_name: "Nano Banana 2.1" });
check("generate tetap 201 saat Redis mati", r.status === 201, "status=" + r.status);
check("tidak ada catatan baru saat Redis mati", rStrings.get(dayKey("image")) === "2");
r = await doStats();
check("stats -> configured:false + unavailable saat Redis mati", r.json().configured === false && r.json().unavailable === true, r.body);

// ---------- I: env REST (mati) + REDIS_URL (hidup) — REST tetap diprioritaskan ----------
console.log("I. Prioritas transport REST di atas RESP:");
process.env.REDIS_URL = `redis://default:testpass-resp@127.0.0.1:${respPort}`;
process.env.UPSTASH_REDIS_REST_URL = "http://127.0.0.1:1";
process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
r = await doGenerate({ type: "image", kind: "image", prompt: "prioritas", model: "t2i-test", model_name: "Nano Banana 2.1" });
check("generate tetap 201", r.status === 201, "status=" + r.status);
check("RESP tidak disentuh saat REST terkonfigurasi (image tetap 2)", rStrings.get(dayKey("image")) === "2");
r = await doStats();
check("stats mengikuti REST (mati) -> unavailable, bukan diam-diam pindah RESP", r.json().configured === false && r.json().unavailable === true, r.body);
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.REDIS_URL;

console.log(`\nHasil: ${pass} lulus, ${fail} gagal, total ${pass + fail} pemeriksaan.`);
respServer.close();
globalThis.fetch = realFetch;
process.exit(fail ? 1 : 0);
