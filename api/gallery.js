// /api/gallery — SATU fungsi serverless untuk Galeri (batas plan Hobby
// Vercel: maks 12 fungsi per deployment):
//   GET  /api/gallery  publik (seperti /api/config & /api/stats): daftar
//                      hasil generate asli yang sudah tersimpan ke Drive
//                      pemilik situs, dibaca dari indeks di store milik
//                      situs (bukan dari Drive langsung). Item terbaru
//                      di depan. Tanpa store / Drive belum terhubung ->
//                      { configured: false, items: [] } dan halaman
//                      Galeri menampilkan keadaan kosong yang netral.
//   POST /api/gallery  simpan SATU hasil generate ke Drive pemilik situs
//                      + catat ke indeks Galeri (dulu /api/gallery-save).
//                      Dipanggil frontend sekali saat sebuah run selesai
//                      (fire-and-forget dari sisi pengguna).
//                      Body: { run_id, type, model_name, result_url }
// Pengaman POST berlapis supaya endpoint ini TIDAK jadi proxy unggah
// terbuka:
//  - wajib sesi situs bila SITE_PASSWORD diisi (pemeriksaan manual di
//    cabang POST, karena handler ini berbagi guard auth:false demi GET
//    publik — perilakunya persis gerbang guard)
//  - result_url wajib lolos daftar host hasil yang sama dengan /api/download
//  - dedupe per run_id di store situs (SET NX): panggilan ulang / dobel
//    untuk run yang sama adalah no-op, tidak pernah menggandakan file
//  - ukuran unduhan dibatasi (MAX_BYTES) dan dihitung sambil mengalir
// Drive belum terhubung (env Google kosong) -> { configured: false },
// frontend diam saja, generate & statistik tidak terpengaruh sama sekali.
import { guard, readJson, sendJson, sendError, isAllowedResultUrl, isAuthenticated, SITE_PASSWORD } from "./_lib.js";
import { storePipeline, storeConfigured, wibNowIso } from "./_stats.js";
import { driveConfigured, uploadResult } from "./_drive.js";

const LIMIT = 60;
const TYPES = ["image", "video", "motion"];
const MAX_BYTES = 200 * 1024 * 1024; // batas keras unduhan hasil
const EXT_BY_MIME = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/avif": "avif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

const cleanField = (s, max) => String(s == null ? "" : s)
  .replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

// ---------- GET: daftar isi Galeri ----------
async function listGallery(req, res) {
  if (!storeConfigured()) return sendJson(res, 200, { ok: true, configured: false, items: [] });
  try {
    const r = await storePipeline([["LRANGE", "gallery:items", "0", String(LIMIT - 1)]], 5000);
    const raw = Array.isArray(r?.[0]) ? r[0] : [];
    const items = [];
    for (const s of raw) {
      try {
        const it = JSON.parse(String(s));
        if (it && typeof it.fileId === "string" && it.fileId) {
          items.push({
            fileId: it.fileId,
            type: TYPES.includes(it.type) ? it.type : "image",
            model_name: String(it.model_name || "Model").slice(0, 80),
            created_at: String(it.created_at || ""),
            mime: String(it.mime || ""),
          });
        }
      } catch { /* entri rusak — lewati */ }
    }
    if (typeof res.setHeader === "function") res.setHeader("Cache-Control", "public, max-age=30");
    sendJson(res, 200, { ok: true, configured: true, drive: driveConfigured(), items });
  } catch (e) {
    console.error("[gallery] baca indeks galeri gagal:", e.message);
    sendJson(res, 200, { ok: true, configured: false, unavailable: true, items: [] });
  }
}

// ---------- POST: simpan satu hasil ke Drive ----------
// Unduh mengikuti redirect manual: SETIAP lompatan divalidasi ulang ke
// daftar host yang diizinkan, jadi redirect tidak bisa menyelundupkan
// unduhan dari host lain.
async function fetchAllowed(startUrl) {
  let current = startUrl;
  for (let hop = 0; hop <= 3; hop++) {
    if (!isAllowedResultUrl(current)) {
      throw Object.assign(new Error("URL hasil tidak diizinkan."), { status: 403, code: "forbidden" });
    }
    const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(55000) });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw Object.assign(new Error("Unduhan hasil gagal (redirect tanpa tujuan)."), { status: 502, code: "upstream_error" });
      current = new URL(loc, current).toString();
      continue;
    }
    if (!res.ok) throw Object.assign(new Error(`Unduhan hasil gagal (${res.status}).`), { status: 502, code: "upstream_error" });
    return res;
  }
  throw Object.assign(new Error("Unduhan hasil gagal (terlalu banyak redirect)."), { status: 502, code: "upstream_error" });
}

