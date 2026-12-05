// POST /api/generate — mulai satu generate beneran.
// Body: { type: "image"|"video", prompt, model: "<model_id persis dari katalog>", params: {...} }
// Field tambahan untuk statistik (opsional): kind: "image"|"video"|"motion"
// (motion berjalan sebagai type "video" ke layanan, tapi dicatat sebagai
// motion), model_name: nama tampilan model, vid: id pengunjung anonim.
// Balik: { ok: true, run_id, status } — pantau lewat GET /api/runs/<run_id>.
import { guard, readJson, sendJson, sendError, upstream, getWorkspaceId, getProjectId, randomUUID, runIdOf } from "./_lib.js";
import { recordGenerate } from "./_stats.js";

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
  // Generate RESMI tercipta di titik ini — catat SEKALI ke statistik milik
  // situs (store terpisah dari API key, jadi tidak pernah ikut reset saat
  // key diganti). recordGenerate tidak pernah melempar error dan dibatasi
  // timeout pendek: statistik yang gagal tidak mengganggu generate.
  const statsType = ["image", "video", "motion"].includes(input.kind) ? input.kind : type;
  const cookieVid = (req.headers.cookie || "").split(";").map((s) => s.trim()).find((s) => s.startsWith("rs_vid="));
  await recordGenerate({
    type: statsType,
    modelName: typeof input.model_name === "string" ? input.model_name : "",
    modelId: input.model,
    visitorId: (typeof input.vid === "string" && input.vid) || (cookieVid ? cookieVid.slice("rs_vid=".length) : ""),
  });
  sendJson(res, 201, { ok: true, run_id, status: String(data.status || "queued").toLowerCase() });
});
