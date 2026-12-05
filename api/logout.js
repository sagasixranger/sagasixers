// POST /api/logout — hapus cookie sesi.
import { guard, clearCookieHeader } from "./_lib.js";

export default guard(async (req, res) => {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Set-Cookie": clearCookieHeader() });
  res.end(JSON.stringify({ ok: true }));
}, { auth: false });
