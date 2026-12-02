# Antarin API

Backend NestJS 11 untuk Antarin: pesan antar makanan & kirim barang (pelanggan, merchant, kurir, admin).
Rencana kerja lengkap ada di [docs/task.md](docs/task.md).

## Prasyarat

- Node.js ≥ 22
- pnpm 10 (`corepack enable`, versi dikunci lewat `packageManager` di `package.json`)
- Docker Desktop (Redis lokal & Redis untuk test e2e)
- Project **Neon** dengan branch `dev` — satu-satunya database yang dipakai, baik oleh development lokal maupun API
  yang di-deploy ke Render (tidak ada Postgres lokal). Branch `production` (default Neon) hanya induk dan tidak dipakai.

## Menyiapkan Neon (sekali)

1. Buat project di Neon (region Singapore), lalu buat branch `dev` dari `production`.
2. Di Console buat role `migrator`. Login sebagai `migrator` di SQL Editor dan jalankan
   [prisma/sql/neon-roles.sql](prisma/sql/neon-roles.sql) di branch `production` (branch turunan ikut mewarisi);
   set sandi `app_dev` & `analyst` secara manual.
3. Ambil connection string branch `dev` (Console → Connect):
   - `DATABASE_URL` = **pooled** (host `-pooler`), role `app_dev`, `sslmode=require`
   - `DIRECT_URL` = **unpooled**, role `migrator`, `sslmode=require`
4. Untuk CI: secret `NEON_API_KEY`, `NEON_DEV_DIRECT_URL` (unpooled, role `migrator`, branch `dev`) dan variable
   `NEON_PROJECT_ID` di GitHub. Simpan `NEON_DEV_DIRECT_URL` sebagai secret environment `dev` (_Settings →
   Environments_), karena job `migrate-dev` memakai environment itu.

Connection string hanya disimpan di `.env` lokal & secret CI/deploy. Jika bocor: reset password role di Neon, lalu ganti env.

## Menyiapkan Cloudinary & Brevo (sekali)

