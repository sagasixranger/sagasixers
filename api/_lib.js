// RangerSagasix — pustaka bersama untuk semua fungsi serverless di api/.
// API key HANYA tinggal di server (env FLORA_API_KEY), tidak pernah
// dikirim ke browser, tidak pernah dicatat ke log.
// Nama layanan upstream TIDAK BOLEH muncul di teks yang dilihat pengguna
// (UI / pesan error) — semua pesan keluar melewati cleanMsg().
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// Di Vercel filesystem project read-only; cache project cukup di /tmp.
const DATA_DIR = process.env.VERCEL ? "/tmp/rangersagasix-data" : join(ROOT, "data");

const UPSTREAM_BASE = "https://app.flora.ai/api/v1";
export const PROJECT_NAME = "RangerSagasix";
export const SITE_USERNAME = "rangersagasix";
const SESSION_COOKIE = "rangersagasix_session";

export const API_KEY = process.env.FLORA_API_KEY || "";
export const ENV_WORKSPACE = process.env.FLORA_WORKSPACE_ID || "";
export const ENV_PROJECT = process.env.FLORA_PROJECT_ID || "";
export const SITE_PASSWORD = process.env.SITE_PASSWORD || "";
export const configured = Boolean(API_KEY);

// ---------- Util respons / body ----------
export function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

export function sendError(res, status, message, code = "server_error") {
  sendJson(res, status, { ok: false, error: { message: cleanMsg(message), code } });
}

// Pesan yang sampai ke pengguna tidak boleh menyebut nama layanan upstream.
// Nama variabel environment FLORA_API_KEY sengaja TIDAK diubah — itu nama
// resmi yang harus dipakai pengguna saat memasang key di dashboard.
export function cleanMsg(s) {
  return String(s == null ? "" : s)
    .replace(/flora\.ai/gi, "layanan")
    .replace(/flora(?![\w])/gi, "layanan");
}

