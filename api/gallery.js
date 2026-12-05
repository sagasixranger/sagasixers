// GET /api/gallery — publik (seperti /api/config & /api/stats): daftar
// hasil generate asli yang sudah tersimpan ke Drive pemilik situs,
// dibaca dari indeks di store milik situs (bukan dari Drive langsung).
// Item terbaru di depan. Tanpa store / Drive belum terhubung ->
// { configured: false, items: [] } dan halaman Galeri menampilkan
// keadaan kosong yang netral.
import { guard, sendJson } from "./_lib.js";
import { storePipeline, storeConfigured } from "./_stats.js";
import { driveConfigured } from "./_drive.js";

const LIMIT = 60;

export default guard(async (req, res) => {
  if (req.method !== "GET") {
    return sendJson(res, 405, { ok: false, error: { message: "Metode tidak diizinkan.", code: "method_not_allowed" } });
  }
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
            type: ["image", "video", "motion"].includes(it.type) ? it.type : "image",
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
}, { auth: false });