- **Cloudinary** (gambar & dokumen): isi `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
  (secret hanya di backend). Matikan unsigned upload; upload preset **Signed** per purpose, format JPG/PNG/WebP/PDF,
  maks 5 MB. Folder dipisah `antarin/dev` / `antarin/prod` (`CLOUDINARY_FOLDER_ENV`). Pasang notifikasi pemakaian.
- **Brevo** (email transaksional): isi `BREVO_API_KEY` + `BREVO_SENDER_EMAIL` (sender terverifikasi) dan
  `MAIL_DEV_ALLOWLIST` (di luar production email hanya dikirim ke alamat ini). `BREVO_WEBHOOK_SECRET` dibuat
  otomatis oleh `pnpm setup:env`.
- Selama kredensial dikosongkan di dev, integrasi tersebut nonaktif (app tetap jalan). Di production semuanya wajib.

## Google Maps Platform: API key & batas biaya (sekali)

Backend memakai **Routes API** (jarak & waktu tempuh motor untuk ongkir/ETA) dan **Geocoding API**. Tanpa
`GOOGLE_MAPS_SERVER_KEY` (dev/test) jarak diestimasi dan ditandai `estimated: true`; di production key wajib.

1. **Buat key** — [Google Cloud Console](https://console.cloud.google.com/) → pilih/buat project → aktifkan billing →
   _APIs & Services → Library_: aktifkan **Routes API** dan **Geocoding API** → _APIs & Services → Credentials →
   Create credentials → API key_. Buat **key terpisah** untuk dev dan production.
2. **Batasi key** (_Credentials → key → Edit_):
   - _Application restrictions_ → **IP addresses**: production = IP keluar Render (dashboard service → _Connect →
     Outbound_), dev = IP publik developer. Jangan pakai key server di FE.
   - _API restrictions_ → **Restrict key** → hanya **Routes API** dan **Geocoding API**.
   - Key untuk peta di FE (Maps JavaScript/Places) adalah key **lain**, dibatasi _HTTP referrers_ ke domain FE.
3. **Kuota harian** (rem keras) — _APIs & Services → Routes API → Quotas & system limits_: turunkan
   _requests per day_ (mis. 2.000 untuk awal) dan lakukan hal yang sama untuk Geocoding API. Bila kuota habis, API
   menolak request (ongkir tidak bisa dihitung) alih-alih menagih tanpa batas.
4. **Budget alert** (peringatan, tidak menghentikan pemakaian) — _Billing → Budgets & alerts → Create budget_:
   lingkup project Antarin, nominal bulanan (mis. Rp500.000), notifikasi email di 50% / 90% / 100%.
5. Simpan key hanya di `.env` (dev) dan env Render (production). Bila bocor: _Regenerate key_ lalu ganti env.

## Variabel env

Daftar lengkap & komentar ada di [.env.example](.env.example); env divalidasi saat boot dan aplikasi menolak start bila
tidak valid (hanya nama variabel yang dilaporkan, tidak pernah nilainya).

| Variabel                                                        | Dev (lokal)                       | Render (deploy)                     |
| --------------------------------------------------------------- | --------------------------------- | ----------------------------------- |
| `NODE_ENV`                                                      | `development`                     | `production`                        |
| `DATABASE_URL`                                                  | Neon `dev`, pooled                | Neon `dev`, pooled (sama)           |
| `DIRECT_URL`                                                    | Neon `dev`, unpooled (`migrator`) | tidak diisi (migrasi hanya di CI)   |
| `REDIS_URL`                                                     | `redis://localhost:6379`          | dari Render Key Value (otomatis)    |
| `JWT_ACCESS_SECRET` · `JWT_REFRESH_SECRET`                      | `pnpm setup:env`                  | dibuat Render (`generateValue`)     |
| `ENCRYPTION_KEY` · `OTP_HMAC_SECRET`                            | `pnpm setup:env`                  | **sama persis dengan `.env` lokal** |
| `SEED_DEMO_PASSWORD`                                            | `pnpm setup:env` (untuk seed)     | tidak dipakai                       |
| `GOOGLE_MAPS_SERVER_KEY`                                        | opsional (key dev)                | wajib (key production)              |
| `CLOUDINARY_*` · `CLOUDINARY_FOLDER_ENV`                        | opsional · `dev`                  | wajib · `prod`                      |
| `BREVO_API_KEY` · `BREVO_SENDER_EMAIL` · `BREVO_WEBHOOK_SECRET` | opsional (+ `MAIL_DEV_ALLOWLIST`) | wajib                               |
| `CORS_ORIGINS` · `APP_WEB_URL`                                  | `http://localhost:3000`           | domain FE production                |
| `TRUST_PROXY`                                                   | `0`                               | `1` (di belakang proxy Render)      |
| `REFRESH_COOKIE_SAMESITE`                                       | `lax`                             | `none` (FE localhost → API Render)  |
| `SWAGGER_ENABLED`                                               | default aktif                     | dilarang                            |

## Menjalankan secara lokal

```bash
pnpm install          # sekaligus generate Prisma Client
pnpm setup:env        # buat .env dari .env.example + secret acak (tidak menimpa .env yang ada)
                      # lalu isi DATABASE_URL & DIRECT_URL (Neon branch dev) di .env
docker compose up -d  # redis
pnpm db:deploy        # terapkan migrasi ke branch dev (pakai DIRECT_URL)
pnpm db:seed          # data demo sesuai desain (opsional, aman dijalankan ulang)
pnpm dev              # http://localhost:3000
```

| Layanan                       | URL lokal                                       |
| ----------------------------- | ----------------------------------------------- |
| API                           | http://localhost:3000/api/v1                    |
| Health (Neon, PostGIS, Redis) | http://localhost:3000/health                    |
| Swagger (non-prod)            | http://localhost:3000/docs · JSON: `/docs/json` |

### Test e2e & data

- Database **selalu Neon**, tidak ada Postgres lokal: app & migrasi ke branch `dev`; env menolak
  host lokal, koneksi tanpa `sslmode=require`, `DATABASE_URL` yang tidak pooled, dan `DIRECT_URL` yang pooled.
- `pnpm test:e2e` **tidak pernah** memakai branch `dev` (ada pengaman yang membandingkan host endpoint).
  E2E selalu di branch Neon sementara `ci-*` yang dibuat dari `dev`:
  - CI: dipecah 4 shard paralel (`pnpm test:e2e --shard=N/4`); tiap shard membuat branch `ci-<run-id>-<attempt>-s<N>`
    lewat `pnpm neon:branch create`, dikirim via `E2E_DATABASE_URL`/`E2E_DIRECT_URL`, dihapus setelah selesai. Shard
    dibutuhkan karena runner GitHub (AS) ↔ Neon (Singapore) membuat suite berurutan ±1 jam.
  - Lokal: isi `NEON_API_KEY` + `NEON_PROJECT_ID` di `.env`; test membuat `ci-local-*` lalu menghapusnya.
  - Redis untuk e2e memakai Testcontainers (butuh Docker).