async function readRawBody(req, limitBytes = 60 * 1024 * 1024) {
  // Di Vercel body JSON kadang sudah diparse ke req.body — pakai itu dulu.
  if (req.body != null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return Buffer.from(req.body);
    return Buffer.from(JSON.stringify(req.body));
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw Object.assign(new Error("Body terlalu besar"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req) {
  if (req.body != null && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  const buf = await readRawBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString("utf8")); }
  catch { throw Object.assign(new Error("JSON tidak valid"), { status: 400 }); }
}

// ---------- Klien API upstream ----------
export async function upstream(path, { method = "GET", body, headers = {}, rawBody = null, contentType = null } = {}) {
  if (!configured) throw Object.assign(new Error("API key belum diatur di server. Isi FLORA_API_KEY di pengaturan environment lalu redeploy."), { status: 503, code: "not_configured" });
  const h = { Authorization: `Bearer ${API_KEY}`, ...headers };
  let payload = rawBody;
  if (payload == null && body != null) {
    payload = JSON.stringify(body);
    h["Content-Type"] = "application/json";
  }
  if (contentType) h["Content-Type"] = contentType;
  let res;
  try {
    res = await fetch(`${UPSTREAM_BASE}${path}`, { method, headers: h, body: payload ?? undefined });
  } catch (e) {
    throw Object.assign(new Error(`Tidak bisa menghubungi server generate: ${e.message || "gangguan jaringan"}`), { status: 502, code: "network_error" });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const snippet = !data?.error?.message && !data?.message && text
      ? text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)
      : "";
    const msg = data?.error?.message || data?.message || (snippet ? `Server API membalas ${res.status} (bukan JSON): ${snippet}` : `API error ${res.status}`);
    console.error(`[api] ${method} ${path} -> ${res.status}`);
    throw Object.assign(new Error(cleanMsg(msg)), { status: res.status, code: data?.error?.code || data?.code || "upstream_error" });
  }
  return data;
}

// ---------- Workspace & project ----------
let cachedWorkspaceId = ENV_WORKSPACE || null;
export async function getWorkspaceId() {
  if (cachedWorkspaceId) return cachedWorkspaceId;
  const data = await upstream("/workspaces");
  const list = data?.workspaces || data?.data || [];
  if (!list.length) throw Object.assign(new Error("API key tidak menjangkau workspace mana pun."), { status: 502 });
  cachedWorkspaceId = list[0].workspace_id || list[0].id;
  return cachedWorkspaceId;
}

let cachedProjectId = ENV_PROJECT || null;
export async function getProjectId() {
  if (cachedProjectId) return cachedProjectId;
  const ws = await getWorkspaceId();
  const cacheFile = join(DATA_DIR, "project.json");
  if (existsSync(cacheFile)) {
    try {
      const saved = JSON.parse(await readFile(cacheFile, "utf8"));
      if (saved.workspace_id === ws && saved.project_id) { cachedProjectId = saved.project_id; return cachedProjectId; }
    } catch { /* abaikan cache rusak */ }
  }
  const found = await upstream(`/projects?workspace_id=${encodeURIComponent(ws)}&query=${encodeURIComponent(PROJECT_NAME)}&limit=10`);
  const hit = (found?.projects || []).find((p) => p.name === PROJECT_NAME);
  if (hit) cachedProjectId = hit.project_id;
  else {
    const created = await upstream("/projects", { method: "POST", body: { workspace_id: ws, name: PROJECT_NAME } });
    cachedProjectId = created.project_id || created.project?.project_id;
  }
  if (!cachedProjectId) throw Object.assign(new Error("Gagal menyiapkan project."), { status: 502 });
  try { // cache bersifat opsional — gagal tulis (serverless) tidak boleh menggagalkan generate
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(cacheFile, JSON.stringify({ workspace_id: ws, project_id: cachedProjectId }, null, 2));
  } catch { /* abaikan */ }
  return cachedProjectId;
}

// ---------- Upload aset ----------
// File <= 4MB: multipart langsung. Lebih besar: signed-url
// (reserve -> unggah ke storage -> complete).
export async function uploadAssetServer({ name, contentType, buffer }) {
  const ws = await getWorkspaceId();
  if (buffer.length <= 4 * 1024 * 1024) {
    const form = new FormData();
    form.append("workspace_id", ws);
    form.append("file", new Blob([buffer], { type: contentType }), name);
    let res;
    try {
      res = await fetch(`${UPSTREAM_BASE}/assets`, { method: "POST", headers: { Authorization: `Bearer ${API_KEY}` }, body: form });
    } catch (e) {
      throw Object.assign(new Error(`Unggah gagal: ${e.message || "gangguan jaringan"}`), { status: 502, code: "network_error" });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(cleanMsg(data?.error?.message || data?.message || `Upload gagal (${res.status})`)), { status: res.status, code: data?.error?.code || "upstream_error" });
    return data;
  }
  const reserve = await reserveUpload({ name, contentType });
  const up = reserve.upload;
  if ((up.method || "POST").toUpperCase() === "PUT") {
    const r = await fetch(up.url, { method: "PUT", headers: up.headers || { "Content-Type": contentType }, body: buffer });
    if (!r.ok) throw Object.assign(new Error(`Signed upload gagal (${r.status})`), { status: 502 });
  } else {
    const form = new FormData();
    for (const [k, v] of Object.entries(up.form_fields || {})) form.append(k, v);
    form.append(up.file_field || "file", new Blob([buffer], { type: contentType }), name);
    const r = await fetch(up.url, { method: up.method || "POST", body: form });
    if (!r.ok) throw Object.assign(new Error(`Signed upload gagal (${r.status})`), { status: 502 });
  }
  return completeUpload(reserve.asset_id);
}

// Pesan slot unggah langsung browser -> storage (file TIDAK melewati
// server ini, jadi lolos dari batas body fungsi serverless).
export async function reserveUpload({ name, contentType }) {
  const ws = await getWorkspaceId();
  const reserve = await upstream("/assets", { method: "POST", body: { source: "signed-url", workspace_id: ws, file_name: name, content_type: contentType } });
  if (!reserve.upload?.url) throw Object.assign(new Error("Server tidak mengembalikan instruksi unggah."), { status: 502 });
  return reserve;
}

export async function completeUpload(assetId) {
  return upstream(`/assets/${encodeURIComponent(assetId)}/complete`, { method: "POST" });
}

// Host penyimpanan hasil generate yang diizinkan untuk diunduh server
// (dipakai /api/download DAN simpan galeri POST /api/gallery — satu daftar,
// supaya tidak ada proxy unduhan terbuka).
export const RESULT_HOST_SUFFIXES = ["storage.googleapis.com", "amazonaws.com", "flora.ai"];
export function isAllowedResultUrl(raw) {
  try {
    const parsed = new URL(String(raw || ""));
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:" && RESULT_HOST_SUFFIXES.some((s) => host === s || host.endsWith("." + s));
  } catch { return false; }
}

export const ALLOWED_UPLOAD_TYPES = [
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/heic", "image/heif",
  "video/mp4", "video/webm", "video/quicktime",
  "audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/ogg", "audio/webm", "audio/aac",
];

// ---------- Normalisasi run ----------
export function normalizeRun(data) {
  if (!data || typeof data !== "object") return { status: "unknown", outputs: [] };
  const rawOutputs = data.outputs || data.result?.outputs || [];
  const outputs = [];
  for (const o of rawOutputs) {
    if (!o) continue;
    if (typeof o === "string") { outputs.push({ url: o }); continue; }
    if (o.url || o.text) outputs.push({ type: o.type || null, url: o.url || null, text: o.text || null });
  }
  let status = String(data.status || "running").toLowerCase();
  if (["succeeded", "success", "done", "completed"].includes(status)) status = "completed";
  else if (["error", "failed", "failure", "canceled", "cancelled"].includes(status)) status = "failed";
  else if (["queued", "pending", "created"].includes(status)) status = "queued";
  else status = "running";
  return {
    status,
    outputs,
    error: data.error_message || data.error?.message ? cleanMsg(data.error_message || data.error?.message) : null,
  };
}

export function runIdOf(data) {
  return data?.run_id || data?.id || data?.generation_id || data?.run?.id || null;
}

export { randomUUID };

// ---------- Gerbang password (pola AIKOE: cookie sesi HMAC) ----------
// Token sesi stateless (HMAC memakai SITE_PASSWORD sebagai kunci) supaya
// tetap valid di semua instance serverless — tidak ada state di memori.
// Basic Auth tetap diterima untuk klien API/curl.
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
export function makeSessionToken() {
  const exp = Date.now() + 7 * 24 * 3600 * 1000; // 7 hari
  const sig = createHmac("sha256", SITE_PASSWORD).update(`rangersagasix-session:${exp}`).digest("hex");
  return `${exp}.${sig}`;
}
function validSessionToken(tok) {
  try {
    const [expStr, sig] = String(tok || "").split(".");
    const exp = Number(expStr);
    if (!exp || exp <= Date.now() || !sig) return false;
    const expect = createHmac("sha256", SITE_PASSWORD).update(`rangersagasix-session:${exp}`).digest("hex");
    if (sig.length !== expect.length) return false;
    return timingSafeEqual(Buffer.from(sig), Buffer.from(expect));
  } catch { return false; }
}
export function isAuthenticated(req) {
  if (!SITE_PASSWORD) return true;
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Basic ") && Buffer.from(auth.slice(6), "base64").toString() === `${SITE_USERNAME}:${SITE_PASSWORD}`) return true;
  return validSessionToken(parseCookies(req)[SESSION_COOKIE]);
}
export function sessionCookieHeader() {
  return `${SESSION_COOKIE}=${makeSessionToken()}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800`;
}
export function clearCookieHeader() {
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

// Origin publik request ini (untuk menyusun redirect URI OAuth) —
// di belakang proxy Vercel, host/proto asli ada di header x-forwarded-*.
export function requestOrigin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  const firstHost = String(host).split(",")[0].trim();
  const proto = req.headers["x-forwarded-proto"]
    || (firstHost.includes("localhost") || firstHost.startsWith("127.") ? "http" : "https");
  return `${proto}://${firstHost}`;
}

// Bungkus handler: gerbang auth + penanganan error terpusat.
// Semua pesan error keluar sebagai JSON bersih { ok:false, error:{message, code} }
// — tanpa stack trace, tanpa nama layanan upstream.
export function guard(handler, { auth = true } = {}) {
  return async (req, res) => {
    try {
      if (auth && SITE_PASSWORD && !isAuthenticated(req)) {
        return sendError(res, 401, "Perlu login dulu.", "auth_required");
      }
      await handler(req, res);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500 && !err.code) console.error("[api] error:", err.message);
      sendError(res, status, err.message || "Kesalahan server.", err.code || "server_error");
    }
  };
}
