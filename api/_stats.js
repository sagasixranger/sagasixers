// RangerSagasix — statistik generate, disimpan di database MILIK SITUS
// SENDIRI (Upstash Redis). Statistik TIDAK terikat ke API key layanan
// generate: ganti key, kredit habis, top up lagi — hitungan di sini tidak
// pernah ikut reset, karena yang menyimpan adalah store situs ini sendiri.
//
// Transport yang didukung (dipilih otomatis, dicek tiap panggilan —
// bukan saat modul dimuat — dengan urutan prioritas):
//   1. REST: KV_REST_API_URL + KV_REST_API_TOKEN (diisi otomatis Vercel KV)
//      atau UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (Upstash manual)
//   2. RESP: REDIS_URL (rediss://default:<password>@<host>:<port>) —
//      inilah SATU-SATUNYA env yang disuntikkan integrasi Upstash lewat
//      Vercel Marketplace. Dihubungi langsung lewat protokol Redis (RESP)
//      di atas TLS memakai node:tls, tetap tanpa dependensi npm.
// Kalau tidak ada satu pun: fitur statistik nonaktif dengan anggun —
// generate tetap jalan normal, /api/stats membalas { configured: false }.
//
// Model data (tanggal = hari Asia/Jakarta, format YYYY-MM-DD):
//   stats:day:<tgl>:image|video|motion   INCR     generate per jenis per hari
//   stats:total:image|video|motion       INCR     total sepanjang masa
//   stats:day:<tgl>:models               HASH     nama model -> jumlah (hari itu)
//   stats:total:models                   HASH     nama model -> jumlah (total)
//   stats:models:ids                     HASH     nama model -> model_id terakhir
//   stats:day:<tgl>:uniq                 HLL      perkiraan orang unik per hari

import { connect as tlsConnect } from "node:tls";
import { connect as netConnect } from "node:net";

const TYPES = ["image", "video", "motion"];

export function statsConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  if (url && token) return { mode: "rest", url: url.replace(/\/+$/, ""), token };
  const redisUrl = String(process.env.REDIS_URL || "").trim();
  if (redisUrl) {
    try {
      const u = new URL(redisUrl);
      if ((u.protocol === "rediss:" || u.protocol === "redis:") && u.hostname) {
        return { mode: "resp", redisUrl };
      }
    } catch { /* REDIS_URL tidak valid — anggap store belum terpasang */ }
  }
  return null;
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

// ---------- Transport 1: REST (Upstash / Vercel KV) ----------
// Satu round-trip pipeline ke Upstash REST. Melempar error pada kegagalan
// apa pun — pemanggil yang memutuskan cara menelan errornya.
async function restPipeline(cfg, commands, timeoutMs) {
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

// ---------- Transport 2: RESP langsung lewat (TLS) socket ----------
// Klien Redis minimal satu-tembak: buka koneksi, AUTH (+SELECT bila
// perlu), kirim SEMUA perintah sekaligus (pipeline), baca semua balasan,
// tutup. Tanpa koneksi menggantung — cocok untuk fungsi serverless.

function parseRedisUrl(raw) {
  const u = new URL(raw);
  const tls = u.protocol === "rediss:";
  const port = u.port ? Number(u.port) : (tls ? 6380 : 6379);
  const username = u.username ? decodeURIComponent(u.username) : "";
  const password = u.password ? decodeURIComponent(u.password) : "";
  const dbRaw = u.pathname && u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0;
  return {
    tls,
    host: u.hostname,
    port: Number.isInteger(port) && port > 0 ? port : (tls ? 6380 : 6379),
    username,
    password,
    db: Number.isInteger(dbRaw) && dbRaw > 0 ? dbRaw : 0,
  };
}

function encodeRespCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const a of args) {
    const s = String(a);
    out += `$${Buffer.byteLength(s, "utf8")}\r\n${s}\r\n`;
  }
  return out;
}

