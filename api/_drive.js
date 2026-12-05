// RangerSagasix — simpan hasil generate ke Google Drive MILIK PENGGUNA
// sendiri (akun Google-nya, folder "RangerSagasix — Hasil Generate").
// Akses memakai OAuth2 akun pengguna dengan scope PALING SEMPIT:
//   https://www.googleapis.com/auth/drive.file
// (aplikasi hanya bisa melihat/menyentuh file & folder yang ia buat
// sendiri — bukan seluruh isi Drive pengguna).
//
// Kredensial dibaca dari env server (diisi SEKALI oleh pemilik situs):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
// Token TIDAK PERNAH dicatat ke log dan tidak pernah dikirim ke browser.
// Tanpa env lengkap: fitur nonaktif dengan anggun — situs, generate,
// dan statistik tetap jalan normal; Galeri menampilkan keadaan kosong.
//
// GOOGLE_TOKEN_URL & DRIVE_API_BASE adalah override KHUSUS TES lokal
// (menunjuk ke server mock) — nilai bawaan produksi selalu alamat
// Google resmi di bawah.
import { randomUUID } from "node:crypto";
import { storePipeline, storeConfigured } from "./_stats.js";

export const DRIVE_FOLDER_NAME = "RangerSagasix — Hasil Generate";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

const TOKEN_URL = () => process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const API_BASE = () => (process.env.DRIVE_API_BASE || "https://www.googleapis.com").replace(/\/+$/, "");

// Dibaca tiap panggilan (bukan saat modul dimuat) supaya selalu segar.
export function driveConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN || "";
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
}
export const driveConfigured = () => Boolean(driveConfig());

