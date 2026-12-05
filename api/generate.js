// POST /api/generate — mulai satu generate beneran.
// Body: { type: "image"|"video", prompt, model: "<model_id persis dari katalog>", params: {...} }
// Balik: { ok: true, run_id, status } — pantau lewat GET /api/runs/<run_id>.
import { guard, readJson, sendJson, sendError, upstream, getWorkspaceId, getProjectId, randomUUID, runIdOf } from "./_lib.js";

export default guard(async (req, res) => {
  if (req.method !== "POST") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  const input = await readJson(req);
  if (!input.prompt || typeof input.prompt !== "string" || !input.prompt.trim()) {
    return sendError(res, 400, "Prompt wajib diisi.", "bad_request");
  }
  if (!input.model || typeof input.model !== "string") {
    return sendError(res, 400, "Model wajib dipilih.", "bad_request");
  }
  const type = ["image", "video"].includes(input.type) ? input.type : "image";
  const workspace_id = await getWorkspaceId();
  const project_id = await getProjectId();
  const data = await upstream("/generate", {
    method: "POST",
    body: {
      type,
      prompt: input.prompt,
      workspace_id,
      project_id,
      model: input.model,
      params: input.params && typeof input.params === "object" ? input.params : {},
    },
    headers: { "Idempotency-Key": randomUUID() },
  });
  const run_id = runIdOf(data);
  if (!run_id) return sendError(res, 502, "Generate dimulai tapi ID proses tidak diterima. Coba lagi.", "upstream_error");
  sendJson(res, 201, { ok: true, run_id, status: String(data.status || "queued").toLowerCase() });
});
