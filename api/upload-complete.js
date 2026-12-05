// POST /api/upload-complete — selesaikan unggahan signed-url.
// Body: { asset_id } -> { ok, asset_id, url, status }
import { guard, readJson, sendJson, sendError, completeUpload } from "./_lib.js";

export default guard(async (req, res) => {
  if (req.method !== "POST") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  const { asset_id } = await readJson(req);
  if (!asset_id) return sendError(res, 400, "asset_id wajib ada.", "bad_request");
  const done = await completeUpload(asset_id);
  sendJson(res, 200, {
    ok: true,
    asset_id,
    url: done.url || done.asset?.url || null,
    status: done.status || done.asset?.status || "ready",
  });
});
