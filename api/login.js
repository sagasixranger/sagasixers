// /api/login — SATU fungsi serverless untuk sesi (batas plan Hobby
// Vercel: maks 12 fungsi per deployment):
//   POST /api/login             tukar username + password (env
//                               SITE_PASSWORD) dengan cookie sesi.
//                               Username tetap: rangersagasix.
//   POST /api/logout            hapus cookie sesi — URL lama ini
//                               DIPERTAHANKAN lewat rewrite transparan
//                               di vercel.json:
//                               /api/logout -> /api/login?mode=logout
//                               handler bercabang pada parameter "mode".
import { guard, readJson, sendJson, sendError, SITE_PASSWORD, SITE_USERNAME, sessionCookieHeader, clearCookieHeader } from "./_lib.js";

export default guard(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  const mode = u.searchParams.get("mode") || (req.query && req.query.mode) || "";
  if (mode === "logout") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Set-Cookie": clearCookieHeader() });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (req.method !== "POST") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  if (!SITE_PASSWORD) return sendJson(res, 200, { ok: true, authenticated: true });
  const body = await readJson(req).catch(() => ({}));
  if (body.username === SITE_USERNAME && body.password === SITE_PASSWORD) {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Set-Cookie": sessionCookieHeader() });
    return res.end(JSON.stringify({ ok: true }));
  }
  return sendError(res, 401, "Username atau password salah.", "auth_failed");
}, { auth: false });
