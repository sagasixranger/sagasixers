// GET /api/runs/<id> — status satu proses generate.
// Balik: { ok: true, status: queued|running|completed|failed, outputs: [{url, type}], error }
import { guard, sendJson, sendError, upstream, normalizeRun } from "../_lib.js";

export default guard(async (req, res) => {
  const fromPath = String(req.url || "").match(/\/api\/runs\/([\w-]+)/);
  const id = (req.query && req.query.id) || (fromPath && fromPath[1]) || "";
  if (!id) return sendError(res, 400, "ID proses tidak ada.", "bad_request");
  const data = await upstream(`/runs/${encodeURIComponent(id)}`);
  sendJson(res, 200, { ok: true, ...normalizeRun(data) });
});
