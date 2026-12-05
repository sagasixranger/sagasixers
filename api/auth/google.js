// GET /api/auth/google — langkah sekali-pasang: arahkan PEMILIK situs ke
// layar izin Google untuk menghubungkan Drive-nya ke situs ini.
// Rute ini di balik gerbang password situs (guard bawaan): hanya pemilik
// yang sudah login yang bisa memulainya — pengunjung biasa menerima 401.
import { guard, sendError, requestOrigin } from "../_lib.js";
import { DRIVE_SCOPE } from "../_drive.js";

export default guard(async (req, res) => {
  if (req.method !== "GET") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  if (!clientId) {
    return sendError(res, 503, "GOOGLE_CLIENT_ID belum diatur di server. Isi dulu di pengaturan environment, lalu redeploy.", "drive_not_configured");
  }
  const redirectUri = `${requestOrigin(req)}/api/auth/google/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: DRIVE_SCOPE,
    access_type: "offline",
    prompt: "consent",
  });
  res.writeHead(302, { Location: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
  res.end();
});
