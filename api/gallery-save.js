// POST /api/gallery-save — simpan SATU hasil generate ke Drive pemilik
// situs + catat ke indeks Galeri. Dipanggil frontend sekali saat sebuah
// run selesai (fire-and-forget dari sisi pengguna).
// Body: { run_id, type: "image"|"video"|"motion", model_name, result_url }
//
// Pengaman berlapis supaya endpoint ini TIDAK jadi proxy unggah terbuka:
//  - di balik sesi situs (gerbang password guard, bila SITE_PASSWORD diisi)
//  - result_url wajib lolos daftar host hasil yang sama dengan /api/download
//  - dedupe per run_id di store situs (SET NX): panggilan ulang / dobel
//    untuk run yang sama adalah no-op, tidak pernah menggandakan file
//  - ukuran unduhan dibatasi (MAX_BYTES) dan dihitung sambil mengalir
// Drive belum terhubung (env Google kosong) -> { configured: false },
// frontend diam saja, generate & statistik tidak terpengaruh sama sekali.
import { guard, readJson, sendJson, sendError, isAllowedResultUrl } from "./_lib.js";
import { driveConfigured, uploadResult } from "./_drive.js";
import { storePipeline, storeConfigured, wibNowIso } from "./_stats.js";

const TYPES = ["image", "video", "motion"];
const MAX_BYTES = 200 * 1024 * 1024; // batas keras unduhan hasil
const EXT_BY_MIME = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/avif": "avif", "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

const cleanField = (s, max) => String(s == null ? "" : s)
  .replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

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

export default guard(async (req, res) => {
  if (req.method !== "POST") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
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
});
