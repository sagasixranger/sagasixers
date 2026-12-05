# RangerSagasix — Website Generate Beneran

Website studio generate **gambar, video, dan motion** dengan tampilan
liquid glass RangerSagasix — sekarang beneran bisa generate, bukan cuma
demo. Frontend statis ada di `public/`, dan semua panggilan ke layanan
generate dilewatkan fungsi serverless di `api/` supaya **API key tidak
pernah sampai ke browser**.

Struktur:

```
public/            Frontend (index.html + assets/) — Beranda,
                   Playground Image (106 model), Playground Video
                   (96 model), Playground Motion (6 model), Galeri.
                   Katalognya dibangun dari daftar model ASLI yang bisa
                   diakses akun ini (model_id + skema parameter persis
                   dari provider), satu entri per nama tanpa kembar.
api/               Fungsi serverless Vercel:
  config.js          GET  /api/config          status kunci & konfigurasi (publik)
  login.js           POST /api/login           tukar password -> cookie sesi
  logout.js          POST /api/logout          hapus sesi
  generate.js        POST /api/generate        mulai generate -> { run_id }
  runs/[id].js       GET  /api/runs/<id>       pantau status & ambil hasil
  upload-init.js     POST /api/upload-init     pesan slot unggah langsung ke storage
  upload-complete.js POST /api/upload-complete selesaikan unggahan
  upload.js          POST /api/upload          unggah cadangan (base64, file kecil)
  download.js        GET  /api/download        proxy unduh hasil generate
  _lib.js            Pustaka bersama (klien API, workspace/project, auth)
scripts/
  local-server.mjs   Server uji lokal peniru routing Vercel
```

Alur generate: browser mengunggah referensi **langsung ke storage**
(file tidak melewati server situs), lalu `POST /api/generate` memulai
proses, halaman memantau `GET /api/runs/<id>` tiap 4 detik, dan hasil
yang selesai tampil di panel Studio sekaligus masuk ke halaman Galeri.

Tema bawaan halaman adalah **light (terang)**; mode gelap tetap tersedia
lewat tombol tema di navbar.

---

## 1. Siapkan API key

1. Buka dashboard layanan generate → **Settings → API Keys**.
2. Buat key baru dengan permission **Read + Write**.
3. Simpan key-nya baik-baik — key ini yang nanti dipasang sebagai
   environment variable, **bukan** ditulis di kode.

Workspace: kalau kamu tahu Workspace ID-mu (format `ws_...`), siapkan
juga. Kalau tidak, kosongkan saja — server otomatis memakai workspace
pertama yang dijangkau key. Semua generate masuk ke project bernama
**RangerSagasix** (dibuat otomatis kalau belum ada).

## 2. Push ke GitHub

```bash
cd rangersagasix-web
git init
git add .
git commit -m "RangerSagasix web — generate beneran"
git branch -M main
git remote add origin https://github.com/<username-kamu>/rangersagasix-web.git
git push -u origin main
```

Buat dulu repo kosongnya di github.com (tombol **New repository**), lalu
jalankan perintah di atas. File `.env` **tidak ikut ter-push** — sudah
diblokir `.gitignore`. Jangan pernah menulis key asli di `.env.example`
atau file lain yang ter-commit.

## 3. Import ke Vercel

