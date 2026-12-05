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
api/               Fungsi serverless Vercel (total 11 fungsi — lihat
                   catatan batas plan Hobby di bawah):
  config.js          GET  /api/config          status kunci & konfigurasi (publik)
  login.js           POST /api/login           tukar password -> cookie sesi
                                               (+ mode=logout: hapus sesi,
                                               /api/logout di-rewrite ke sini)
  generate.js        POST /api/generate        mulai generate -> { run_id }
  stats.js           GET  /api/stats           rekap statistik generate (publik)
  _stats.js          Pustaka statistik (store Upstash/KV milik situs sendiri)
  gallery.js         GET  /api/gallery         daftar Galeri (publik)
                     POST /api/gallery         simpan hasil ke Drive pemilik
  auth/google.js     GET  /api/auth/google     hubungkan Drive (izin Google)
                                               (+ cabang ?cb=1: callback OAuth,
                                               /api/auth/google/callback
                                               di-rewrite ke sini)
  _drive.js          Pustaka Google Drive (OAuth + unggah hasil generate)
  runs/[id].js       GET  /api/runs/<id>       pantau status & ambil hasil
  upload-init.js     POST /api/upload-init     pesan slot unggah langsung ke storage
  upload-complete.js POST /api/upload-complete selesaikan unggahan
  upload.js          POST /api/upload          unggah cadangan (base64, file kecil)
  download.js        GET  /api/download        proxy unduh hasil generate
  _lib.js            Pustaka bersama (klien API, workspace/project, auth)
scripts/
  local-server.mjs   Server uji lokal peniru routing Vercel
```

> **Batas plan Hobby Vercel: maksimal 12 Serverless Function per
> deployment** — proyek ini memakai **11**. Karena itu beberapa rute
> berbagi satu file fungsi lewat rewrite transparan di `vercel.json`
> (URL luar tidak berubah): `/api/logout` → `login.js`,
> `/api/auth/google/callback` → `auth/google.js`, dan simpan galeri
> adalah `POST /api/gallery` di `gallery.js`. **Fitur baru WAJIB
> memakai ulang fungsi yang sudah ada** (cabang method/query baru di
> file yang sama) — jangan menambah file fungsi baru di `api/`.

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
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` | Store statistik — terisi **otomatis** kalau KV disambungkan lewat dashboard Vercel (lihat bagian 8) | Opsional |
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | Alternatif manual dari dashboard Upstash, kalau tidak memakai jalur Vercel | Opsional |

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

Uji otomatis (mock store lokal — REST dan RESP — plus mock Google
untuk Galeri Drive, semuanya tanpa jaringan): `npm test`.

## 8. Statistik generate (opsional, sekali pasang)

Tab **Statistik** menampilkan rincian semua generate dari situs ini:
jumlah hari ini per jenis (gambar/video/motion), perkiraan berapa
orang berbeda yang generate hari ini, model yang dipakai hari ini
beserta jumlahnya, plus total sepanjang masa dan model terlaris.

Cara kerjanya: setiap generate yang **berhasil dimulai** dicatat server
ke database kecil **milik situs ini sendiri** (Upstash Redis). Karena
simpanannya terpisah total dari layanan generate:

- **Ganti `FLORA_API_KEY`, kredit habis, atau top up — statistik TIDAK
  ikut reset.** Hitungan lanjut terus dari penggunaan sebelumnya.
- Yang dicatat per generate: tanggal (hari WIB), jenis, nama model +
  model_id, dan id pengunjung anonim (cookie acak buatan browser,
  tanpa data pribadi) untuk perkiraan "orang" (HyperLogLog — angkanya
  perkiraan, bukan persis).
- Belum dipasang pun situs tetap jalan normal — tab Statistik hanya
  menampilkan "Statistik belum tersedia".

Pasangnya sekali saja, pilih salah satu jalur. Server memilih
transport otomatis berdasarkan env yang tersedia (urutan: REST dulu,
lalu `REDIS_URL`) — tidak ada yang perlu diatur di kode.

**Jalur A — Vercel Marketplace (jalur yang terpasang di project ini):**

1. Dashboard Vercel → project ini → tab **Storage** → **Create
   Database** → pilih **Upstash** (lewat Marketplace) → buat database
   Redis-nya (nama bebas, misal `rangersagasix-stats`, region
   Singapore).
2. **Connect** database itu ke project ini. Integrasi Marketplace
   hanya menyuntikkan **satu env**: `REDIS_URL` (string koneksi
   `rediss://...`) — memang cuma itu, dan memang cukup: server
   membaca `REDIS_URL` lalu berbicara protokol Redis (RESP) langsung
   ke database lewat TLS. **Tidak ada env yang perlu diisi manual.**
3. **Redeploy** (Deployments → ⋯ → Redeploy) supaya env terbaca.

**Jalur B — Vercel KV:**

1. Dashboard Vercel → project ini → tab **Storage** → **Create
   Database** → pilih **KV** (Upstash) → buat store-nya.
2. **Connect** store itu ke project ini. Vercel otomatis menambahkan
   env `KV_REST_API_URL` dan `KV_REST_API_TOKEN` ke project.