// ---------- Access token (cache di memori modul sampai hampir kedaluwarsa) ----------
let tokenCache = { token: "", exp: 0 };
export async function getAccessToken() {
  const cfg = driveConfig();
  if (!cfg) throw Object.assign(new Error("Drive belum terhubung di server."), { status: 503, code: "drive_not_configured" });
  if (tokenCache.token && Date.now() < tokenCache.exp - 60_000) return tokenCache.token;
  let res;
  try {
    res = await fetch(TOKEN_URL(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: cfg.refreshToken,
        grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw Object.assign(new Error(`Tidak bisa menghubungi layanan akun: ${e.message || "gangguan jaringan"}`), { status: 502, code: "network_error" });
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.access_token) {
    // Jangan catat isi balasan (bisa berisi petunjuk kredensial) — cukup status.
    console.error(`[drive] tukar refresh token gagal (${res.status})`);
    throw Object.assign(new Error("Kredensial Drive ditolak. Periksa GOOGLE_REFRESH_TOKEN di pengaturan environment."), { status: 502, code: "drive_auth_failed" });
  }
  tokenCache = { token: data.access_token, exp: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000 };
  return tokenCache.token;
}

// Tukar authorization code -> token (dipakai rute callback sekali pasang).
// Mengembalikan objek token apa adanya; PEMANGGIL bertanggung jawab
// menanganinya sebagai rahasia (tidak dilog, tidak disimpan di file).
export async function exchangeCodeForTokens({ code, redirectUri }) {
  const clientId = process.env.GOOGLE_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  if (!clientId || !clientSecret) throw Object.assign(new Error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET belum diatur di server."), { status: 503, code: "drive_not_configured" });
  const res = await fetch(TOKEN_URL(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.access_token) {
    console.error(`[drive] tukar kode otorisasi gagal (${res.status})`);
    throw Object.assign(new Error("Kode otorisasi ditolak. Ulangi proses hubungkan dari awal."), { status: 502, code: "drive_auth_failed" });
  }
  return data;
}

async function driveFetch(path, { method = "GET", accessToken, body, headers = {}, rawBody = null, contentType = null } = {}) {
  const h = { Authorization: `Bearer ${accessToken}`, ...headers };
  let payload = rawBody;
  if (payload == null && body != null) {
    payload = JSON.stringify(body);
    h["Content-Type"] = "application/json";
  }
  if (contentType) h["Content-Type"] = contentType;
  let res;
  try {
    res = await fetch(`${API_BASE()}${path}`, { method, headers: h, body: payload ?? undefined, signal: AbortSignal.timeout(55000) });
  } catch (e) {
    throw Object.assign(new Error(`Tidak bisa menghubungi Drive: ${e.message || "gangguan jaringan"}`), { status: 502, code: "network_error" });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    console.error(`[drive] ${method} ${path.split("?")[0]} -> ${res.status}`);
    throw Object.assign(new Error(`Drive membalas ${res.status}.`), { status: 502, code: "drive_error" });
  }
  return data;
}

// ---------- Folder tujuan ----------
// ID folder disimpan di store milik situs (kunci gallery:config) supaya
// selamat dari cold start antar-instance serverless; kalau store tidak
// ada, folder tetap dicari/dibuat tiap kali (tetap benar, hanya lebih
// lambat) — folder tidak akan dobel karena pencarian memakai nama persis.
const FOLDER_CACHE_KEY = "gallery:config";
let folderIdMem = "";

export async function findOrCreateFolder(accessToken) {
  if (folderIdMem) return folderIdMem;
  if (storeConfigured()) {
    try {
      const r = await storePipeline([["HGET", FOLDER_CACHE_KEY, "folder_id"]], 3000);
      if (r && r[0]) { folderIdMem = String(r[0]); return folderIdMem; }
    } catch { /* store bermasalah — lanjut cari manual */ }
  }
  const q = `name = '${DRIVE_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const list = await driveFetch(`/drive/v3/files?${new URLSearchParams({ q, fields: "files(id,name)", pageSize: "1" })}`, { accessToken });
  let id = list?.files?.[0]?.id || "";
  if (!id) {
    const created = await driveFetch("/drive/v3/files?fields=id", {
      method: "POST",
      accessToken,
      body: { name: DRIVE_FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" },
    });
    id = created?.id || "";
  }
  if (!id) throw Object.assign(new Error("Gagal menyiapkan folder Drive."), { status: 502, code: "drive_error" });
  folderIdMem = id;
  if (storeConfigured()) {
    try { await storePipeline([["HSET", FOLDER_CACHE_KEY, "folder_id", id]], 3000); } catch { /* cache gagal — abaikan */ }
  }
  return id;
}

// ---------- Unggah satu hasil + jadikan bisa dibaca publik ----------
// Galeri situs bersifat publik, jadi file hasil diberi izin baca
// "siapa pun yang punya tautan" — tanpa itu thumbnail Galeri tidak
// akan tampil untuk pengunjung. Kegagalan izin tidak menggagalkan
// unggahan (file tetap tersimpan di Drive pemilik).
export async function uploadResult({ buffer, filename, mime, folderId }) {
  const accessToken = await getAccessToken();
  const folder = folderId || (await findOrCreateFolder(accessToken));
  const boundary = `rangersagasix-${randomUUID()}`;
  const meta = JSON.stringify({ name: filename, parents: [folder] });
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
    `--${boundary}\r\nContent-Type: ${mime || "application/octet-stream"}\r\n\r\n`,
    "utf8"
  );
  const tail = Buffer.from(`\r\n--${boundary}--`, "utf8");
  const payload = Buffer.concat([head, buffer, tail]);
  const data = await driveFetch("/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType", {
    method: "POST",
    accessToken,
    rawBody: payload,
    contentType: `multipart/related; boundary=${boundary}`,
  });
  if (!data?.id) throw Object.assign(new Error("Drive tidak mengembalikan ID file."), { status: 502, code: "drive_error" });
  let shared = false;
  try {
    await driveFetch(`/drive/v3/files/${encodeURIComponent(data.id)}/permissions`, {
      method: "POST",
      accessToken,
      body: { role: "reader", type: "anyone" },
    });
    shared = true;
  } catch (e) {
    console.error("[drive] atur izin baca publik gagal (file tetap tersimpan):", e.message);
  }
  return { id: data.id, shared };
}
