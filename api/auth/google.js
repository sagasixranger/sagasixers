// /api/auth/google — hubungkan Drive pemilik situs (sekali pasang).
// Dua langkah tinggal di SATU fungsi serverless (batas plan Hobby
// Vercel: maks 12 fungsi per deployment):
//   GET /api/auth/google            -> arahkan pemilik ke layar izin Google
//   GET /api/auth/google/callback   -> Google mengembalikan pemilik ke sini
//                                      membawa authorization code
// URL /callback DIPERTAHANKAN persis seperti yang didaftarkan di Google
// Cloud Console — vercel.json memasang rewrite transparan
//   /api/auth/google/callback -> /api/auth/google?cb=1
// jadi handler bercabang pada parameter "cb": ada -> logika callback,
// tidak ada -> redirect izin. Browser & Google tidak melihat bedanya.
// Kedua cabang di balik gerbang password situs (guard bawaan): hanya
// pemilik yang sudah login yang bisa memakai rute ini.
import { guard, sendError, requestOrigin, SITE_PASSWORD } from "../_lib.js";
import { DRIVE_SCOPE, exchangeCodeForTokens } from "../_drive.js";

const CALLBACK_PATH = "/api/auth/google/callback";

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function page(res, title, inner) {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
  });
  res.end(`<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${esc(title)} — RangerSagasix</title>
<style>
  body { font-family: system-ui, sans-serif; background: #dcefff; color: #123a63; margin: 0; padding: 2rem 1rem; }
  .card { max-width: 40rem; margin: 0 auto; background: rgba(255,255,255,.72); border-radius: 24px; padding: 1.8rem; box-shadow: 0 24px 48px -20px rgba(10,60,120,.45); }
  h1 { font-size: 1.4rem; margin: 0 0 .8rem; }
  p, li { line-height: 1.6; }
  textarea { width: 100%; box-sizing: border-box; border-radius: 12px; padding: .8rem; font-family: ui-monospace, monospace; font-size: .85rem; background: rgba(255,255,255,.85); color: #123a63; }
  code { background: rgba(18,52,92,.12); padding: .1rem .35rem; border-radius: 6px; }
  .warn { font-weight: 600; }
</style></head>
<body><main class="card">${inner}</main></body></html>`);
}

// Langkah 1: redirect ke layar izin Google.
function startConsent(req, res) {
  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  if (!clientId) {
    return sendError(res, 503, "GOOGLE_CLIENT_ID belum diatur di server. Isi dulu di pengaturan environment, lalu redeploy.", "drive_not_configured");
  }
  const redirectUri = `${requestOrigin(req)}${CALLBACK_PATH}`;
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
}

// Langkah 2 (cb=1): tukar code menjadi token; tampilkan REFRESH TOKEN
// satu kali supaya pemilik menyalinnya ke environment Vercel
// (GOOGLE_REFRESH_TOKEN) lalu redeploy. Token tidak pernah dicatat ke
// log server, tidak disimpan di file, halaman no-store + noindex.
async function finishCallback(req, res, u) {
  const code = u.searchParams.get("code") || (req.query && req.query.code) || "";
  const oauthError = u.searchParams.get("error") || "";
  if (oauthError || !code) {
    return page(res, "Koneksi Drive batal", `
      <h1>Koneksi Drive belum selesai</h1>
      <p>Google tidak memberikan kode otorisasi${oauthError ? ` (${esc(oauthError)})` : ""}. Tidak ada yang berubah di situs ini.</p>
      <p>Ulangi dari awal: buka <code>/api/auth/google</code> selagi login ke situs, lalu klik <b>Allow</b> di layar Google.</p>`);
  }
  const redirectUri = `${requestOrigin(req)}${CALLBACK_PATH}`;
  const tokens = await exchangeCodeForTokens({ code: String(code), redirectUri });
  if (!tokens.refresh_token) {
    return page(res, "Token tidak diterbitkan", `
      <h1>Google tidak menerbitkan refresh token</h1>
      <p>Ini bisa terjadi bila izin untuk aplikasi ini sudah pernah diberikan sebelumnya. Buka <code>myaccount.google.com/permissions</code>, cabut akses aplikasi RangerSagasix, lalu ulangi dari <code>/api/auth/google</code>.</p>`);
  }
  // Token ditampilkan SATU KALI di halaman privat ini — tidak dilog.
  return page(res, "Drive terhubung — simpan token ini", `
    <h1>Drive terhubung 🎉</h1>
    <p>Satu langkah terakhir: salin refresh token di bawah ini ke dashboard Vercel — project RangerSagasix → Settings → Environment Variables — sebagai variabel <code>GOOGLE_REFRESH_TOKEN</code> (Production), lalu <b>Redeploy</b>.</p>
    <textarea readonly rows="4" onclick="this.select()">${esc(tokens.refresh_token)}</textarea>
    <p class="warn">Perlakukan token ini seperti password: jangan dibagikan, jangan ditempel di chat atau GitHub. Halaman ini tidak menyimpan salinannya — kalau hilang, cukup ulangi proses hubungkan dari awal.</p>
    ${SITE_PASSWORD ? "" : "<p>Catatan: situs ini sedang tidak dikunci password — halaman ini bisa dibuka siapa pun yang tahu alamatnya selagi proses ini berjalan. Sangat disarankan mengisi SITE_PASSWORD.</p>"}`);
}

export default guard(async (req, res) => {
  if (req.method !== "GET") return sendError(res, 405, "Metode tidak diizinkan.", "method_not_allowed");
  const u = new URL(req.url, "http://localhost");
  const isCallback = u.searchParams.has("cb") || (req.query && req.query.cb != null);
  if (isCallback) return finishCallback(req, res, u);
  return startConsent(req, res);
});
