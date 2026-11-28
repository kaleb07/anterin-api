# Antarin API

Backend NestJS 11 untuk Antarin: pesan antar makanan & kirim barang (pelanggan, merchant, kurir, admin).
Rencana kerja lengkap ada di [docs/task.md](docs/task.md).

## Prasyarat

- Node.js ≥ 22
- pnpm 10 (`corepack enable`, versi dikunci lewat `packageManager` di `package.json`)
- Docker Desktop (Redis lokal & Redis untuk test e2e)
- Project **Neon** dengan branch `production` (default) & `dev` (database dipakai langsung sejak development, tidak ada Postgres lokal)

## Menyiapkan Neon (sekali)

1. Buat project di Neon (region Singapore), lalu buat branch `dev` dari `production`.
2. Di Console buat role `migrator`. Login sebagai `migrator` di SQL Editor dan jalankan
   [prisma/sql/neon-roles.sql](prisma/sql/neon-roles.sql) di branch `production` (branch turunan ikut mewarisi);
   set sandi `app_dev` & `analyst` secara manual.
3. Ambil connection string branch `dev` (Console → Connect):
   - `DATABASE_URL` = **pooled** (host `-pooler`), role `app_dev`, `sslmode=require`
   - `DIRECT_URL` = **unpooled**, role `migrator`, `sslmode=require`
4. Untuk CI: secret `NEON_API_KEY`, `NEON_PRODUCTION_DIRECT_URL` dan variable `NEON_PROJECT_ID` di GitHub.

Connection string hanya disimpan di `.env` lokal & secret CI/deploy. Jika bocor: reset password role di Neon, lalu ganti env.

## Menyiapkan Cloudinary & Brevo (sekali)

- **Cloudinary** (gambar & dokumen): isi `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
  (secret hanya di backend). Matikan unsigned upload; upload preset **Signed** per purpose, format JPG/PNG/WebP/PDF,
  maks 5 MB. Folder dipisah `antarin/dev` / `antarin/prod` (`CLOUDINARY_FOLDER_ENV`). Pasang notifikasi pemakaian.
- **Brevo** (email transaksional): isi `BREVO_API_KEY` + `BREVO_SENDER_EMAIL` (sender terverifikasi) dan
  `MAIL_DEV_ALLOWLIST` (di luar production email hanya dikirim ke alamat ini). `BREVO_WEBHOOK_SECRET` dibuat
  otomatis oleh `pnpm setup:env`.
- Selama kredensial dikosongkan di dev, integrasi tersebut nonaktif (app tetap jalan). Di production semuanya wajib.

## Menjalankan secara lokal

```bash
pnpm install          # sekaligus generate Prisma Client
pnpm setup:env        # buat .env dari .env.example + secret acak (tidak menimpa .env yang ada)
                      # lalu isi DATABASE_URL & DIRECT_URL (Neon branch dev) di .env
docker compose up -d  # redis
pnpm db:deploy        # terapkan migrasi ke branch dev (pakai DIRECT_URL)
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
  - CI: dibuat oleh `pnpm neon:branch create ci-<run-id>`, dikirim via `E2E_DATABASE_URL`/`E2E_DIRECT_URL`, dihapus setelah selesai.
  - Lokal: isi `NEON_API_KEY` + `NEON_PROJECT_ID` di `.env`; test membuat `ci-local-*` lalu menghapusnya.
  - Redis untuk e2e memakai Testcontainers (butuh Docker).
- Migrasi ke branch `production` hanya dijalankan oleh CI setelah test lolos.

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
  `refresh_token` (httpOnly, Secure, SameSite=Lax, path `/api/v1/auth`) → FE memanggil `POST /api/v1/auth/refresh`
  dengan `credentials: 'include'`. Refresh token dirotasi; token lama yang dipakai ulang mencabut semua sesi.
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
