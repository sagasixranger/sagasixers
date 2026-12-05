// POST /api/login — tukar username + password (env SITE_PASSWORD) dengan
// cookie sesi. Username tetap: rangersagasix.
import { guard, readJson, sendJson, sendError, SITE_PASSWORD, SITE_USERNAME, sessionCookieHeader } from "./_lib.js";

export default guard(async (req, res) => {
  if (req.method !== "POST") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  if (!SITE_PASSWORD) return sendJson(res, 200, { ok: true, authenticated: true });
  const body = await readJson(req).catch(() => ({}));
  if (body.username === SITE_USERNAME && body.password === SITE_PASSWORD) {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Set-Cookie": sessionCookieHeader() });
    return res.end(JSON.stringify({ ok: true }));
  }
  return sendError(res, 401, "Username atau password salah.", "auth_failed");
}, { auth: false });
