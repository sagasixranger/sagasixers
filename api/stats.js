// GET /api/stats — publik (seperti /api/config): agregat statistik
// generate dari store milik situs sendiri. Hanya berisi angka rekap,
// tidak ada data sensitif. Bila store belum dipasang, membalas
// { configured: false } supaya halaman Statistik menampilkan keadaan
// "belum tersedia" tanpa error.
import { guard, sendJson } from "./_lib.js";
import { statsConfigured, readStats } from "./_stats.js";

export default guard(async (req, res) => {
  if (req.method !== "GET") {
    return sendJson(res, 405, { ok: false, error: { message: "Metode tidak diizinkan.", code: "method_not_allowed" } });
  }
  if (!statsConfigured()) return sendJson(res, 200, { ok: true, configured: false });
  try {
    const data = await readStats();
    if (typeof res.setHeader === "function") res.setHeader("Cache-Control", "public, max-age=60");
    sendJson(res, 200, { ok: true, configured: true, ...data });
  } catch (e) {
    // Store sedang tidak terjangkau — halaman menampilkan keadaan netral,
    // bukan error. Detail cukup di log server.
    console.error("[stats] baca statistik gagal:", e.message);
    sendJson(res, 200, { ok: true, configured: false, unavailable: true });
  }
}, { auth: false });