- Branch `dev` juga dipakai API di Render. Migrasi baru dibuat lokal (`pnpm db:migrate`), dan pada push ke branch GitHub `dev` job CI
  `migrate-dev` menjalankan `prisma migrate deploy` ke `dev` setelah semua test lolos. Hindari migrasi yang merusak
  (drop/rename kolom) sebelum kode yang memakainya ter-deploy, karena versi yang sedang jalan di Render memakai DB yang sama.

### Data demo (seed)

`pnpm db:seed` ([prisma/seed.ts](prisma/seed.ts)) mengisi branch `dev` dengan data sesuai desain, semuanya di area
Bandung. Seed bersifat idempoten (id tetap + upsert; pesanan & jurnal tidak dibuat dua kali), dan saldo terbentuk dari
jurnal ledger seimbang (top up disetujui → dana ditahan → settlement). Seed menolak jalan saat `NODE_ENV=production`.

Sandi semua akun demo = nilai **`SEED_DEMO_PASSWORD`** di `.env` (dibuat acak oleh `pnpm setup:env`; 12–128 karakter,
huruf + angka). Sandi ini sengaja tidak ditulis di repo, karena branch `dev` juga dipakai API publik di Render dan akun
demo termasuk ADMIN. Untuk merotasi: ganti nilainya lalu jalankan `pnpm db:seed` lagi; sesi lama akun demo ikut dicabut.
Login: `POST /api/v1/auth/login` dengan `{ email, password, role }`.

| Peran    | Nama          | Email                     | Catatan                                          |
| -------- | ------------- | ------------------------- | ------------------------------------------------ |
| CUSTOMER | Sinta Rahma   | `sinta@example.com`       | 3 alamat (Kos Melati, Kampus ITB, Rumah Ibu)     |
| MERCHANT | Bakmi Jaya    | `bakmijaya@example.com`   | Promo "Diskon 10%" (maks Rp10.000, min Rp40.000) |
| MERCHANT | Kopi Senja    | `kopisenja@example.com`   | Rating 5 dari ANT-2375                           |
| MERCHANT | Warung Bu Sri | `warungbusri@example.com` | Area Sukajadi                                    |
| COURIER  | Andi P.       | `andi.kurir@example.com`  | Honda Beat · D 4821 XY · wilayah Coblong         |
| COURIER  | Budi S.       | `budi.kurir@example.com`  | D 3321 AB · wilayah Sukajadi                     |
| ADMIN    | Rina Admin    | `rina.admin@example.com`  | Promo platform "Potongan ongkir Rp3.000"         |

Transaksi: **ANT-2375** (Kopi Senja, selesai kemarin), **ANT-2381** (Bakmi Jaya, sedang diantar Andi), **ANT-2392**
(Bakmi Jaya, menunggu warung) dan kiriman **ANT-2402** (ke Jl. Melati No. 12, dalam perjalanan bersama Andi). Saldo Sinta
setelah seed: Rp125.000 tersedia. Sesuai aturan bisnis, ANT-2392 **batal otomatis 5 menit** setelah seed bila warung
tidak menerima (layar "Pesanan dibatalkan otomatis"); dana Rp49.000 kembali sehingga saldo menjadi Rp174.000. Kode
pesanan baru dari aplikasi dimulai setelah ANT-2500.

## Deploy ke Render

Konfigurasi ada di [render.yaml](render.yaml) (Blueprint) dan [Dockerfile](Dockerfile) (multi-stage, user non-root,
tanpa devDependencies). Render menjalankan **web service** `antarin-api` (Docker, region Singapore) dan **Key Value**
`antarin-redis-free` (Redis, `noeviction`, hanya jaringan internal). Database tetap Neon branch **`dev`**, sama dengan
development lokal. Untuk saat ini GitHub, Neon & Render semuanya hanya memakai branch `dev` (Render deploy dari branch
GitHub `dev`).

Keduanya memakai plan **free** (proyek non-komersial):

