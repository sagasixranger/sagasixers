// GET /api/download?url=<url hasil> — proxy unduhan hasil generate
// (menyimpan file dengan nama rapi). Hanya host penyimpanan hasil yang
// diizinkan, bukan proxy terbuka.
import { guard, sendError, isAllowedResultUrl } from "./_lib.js";

export default guard(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const target = u.searchParams.get("url") || "";
  try { new URL(target); } catch { return sendError(res, 400, "URL tidak valid.", "bad_request"); }
  if (!isAllowedResultUrl(target)) return sendError(res, 403, "URL unduhan tidak diizinkan.", "forbidden");
  let upstreamRes;
  try {
    upstreamRes = await fetch(target);
  } catch {
    return sendError(res, 502, "Unduhan gagal: gangguan jaringan.", "network_error");
  }
  if (!upstreamRes.ok) return sendError(res, 502, `Unduhan gagal (${upstreamRes.status}).`, "upstream_error");
  const ct = upstreamRes.headers.get("content-type") || "application/octet-stream";
  const ext = ct.includes("png") ? "png" : ct.includes("webp") ? "webp" : ct.includes("jpeg") || ct.includes("jpg") ? "jpg"
    : ct.includes("mp4") ? "mp4" : ct.includes("webm") ? "webm" : ct.includes("quicktime") ? "mov"
    : ct.includes("svg") ? "svg" : "bin";
  const buf = Buffer.from(await upstreamRes.arrayBuffer());
  res.writeHead(200, {
    "Content-Type": ct,
    "Content-Disposition": `attachment; filename="rangersagasix-hasil-${Date.now()}.${ext}"`,
    "Content-Length": buf.length,
  });
  res.end(buf);
});