1. Buka [vercel.com](https://vercel.com) → **Add New → Project**.
2. Pilih repo `rangersagasix-web` → **Import**.
3. Framework Preset: **Other**. Build Command dan Output Directory
   biarkan default (kosong) — Vercel otomatis menyajikan `public/`
   sebagai situs statis dan `api/` sebagai fungsi serverless.
4. **Jangan Deploy dulu** — isi environment variables dulu (langkah 4),
   atau deploy sekali lalu isi env dan redeploy.

## 4. Isi environment variables di Vercel

Di halaman project: **Settings → Environment Variables**, tambahkan
(untuk environment **Production**; sekalian **Preview** juga boleh):

| Nama | Isi | Wajib? |
| --- | --- | --- |
| `FLORA_API_KEY` | API key dari langkah 1 | **Wajib** |
| `FLORA_WORKSPACE_ID` | Workspace ID (`ws_...`) — boleh kosong | Opsional |
| `SITE_PASSWORD` | Password kunci situs (bebas kamu tentukan) | Sangat disarankan |
| `FLORA_PROJECT_ID` | Project ID (`prj_...`) — boleh kosong | Opsional |

`SITE_PASSWORD` itu penting: tanpa password, **siapa pun** yang tahu
alamat situsmu bisa generate memakai kredit akunmu. Username login
selalu `rangersagasix`, password-nya sesuai `SITE_PASSWORD`. Sesi login
bertahan 7 hari (cookie).

Setelah env diisi: **Deployments → ⋯ pada deployment terakhir →
Redeploy** supaya env terbaca.

## 5. Pasang domain sagasix.top

1. Di Vercel: project → **Settings → Domains → Add** → masukkan
   `sagasix.top` (dan `www.sagasix.top` kalau mau).
2. Vercel akan menampilkan record DNS yang dibutuhkan. Domain ini
   dikelola di **Cloudflare**, jadi tambahkan record-nya di dashboard
   Cloudflare → situs sagasix.top → **DNS → Records**:
   - `A` — Name: `@` — Value: `76.76.21.21` (IP Vercel), **atau** sesuai
     persis yang ditampilkan Vercel di langkah 1.
   - `CNAME` — Name: `www` — Value: `cname.vercel-dns.com`.
   - **Penting soal proxy Cloudflare:** set status proxy record ke
     **DNS only (awan abu-abu)** untuk record yang menunjuk ke Vercel.
     Kalau awan oranye (proxied), sertifikat HTTPS Vercel bisa gagal
     terbit/terperbarui. Setelah domain terverifikasi dan HTTPS aktif
     di Vercel, kamu bisa mempertimbangkan menyalakan proxy lagi —
     tapi posisi aman adalah DNS only.
3. Tunggu propagasi (biasanya menit, kadang sampai beberapa jam).
   Status domain di Vercel berubah jadi **Valid** dan situs langsung
   bisa dibuka di https://sagasix.top.

> Catatan: domain sagasix.top harus sudah **terverifikasi kontak
> registrar-nya** (email verifikasi dari registrar saat pendaftaran) —
> kalau belum diklik, domain bisa dinonaktifkan registrar sekitar
> 15 hari setelah pendaftaran.

## 6. Cara billing generate bekerja

- Setiap klik **Generate** yang berhasil dimulai memotong **kredit
  layanan generate** dari akunmu — persis seperti generate dari
  dashboard/AIKOE. Harga per generate tergantung model & parameter
  (resolusi, durasi, jumlah) yang dipilih.
- Generate yang **gagal** di tengah umumnya tidak memotong kredit /
  dikembalikan otomatis oleh layanan (mengikuti kebijakan layanan).
- Vercel-nya sendiri untuk skala situs pribadi biasanya cukup di plan
  gratis (Hobby); yang berbayar itu kredit generate-nya, bukan hosting.
- Karena itu `SITE_PASSWORD` jangan dikosongkan di Production.

## 7. Uji lokal (opsional, sebelum deploy)

Butuh Node.js 18+:

```bash
cp .env.example .env   # lalu isi FLORA_API_KEY (dan SITE_PASSWORD kalau mau)
npm run dev            # = node scripts/local-server.mjs
```

Buka http://localhost:5178 — server lokal ini meniru routing Vercel
(statis + `/api/*`). Tanpa key, endpoint membalas error bersih
"API key belum diatur di server" — itu normal untuk pengujian.

## Catatan keamanan

- API key hanya dibaca dari environment server (`FLORA_API_KEY`) —
  tidak ada di kode, tidak dikirim ke browser, tidak ditulis ke log.
- Semua pesan error ke pengguna disaring: tanpa stack trace dan tanpa
  menyebut nama layanan upstream.
- Unduhan hasil lewat `/api/download` hanya mengizinkan host
  penyimpanan hasil resmi, bukan proxy terbuka.
