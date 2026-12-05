// GET /api/config — publik: frontend perlu tahu status kunci & konfigurasi
// SEBELUM login, tanpa memicu popup Basic Auth browser.
import { guard, sendJson, configured, ENV_WORKSPACE, SITE_PASSWORD, isAuthenticated } from "./_lib.js";

export default guard(async (req, res) => {
  sendJson(res, 200, {
    ok: true,
    configured,
    workspace_configured: Boolean(ENV_WORKSPACE),
    locked: Boolean(SITE_PASSWORD),
    authenticated: isAuthenticated(req),
  });
}, { auth: false });