// Parser RESP bertahap: parse SATU nilai dari buf mulai di pos.
// Mengembalikan { value, next } atau null bila data belum lengkap.
// Error balasan server dikembalikan sebagai Error bertanda respError
// (bukan dilempar) supaya pemanggil bisa memeriksa seluruh batch.
function parseRespValue(buf, pos) {
  if (pos >= buf.length) return null;
  const type = String.fromCharCode(buf[pos]);
  const lineEnd = buf.indexOf("\r\n", pos);
  if (type === "+" || type === "-" || type === ":") {
    if (lineEnd === -1) return null;
    const line = buf.toString("utf8", pos + 1, lineEnd);
    if (type === "+") return { value: line, next: lineEnd + 2 };
    if (type === ":") {
      const n = Number(line);
      return { value: Number.isFinite(n) ? n : 0, next: lineEnd + 2 };
    }
    const err = new Error(line);
    err.respError = true;
    return { value: err, next: lineEnd + 2 };
  }
  if (type === "$") {
    if (lineEnd === -1) return null;
    const len = Number(buf.toString("utf8", pos + 1, lineEnd));
    if (len === -1) return { value: null, next: lineEnd + 2 };
    if (!Number.isInteger(len) || len < -1) throw new Error("stats store protocol error");
    const start = lineEnd + 2;
    if (buf.length < start + len + 2) return null;
    return { value: buf.toString("utf8", start, start + len), next: start + len + 2 };
  }
  if (type === "*" || type === "%") {
    if (lineEnd === -1) return null;
    const n = Number(buf.toString("utf8", pos + 1, lineEnd));
    if (n === -1) return { value: null, next: lineEnd + 2 };
    if (!Number.isInteger(n) || n < -1) throw new Error("stats store protocol error");
    // Map (%) berisi 2n nilai berurutan kunci,nilai,... — diratakan jadi
    // array datar, persis bentuk balasan HGETALL di RESP2.
    const count = type === "%" ? n * 2 : n;
    const items = [];
    let cur = lineEnd + 2;
    for (let i = 0; i < count; i++) {
      const r = parseRespValue(buf, cur);
      if (!r) return null;
      items.push(r.value);
      cur = r.next;
    }
    return { value: items, next: cur };
  }
  if (type === "_") { // RESP3 null
    if (lineEnd === -1) return null;
    return { value: null, next: lineEnd + 2 };
  }
  if (type === "#") { // RESP3 boolean
    if (lineEnd === -1) return null;
    return { value: buf.toString("utf8", pos + 1, lineEnd) === "t", next: lineEnd + 2 };
  }
  if (type === ",") { // RESP3 double
    if (lineEnd === -1) return null;
    const n = Number(buf.toString("utf8", pos + 1, lineEnd));
    return { value: Number.isFinite(n) ? n : 0, next: lineEnd + 2 };
  }
  throw new Error("stats store protocol error");
}

function respPipeline(cfg, commands, timeoutMs) {
  const target = parseRedisUrl(cfg.redisUrl);
  return new Promise((resolve, reject) => {
    const prelude = [];
    if (target.password) {
      prelude.push(target.username ? ["AUTH", target.username, target.password] : ["AUTH", target.password]);
    }
    if (target.db) prelude.push(["SELECT", String(target.db)]);
    const batch = [...prelude, ...commands];
    const expected = batch.length;
    const replies = [];
    let buffer = Buffer.alloc(0);
    let socket = null;
    let settled = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) { try { socket.destroy(); } catch { /* abaikan */ } }
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error("stats store timeout")),
      Math.max(100, timeoutMs)
    );

    try {
      socket = target.tls
        ? tlsConnect({ host: target.host, port: target.port, servername: target.host })
        : netConnect({ host: target.host, port: target.port });
    } catch (e) {
      finish(reject, new Error(`stats store unreachable: ${e.message || "network"}`));
      return;
    }
    socket.once("error", (e) =>
      finish(reject, new Error(`stats store unreachable: ${e.message || "network"}`)));
    socket.once("close", () => {
      if (!settled) finish(reject, new Error("stats store closed early"));
    });
    const onReady = () => {
      try { socket.write(batch.map(encodeRespCommand).join("")); }
      catch (e) { finish(reject, new Error(`stats store unreachable: ${e.message || "network"}`)); }
    };
    if (target.tls) socket.once("secureConnect", onReady);
    else socket.once("connect", onReady);
    socket.on("data", (chunk) => {
      if (settled) return;
      buffer = Buffer.concat([buffer, chunk]);
      try {
        let offset = 0;
        while (replies.length < expected) {
          const r = parseRespValue(buffer, offset);
          if (!r) break;
          replies.push(r.value);
          offset = r.next;
          // Kegagalan AUTH/SELECT = gagal total, jangan tunggu sisanya.
          if (replies.length <= prelude.length && r.value instanceof Error) {
            return finish(reject, new Error(`stats store command error: ${r.value.message}`));
          }
        }
        buffer = buffer.subarray(offset);
        if (replies.length >= expected) {
          const results = replies.slice(prelude.length);
          const bad = results.find((v) => v instanceof Error);
          if (bad) return finish(reject, new Error(`stats store command error: ${bad.message}`));
          finish(resolve, results);
        }
      } catch (e) {
        finish(reject, e instanceof Error ? e : new Error("stats store protocol error"));
      }
    });
  });
}

// Satu pintu untuk kedua transport: bentuk balasan disamakan dengan
// balasan REST (angka untuk INCR/PFCOUNT, string untuk GET, array datar
// untuk HGETALL) supaya logika di atasnya tidak berubah sama sekali.
async function redisPipeline(commands, timeoutMs = 2500) {
  const cfg = statsConfig();
  if (!cfg) throw new Error("stats store not configured");
  if (cfg.mode === "resp") return respPipeline(cfg, commands, timeoutMs);
  return restPipeline(cfg, commands, timeoutMs);
}

// Pintu generik ke store yang sama untuk fitur lain (indeks Galeri di
// api/_drive.js & api/gallery-save.js memakai store ini juga — satu
// database milik situs untuk statistik + galeri). Melempar error bila
// store belum terpasang / tidak terjangkau; pemanggil yang menelan.
export async function storePipeline(commands, timeoutMs = 5000) {
  return redisPipeline(commands, timeoutMs);
}
export const storeConfigured = statsConfigured;

// Stempel waktu ISO menurut Asia/Jakarta (dengan offset +07:00 eksplisit),
// untuk tanggal tampil di kartu Galeri.
const wibPartsFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
export function wibNowIso(date = new Date()) {
  const p = {};
  for (const part of wibPartsFmt.formatToParts(date)) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+07:00`;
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
