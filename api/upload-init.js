// POST /api/upload-init — pesan slot unggah langsung browser -> storage.
// File TIDAK melewati server ini (lolos batas body serverless).
// Body: { name, content_type } -> { ok, asset_id, url, upload }
import { guard, readJson, sendJson, sendError, reserveUpload, ALLOWED_UPLOAD_TYPES } from "./_lib.js";

export default guard(async (req, res) => {
  if (req.method !== "POST") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  const { name, content_type } = await readJson(req);
  if (!name) return sendError(res, 400, "name wajib ada.", "bad_request");
  const ct = content_type || "image/png";
  if (!ALLOWED_UPLOAD_TYPES.includes(ct)) return sendError(res, 400, `Tipe file tidak didukung: ${ct}`, "bad_request");
  const reserve = await reserveUpload({ name, contentType: ct });
  sendJson(res, 200, { ok: true, asset_id: reserve.asset_id, url: reserve.url || null, upload: reserve.upload });
});