async function downloadCapped(res) {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw Object.assign(new Error("Hasil terlalu besar untuk disimpan otomatis."), { status: 413, code: "too_large" });
  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw Object.assign(new Error("Hasil terlalu besar untuk disimpan otomatis."), { status: 413, code: "too_large" });
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      try { await reader.cancel(); } catch { /* abaikan */ }
      throw Object.assign(new Error("Hasil terlalu besar untuk disimpan otomatis."), { status: 413, code: "too_large" });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

async function saveToGallery(req, res) {
  // Gerbang sesi situs — sama persis dengan guard bawaan (cabang GET
  // endpoint ini publik, jadi pemeriksaan dilakukan manual di sini).
  if (SITE_PASSWORD && !isAuthenticated(req)) return sendError(res, 401, "Perlu login dulu.", "auth_required");
  // Belum terhubung / store belum terpasang: fitur diam, bukan error.
  if (!driveConfigured() || !storeConfigured()) return sendJson(res, 200, { ok: true, configured: false });

  const input = await readJson(req);
  const runId = typeof input.run_id === "string" ? input.run_id.trim() : "";
  if (!/^[\w-]{1,100}$/.test(runId)) return sendError(res, 400, "run_id tidak valid.", "bad_request");
  const type = TYPES.includes(input.type) ? input.type : null;
  if (!type) return sendError(res, 400, "Jenis hasil tidak valid.", "bad_request");
  const modelName = cleanField(input.model_name, 80) || "Model";
  const resultUrl = typeof input.result_url === "string" ? input.result_url : "";
  if (!isAllowedResultUrl(resultUrl)) return sendError(res, 403, "URL hasil tidak diizinkan.", "forbidden");

  // Dedupe: klaim run ini SEKALI. Balasan null = sudah pernah disimpan.
  const claim = await storePipeline([["SET", `gallery:saved:${runId}`, "1", "NX"]], 5000);
  if (!claim || claim[0] == null) {
    return sendJson(res, 200, { ok: true, configured: true, saved: false, duplicate: true });
  }

  try {
    const dl = await fetchAllowed(resultUrl);
    const buffer = await downloadCapped(dl);
    const mime = (dl.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    let ext = EXT_BY_MIME[mime] || "";
    if (!ext) {
      const m = new URL(resultUrl).pathname.match(/\.([A-Za-z0-9]{1,5})$/);
      ext = m ? m[1].toLowerCase() : "bin";
    }
    const stamp = wibNowIso().replace(/[^0-9]/g, "").slice(0, 14);
    const filename = `rangersagasix-${type}-${runId}-${stamp}.${ext}`;
    const up = await uploadResult({ buffer, filename, mime });
    const entry = { fileId: up.id, type, model_name: modelName, created_at: wibNowIso(), mime };
    await storePipeline([
      ["LPUSH", "gallery:items", JSON.stringify(entry)],
      ["LTRIM", "gallery:items", "0", "199"],
    ], 5000);
    sendJson(res, 200, { ok: true, configured: true, saved: true, fileId: up.id });
  } catch (err) {
    // Gagal di tengah jalan: lepas klaim dedupe supaya pemanggilan ulang
    // (mis. pengguna membuka ulang halaman) masih bisa mencoba lagi.
    try { await storePipeline([["DEL", `gallery:saved:${runId}`]], 3000); } catch { /* abaikan */ }
    throw err;
  }
}

export default guard(async (req, res) => {
  if (req.method === "GET") return listGallery(req, res);
  if (req.method === "POST") return saveToGallery(req, res);
  return sendJson(res, 405, { ok: false, error: { message: "Metode tidak diizinkan.", code: "method_not_allowed" } });
}, { auth: false });