- **Web:** tidur setelah 15 menit tanpa request dan bangun lagi saat ada request (±30–60 detik untuk request pertama).
  Selama tidur sapuan BullMQ (batal otomatis, offline kurir, dll.) berhenti; saat bangun sapuan memproses yang tertunda
  dari database.
- **Key Value:** 25 MB, 50 koneksi, tanpa persistensi. Job tertunda yang hilang saat Redis restart tetap diproses oleh
  sapuan. Satu instance API memakai ±13 koneksi karena semua antrean BullMQ berbagi satu koneksi, jadi dua instance saat
  deploy tetap di bawah batas.
- **Naik plan:** web cukup ganti `plan`. Plan Key Value tidak bisa diturunkan, dan untuk berganti plan Key Value buat
  instance baru (ganti `name` di service dan di `REDIS_URL`), lalu hapus instance lama di dashboard agar tidak ditagih.

1. **Neon:** ambil connection string **pooled** branch `dev` role `app_dev` (host `-pooler`, `sslmode=require`), sama
   dengan `DATABASE_URL` di `.env`. Render tidak pernah menjalankan migrasi; yang menjalankan hanya job CI `migrate-dev`
   saat push ke branch GitHub `dev` (secret `NEON_DEV_DIRECT_URL`).
2. **Render → New → Blueprint**, hubungkan repo ini; Render membaca `render.yaml`. Isi nilai yang diminta (`sync: false`):
   - `DATABASE_URL` (langkah 1), `CORS_ORIGINS` & `APP_WEB_URL` (domain FE)
   - `ENCRYPTION_KEY` dan `OTP_HMAC_SECRET`: **salin dari `.env` lokal**, harus sama persis. Data di `dev` dienkripsi
     atau di-hash dengan kunci ini (nomor rekening, PIN kiriman, OTP); nilai berbeda membuat data itu tidak terbaca.
   - `GOOGLE_MAPS_SERVER_KEY`, kredensial Cloudinary & Brevo
   - Secret JWT dan webhook dibuat Render otomatis (sesi login Render terpisah dari lokal).
3. **Urutan deploy:** `autoDeployTrigger: checksPass` → Render baru deploy setelah semua check GitHub di commit branch `dev`
   hijau (lint/unit, build image Docker, e2e, lalu `migrate-dev`). Jadi skema DB selalu sudah termigrasi sebelum versi
   baru jalan.
4. **Health check:** Render memanggil `GET /health` (Neon, PostGIS, Redis); instance baru hanya menerima trafik bila 200.
5. **Setelah deploy pertama:** daftarkan IP keluar Render (_Connect → Outbound_) di pembatasan key Google production,
   lalu cek `https://<domain-api>/health`.
6. Data demo hasil seed ada di `dev`, jadi juga terlihat di API Render. Sandinya hanya ada di `.env` lokal
   (`SEED_DEMO_PASSWORD`); seed hanya dijalankan dari lokal, tidak pernah dari Render.
7. Karena `NODE_ENV=production`, email dari Render dikirim ke alamat sebenarnya (tanpa `MAIL_DEV_ALLOWLIST`), dan
   upload baru masuk folder Cloudinary `antarin/prod`.

Uji image secara lokal: `docker build -t antarin-api .` (CI juga mem-build image yang sama di job `docker`).

## Skrip

| Perintah                                             | Fungsi                                             |
| ---------------------------------------------------- | -------------------------------------------------- |
| `pnpm dev`                                           | Server dengan watch mode                           |
| `pnpm build` / `pnpm start`                          | Build ke `dist/` & jalankan                        |
| `pnpm lint` · `pnpm typecheck` · `pnpm format:check` | Pemeriksaan kode                                   |
| `pnpm test`                                          | Unit test (`src/**/*.spec.ts`)                     |
| `pnpm test:e2e`                                      | E2E di branch Neon `ci-*` (+ Redis Testcontainers) |
| `pnpm db:migrate`                                    | Buat migrasi baru dari perubahan `schema.prisma`   |
| `pnpm db:deploy` · `pnpm db:seed`                    | Terapkan migrasi · isi data contoh                 |

## Konvensi API

- Prefix `/api/v1` (kecuali `/health`). Admin di `/api/v1/admin/*`.
- Semua error: `{ "code": "STRING_STABIL", "message": "Pesan untuk pengguna", "details": null | ... }`.
  Kode error ada di `src/common/constants/error-codes.ts`. Error validasi → `VALIDATION_ERROR` dengan
  `details: [{ field, messages }]`.
