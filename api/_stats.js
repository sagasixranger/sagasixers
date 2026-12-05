// RangerSagasix — statistik generate, disimpan di database MILIK SITUS
// SENDIRI (Upstash Redis / Vercel KV lewat REST API, fetch polos tanpa
// dependensi). Statistik TIDAK terikat ke API key layanan generate:
// ganti key, kredit habis, top up lagi — hitungan di sini tidak pernah
// ikut reset, karena yang menyimpan adalah store situs ini sendiri.
//
// Env yang dibaca (dicek tiap panggilan, bukan saat modul dimuat):
//   KV_REST_API_URL + KV_REST_API_TOKEN            (diisi otomatis Vercel KV)
//   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (Upstash manual)
// Kalau dua-duanya tidak ada: fitur statistik nonaktif dengan anggun —
// generate tetap jalan normal, /api/stats membalas { configured: false }.
//
// Model data (tanggal = hari Asia/Jakarta, format YYYY-MM-DD):
//   stats:day:<tgl>:image|video|motion   INCR     generate per jenis per hari
//   stats:total:image|video|motion       INCR     total sepanjang masa
//   stats:day:<tgl>:models               HASH     nama model -> jumlah (hari itu)
//   stats:total:models                   HASH     nama model -> jumlah (total)
//   stats:models:ids                     HASH     nama model -> model_id terakhir
//   stats:day:<tgl>:uniq                 HLL      perkiraan orang unik per hari

const TYPES = ["image", "video", "motion"];

export function statsConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

export const statsConfigured = () => Boolean(statsConfig());

// Kunci hari menurut Asia/Jakarta, apa pun zona waktu server (Vercel = UTC).
const wibFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export function wibDateKey(date = new Date()) {
  // en-CA menghasilkan "YYYY-MM-DD".
  return wibFmt.format(date);
}

// Satu round-trip pipeline ke Upstash REST. Melempar error pada kegagalan
// apa pun — pemanggil yang memutuskan cara menelan errornya.
async function redisPipeline(commands, timeoutMs = 2500) {
  const cfg = statsConfig();
  if (!cfg) throw new Error("stats store not configured");
  let res;
  try {
    res = await fetch(`${cfg.url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error(`stats store unreachable: ${e.message || "network"}`);
  }
  if (!res.ok) throw new Error(`stats store replied ${res.status}`);
  const data = await res.json().catch(() => null);
  if (!Array.isArray(data)) throw new Error("stats store replied non-array");
  return data.map((entry) => {
    if (entry && entry.error) throw new Error(`stats store command error: ${entry.error}`);
    return entry ? entry.result : null;
  });
}

const cleanName = (s, fallback) => {
  const v = String(s == null ? "" : s).replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return v || fallback;
};
export const cleanVisitorId = (s) => {
  const v = String(s == null ? "" : s).trim();
  return /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null;
};

// Catat satu generate yang BERHASIL dibuat. Fungsi ini TIDAK PERNAH
// melempar error — statistik yang gagal tidak boleh mengganggu generate.
export async function recordGenerate({ type, modelName, modelId, visitorId } = {}) {
  try {
    if (!statsConfig()) return false;
    const t = TYPES.includes(type) ? type : "image";
    const day = wibDateKey();
    const name = cleanName(modelName, cleanName(modelId, "Model"));
    const commands = [
      ["INCR", `stats:day:${day}:${t}`],
      ["INCR", `stats:total:${t}`],
      ["HINCRBY", `stats:day:${day}:models`, name, 1],
      ["HINCRBY", `stats:total:models`, name, 1],
    ];
    if (modelId) commands.push(["HSET", "stats:models:ids", name, String(modelId).slice(0, 120)]);
    const vid = cleanVisitorId(visitorId);
    if (vid) commands.push(["PFADD", `stats:day:${day}:uniq`, vid]);
    await redisPipeline(commands, 1500);
    return true;
  } catch (e) {
    console.error("[stats] catat generate gagal (diabaikan):", e.message);
    return false;
  }
}

function hashToModels(flat, ids) {
  const out = [];
  if (Array.isArray(flat)) {
    for (let i = 0; i + 1 < flat.length; i += 2) {
      out.push({ name: String(flat[i]), id: ids && ids[String(flat[i])] ? String(ids[String(flat[i])]) : null, count: Number(flat[i + 1]) || 0 });
    }
  }
  out.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return out;
}
function flatToMap(flat) {
  const m = {};
  if (Array.isArray(flat)) for (let i = 0; i + 1 < flat.length; i += 2) m[String(flat[i])] = flat[i + 1];
  return m;
}
const num = (v) => Number(v) || 0;

// Baca agregat untuk /api/stats. Melempar error bila store tidak bisa
// dihubungi — pemanggil (endpoint) yang mengubahnya jadi respons anggun.
export async function readStats() {
  const day = wibDateKey();
  const r = await redisPipeline([
    ["GET", `stats:day:${day}:image`],
    ["GET", `stats:day:${day}:video`],
    ["GET", `stats:day:${day}:motion`],
    ["PFCOUNT", `stats:day:${day}:uniq`],
    ["HGETALL", `stats:day:${day}:models`],
    ["GET", "stats:total:image"],
    ["GET", "stats:total:video"],
    ["GET", "stats:total:motion"],
    ["HGETALL", "stats:total:models"],
    ["HGETALL", "stats:models:ids"],
  ]);
  const ids = flatToMap(r[9]);
  return {
    today: {
      date: day,
      image: num(r[0]),
      video: num(r[1]),
      motion: num(r[2]),
      unique: num(r[3]),
      models: hashToModels(r[4], ids),
    },
    total: {
      image: num(r[5]),
      video: num(r[6]),
      motion: num(r[7]),
      models: hashToModels(r[8], ids).slice(0, 10),
    },
  };
}
