// POST /api/upload — jalur cadangan: file dikirim sebagai base64 lewat
// server ini. Efektif untuk file kecil (batas body serverless ±4,5MB).
// File besar pakai /api/upload-init + /api/upload-complete.
// Body: { name, content_type, data_base64 } -> { ok, asset_id, url, status }
import { guard, readJson, sendJson, sendError, uploadAssetServer, ALLOWED_UPLOAD_TYPES } from "./_lib.js";

export default guard(async (req, res) => {
  if (req.method !== "POST") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  const { name, content_type, data_base64 } = await readJson(req);
  if (!name || !data_base64) return sendError(res, 400, "name dan data_base64 wajib ada.", "bad_request");
  const ct = content_type || "image/png";
  if (!ALLOWED_UPLOAD_TYPES.includes(ct)) return sendError(res, 400, `Tipe file tidak didukung: ${ct}`, "bad_request");
  const buffer = Buffer.from(data_base64, "base64");
  if (!buffer.length) return sendError(res, 400, "File kosong.", "bad_request");
  if (buffer.length > 50 * 1024 * 1024) return sendError(res, 413, "File melebihi batas 50MB.", "too_large");
  const asset = await uploadAssetServer({ name, contentType: ct, buffer });
  sendJson(res, 200, {
    ok: true,
    asset_id: asset.asset_id || asset.asset?.asset_id || null,
    url: asset.url || asset.asset?.url || asset.file_url || null,
    status: asset.status || asset.asset?.status || "ready",
  });
});