- Setiap respons membawa header `x-request-id` (dipakai juga di log) — sertakan saat melapor bug.
- Daftar ber-pagination: `?page=1&limit=20` → `{ items, meta: { page, limit, total, totalPages } }`.
- Uang selalu integer rupiah.
- **Auth:** access token (JWT, 15 menit) di body → kirim sebagai `Authorization: Bearer …`. Refresh token **hanya** di cookie
  `refresh_token` (httpOnly, Secure, path `/api/v1/auth`) → FE memanggil `POST /api/v1/auth/refresh`
  dengan `credentials: 'include'`. Refresh token dirotasi; token lama yang dipakai ulang mencabut semua sesi.
  SameSite diatur `REFRESH_COOKIE_SAMESITE`: `lax` bila FE & API satu situs (lokal ↔ lokal), `none` + `Partitioned` bila
  FE di situs lain (FE `localhost` memakai API Render — setelan Render saat ini). Refresh/logout menolak (403) request
  browser dari origin di luar `CORS_ORIGINS`, jadi origin FE wajib terdaftar di sana. Login, refresh & logout dari FE
  wajib memakai `credentials: 'include'` agar cookie diterima/dikirim lintas situs.
- **Pendaftaran:** pelanggan, merchant & kurir sama-sama **daftar akun saja** → OTP → `POST /api/v1/auth/otp/verify` →
  langsung masuk. Pelanggan: `POST /auth/register`; mitra: `POST /partners/registrations` (`type` MERCHANT/COURIER).
  Respons login/refresh/verifikasi & `GET /me` memuat `user.applicationStatus` (mitra: `DRAFT` → onboarding "Lengkapi
  data", `REVIEW`/`NEEDS_FIX` → status pendaftaran, `ACTIVE` → beranda; `null` untuk pelanggan/admin). Data mitra
  diisi setelah masuk lewat `/partners/me/application` (`PUT shop|vehicle|work-areas|documents/:kind|bank-account`,
  unggah dokumen via `POST /uploads/signature` purpose `PARTNER_DOCUMENT`), lalu `POST /partners/me/application/submit`
  (`DRAFT → REVIEW`; kurang lengkap → `400 APPLICATION_INCOMPLETE {missing}`). Sebelum `ACTIVE`, fitur operasional
  (kurir online & order, buka/tutup toko, pesanan warung, tarik saldo) → `403 PARTNER_NOT_APPROVED
{applicationStatus}`. Akun mitra yang tidak memverifikasi email dihapus setelah 24 jam; yang sudah terverifikasi
  tetapi masih `DRAFT` mendapat email pengingat (hari ke-2 & ke-7), tidak dihapus.
- **Harga & ongkir:** `POST /api/v1/pricing/quote` menghitung harga spesial, satu promo per pesanan, ongkir, dan total
  (integer rupiah). Ongkir makanan default Rp5.000 untuk 1 km pertama + Rp1.000/km (tabel `settings`). Tanpa
  `GOOGLE_MAPS_SERVER_KEY` (dev/test) jarak rute diestimasi dan ditandai `delivery.estimated: true`.
- **Saldo & ledger:** saldo **hanya** berubah lewat jurnal double-entry (`LedgerService.post`). DB menolak `UPDATE`
  saldo langsung, jurnal tak seimbang, serta edit/hapus jurnal (trigger + constraint). Top up manual: nominal + kode
  unik 3 digit, kedaluwarsa 24 jam (BullMQ), admin setujui/tolak. Penarikan: saldo dipindah ke "ditahan" lalu admin
  transfer (no. referensi) atau tolak (saldo kembali). Rekonsiliasi: `GET /api/v1/admin/ledger/reconciliation` (selisih harus 0).
- **Pesanan makanan:** `POST /api/v1/orders` menghitung ulang harga (sama dengan quote) dan menahan saldo pelanggan;
  kirim `expectedTotal` (total di layar konfirmasi) — beda → 409 `ORDER_PRICE_CHANGED`. Status mengikuti state machine di
  `src/modules/orders/order-state-machine.ts`; aksi tidak sesuai status → 409. Warung punya 5 menit untuk menerima (lalu
  batal otomatis, BullMQ). Batal/tolak → saldo kembali penuh; selesai → saldo dibagi ke warung, kurir, dan komisi lewat ledger.
- **Kirim barang:** `POST /api/v1/parcels` (ongkir = tarif ukuran + Rp1.000/kg di atas 3 kg) menahan ongkir dan membuat
  PIN 4 digit (terenkripsi). Pengirim membagikan `trackingUrl` → penerima membuka `GET /api/v1/track/:token` (tanpa login)
  untuk melihat status & PIN. Kurir wajib foto bukti jemput; selesai hanya bila PIN cocok — salah 5× → 423, kiriman
  terkunci & tiket admin dibuat. 15 menit tanpa kurir → batal otomatis + refund. Riwayat gabungan: `GET /api/v1/history`.
- **Realtime (Socket.IO):** namespace `/tracking`, token akses di handshake (`io(url + '/tracking', { auth: { token } })`).
  Pelanggan/warung/kurir mengirim `subscribe {type: 'FOOD'|'PARCEL', id}` lalu menerima `location`, `status`, `eta`.
  Kurir: `POST /api/v1/courier/status` (online + lokasi) lalu `location:update` tiap ≥4 dtk (heartbeat 30 dtk); tawaran
  order datang sebagai event `offer` (20 dtk) → `POST /api/v1/courier/offers/:id/accept|decline`. Redis adapter dipakai
  agar siaran sampai ke semua instance.
- **Chat, notifikasi, ulasan, laporan:** chat per pesanan di `/api/v1/chats` (push socket `chat:message`, ditutup otomatis
  saat pesanan berakhir); notifikasi in-app `/api/v1/notifications` (push socket `notification`); ulasan warung publik
  `/api/v1/shops/:id/reviews`; laporan kendala `POST /orders|parcels/:id/report` → tiket admin `/api/v1/admin/tickets`
  dengan keputusan refund/selesaikan/batalkan (refund ≤ nilai item/pesanan, tercatat di ledger & audit).
- **Admin:** ringkasan `/api/v1/admin/dashboard`, pengguna `/admin/users` (tangguhkan, penyesuaian saldo lewat ledger),
  pesanan `/admin/orders`, pengaturan `/admin/settings/:key`, audit log `/admin/audit-logs`. Template email & halaman legal
  di `/admin/templates` (draf → terbitkan, versi lama tetap ada, HTML disanitasi); email memakai versi ACTIVE dari DB
  (template bawaan disalin otomatis saat boot). Halaman legal publik: `GET /api/v1/pages/:key`.
- **Area layanan:** admin mengelola area di `/api/v1/admin/areas` (GeoJSON Polygon dari editor peta, cek tumpang tindih
  `POST /admin/areas/preview`, jam operasional & tarif khusus). Checkout & kirim barang ditolak bila titik jemput di area
  nonaktif / di luar jam (`AREA_INACTIVE` / `AREA_CLOSED`) atau titik di luar area (`AREA_UNAVAILABLE`); tarif mengikuti area
  titik jemput. Cek titik untuk beranda: `GET /api/v1/areas/check?lat&lng&service`.
- **Idempotensi:** `POST /wallet/topups`, `POST /wallet/withdrawals`, `POST /orders` & `POST /parcels` wajib header `Idempotency-Key` (8–100 karakter,
  mis. UUID). Kirim ulang dengan key & isi sama → respons yang sama (header `Idempotent-Replayed: true`); isi berbeda → 409.
- Semua endpoint wajib login kecuali yang ditandai publik (auth, health). Data milik user lain selalu 404.

## Keamanan

- Semua secret hanya di env; env divalidasi saat boot (`src/config/env.schema.ts`) dan aplikasi menolak start bila tidak valid.
- Log (pino) menyensor sandi, OTP, PIN, token, header `Authorization`/`Cookie`, nomor rekening, dan query `token`/`otp`/`pin` di URL — ada test-nya (`src/config/__tests__/logger.config.spec.ts`).
- `helmet`, CORS whitelist (`CORS_ORIGINS`), rate limit global 60/menit/IP (Redis), body JSON maks 100 KB, field asing di body ditolak.

## Struktur

Lihat bagian 2 di [docs/task.md](docs/task.md). Ringkas: `src/config` (env tervalidasi), `src/common` (filter, pipe, interceptor, DTO bersama), `src/infrastructure` (Prisma, Redis, …), `src/modules/<domain>` (satu module per domain), `test/e2e`.