3. **Redeploy** (Deployments → ⋯ → Redeploy) supaya env terbaca.

**Jalur C — Upstash manual (REST):**

1. Buat database Redis gratis di [upstash.com](https://upstash.com)
   (region bebas, misalnya Singapore).
2. Di detail database, salin **REST URL** dan **REST TOKEN**-nya.
3. Tambahkan env di Vercel: `UPSTASH_REDIS_REST_URL` dan
   `UPSTASH_REDIS_REST_TOKEN` (Production), lalu **Redeploy**.

Setelah itu buka tab Statistik — angka mulai terisi sejak generate
pertama setelah store tersambung (generate sebelum itu tidak bisa
ditarik mundur).

## 9. Galeri Drive (opsional, sekali pasang)

Setiap hasil generate yang berhasil otomatis tersimpan ke **Google
Drive milikmu sendiri**, di folder **"RangerSagasix — Hasil Generate"**,
dan halaman **Galeri** menampilkan hasil-hasil asli itu untuk semua
pengunjung (kartu contoh statis yang lama sudah dihapus). Indeks
galerinya tinggal di store yang sama dengan Statistik (bagian 8), jadi
**bagian 8 harus sudah terpasang lebih dulu**. Ganti API key layanan
generate tidak memengaruhi galeri sama sekali.

Izin yang diminta hanya `drive.file` — aplikasi hanya bisa melihat dan
menyentuh file/folder yang ia buat sendiri, bukan seluruh Drive-mu.
File hasil diberi izin baca "siapa pun yang punya tautan" supaya
thumbnail Galeri bisa tampil untuk pengunjung.

Checklist pasang (sekali saja):

1. Buka [Google Cloud Console](https://console.cloud.google.com) →
   buat project baru (nama bebas, mis. "RangerSagasix").
2. **APIs & Services → Library** → cari **Google Drive API** → **Enable**.
3. **APIs & Services → OAuth consent screen** → tipe **External** → isi
   nama aplikasi + email → **Publish app** (status Production).
   *Penting: biarkan Production — kalau masih "Testing", refresh token
   kedaluwarsa dalam 7 hari dan simpan otomatis berhenti. Saat pertama
   menghubungkan akan muncul peringatan "aplikasi belum terverifikasi"
   — itu wajar untuk aplikasi pribadi; klik **Advanced → Go to
   RangerSagasix** untuk lanjut.*
4. **APIs & Services → Credentials → Create Credentials → OAuth client
   ID** → tipe **Web application** → di **Authorized redirect URIs**
   tambahkan dua baris persis ini:
   - `https://sagasix.top/api/auth/google/callback`
   - `https://sagasixers.vercel.app/api/auth/google/callback`
   
   (sesuaikan baris kedua dengan domain vercel.app project-mu bila beda)
5. Salin **Client ID** dan **Client Secret** hasilnya → Vercel →
   Settings → Environment Variables (Production): `GOOGLE_CLIENT_ID`
   dan `GOOGLE_CLIENT_SECRET` → **Redeploy**.
6. Buka `https://sagasix.top` → login ke situs seperti biasa → kunjungi
   `https://sagasix.top/api/auth/google` → pilih akun Google-mu → klik
   **Allow**. Halaman hasil menampilkan **refresh token satu kali**.
7. Salin token itu ke Vercel sebagai `GOOGLE_REFRESH_TOKEN`
   (Production) → **Redeploy**. Perlakukan token seperti password:
   jangan dibagikan, jangan ditempel di chat/GitHub.
8. Selesai — generate satu gambar untuk tes, lalu buka tab **Galeri**:
   hasilmu tampil di sana dan file aslinya ada di Drive-mu di folder
   "RangerSagasix — Hasil Generate".

Catatan jujur:

- File sangat besar (video panjang) bisa gagal tersimpan bila melewati
  batas waktu fungsi server (60 detik) atau batas unduh 200 MB — file
  seperti itu cukup tidak tampil di Galeri; generate-nya sendiri tetap
  berhasil dan hasilnya tetap bisa diunduh dari Studio.
- Hasil yang tersimpan sebelum fitur ini terpasang tidak ikut tampil —
  Galeri mulai terisi sejak generate pertama setelah langkah 7.

## Catatan keamanan

- API key hanya dibaca dari environment server (`FLORA_API_KEY`) —
  tidak ada di kode, tidak dikirim ke browser, tidak ditulis ke log.
- Semua pesan error ke pengguna disaring: tanpa stack trace dan tanpa
  menyebut nama layanan upstream.
- Unduhan hasil lewat `/api/download` hanya mengizinkan host
  penyimpanan hasil resmi, bukan proxy terbuka.
- Simpan ke Drive (POST `/api/gallery`) memakai daftar host yang sama,
  wajib sesi situs bila `SITE_PASSWORD` diisi, dan didedupe per run —
  bukan proxy unggah terbuka. Kredensial Google hanya dari env server,
  refresh token tidak pernah dilog atau dikirim ke browser; rute
  hubungkan Drive (`/api/auth/google`) berada di balik gerbang password
  situs yang sama.
