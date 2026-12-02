-- Kategori global dikelola admin:
-- 1. Kategori menu menjadi GLOBAL (bukan per warung). Data lama dipertahankan:
--    - satu kategori global per lower(btrim(name)) dari kategori per-warung yang ada; baris TERTUA
--      (created_at, lalu id) dipakai sebagai baris global, jadi id & ejaan huruf besar/kecilnya ikut;
--    - menu_items.category_id dipindah ke baris global tsb, baris per-warung lain dihapus;
--    - kolom shop_id + unique (shop_id, name) dihapus; nama unik tanpa membedakan huruf besar/kecil.
--    Daftar bawaan (Makanan utama … Lainnya) ditambahkan bila belum ada (nama sama → dilewati).
--    Urutan akhir: daftar bawaan sesuai urutannya, lalu kategori hasil data lama urut abjad, dan
--    "Lainnya" paling akhir. sort_order 1..n berurutan.
-- 2. Kategori warung: is_active + created_at/updated_at, nama unik tanpa membedakan huruf besar/kecil,
--    format slug kebab-case (maks. 40) dijaga CHECK.
-- 3. Gambar kategori menu (opsional): upload purpose CATEGORY_IMAGE + kolom image_asset_id.
-- Aman dijalankan di DB kosong maupun berisi data.

-- AlterEnum (nilai baru tidak dipakai di migrasi ini, jadi aman di transaksi yang sama)
ALTER TYPE "UploadPurpose" ADD VALUE 'CATEGORY_IMAGE';

-- ───────────── 1. Kategori menu global ─────────────

-- AlterTable (kolom baru; updated_at diisi dulu untuk baris lama, default dilepas di akhir)
ALTER TABLE "menu_categories" ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Pindahkan menu ke baris global (baris tertua per nama ternormalisasi).
UPDATE "menu_items" mi
SET "category_id" = m."global_id"
FROM (
  SELECT "id",
         first_value("id") OVER (
           PARTITION BY lower(btrim("name")) ORDER BY "created_at", "id"
         ) AS "global_id"
  FROM "menu_categories"
) m
WHERE mi."category_id" = m."id" AND m."id" <> m."global_id";

-- Hapus baris per-warung yang sudah tidak dirujuk (bukan baris tertua di kelompoknya).
DELETE FROM "menu_categories" c
USING (
  SELECT "id",
         row_number() OVER (PARTITION BY lower(btrim("name")) ORDER BY "created_at", "id") AS "rn"
  FROM "menu_categories"
) r
WHERE c."id" = r."id" AND r."rn" > 1;

UPDATE "menu_categories" SET "name" = btrim("name") WHERE "name" <> btrim("name");

-- DropForeignKey
ALTER TABLE "menu_categories" DROP CONSTRAINT "menu_categories_shop_id_fkey";

-- DropIndex
DROP INDEX "menu_categories_shop_id_name_key";

-- AlterTable
ALTER TABLE "menu_categories" DROP COLUMN "shop_id";

-- Nama unik tanpa membedakan huruf besar/kecil (ekspresi → tidak bisa ditulis di schema.prisma).
CREATE UNIQUE INDEX "menu_categories_name_lower_key" ON "menu_categories" (lower("name"));

ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_name_valid" CHECK (
  btrim("name") <> '' AND "name" = btrim("name")
);

-- Daftar bawaan (idempoten: nama yang sudah ada dilewati).
INSERT INTO "menu_categories" ("id", "name", "sort_order", "is_active", "created_at", "updated_at") VALUES
  ('c0mnucat0makananutama0001', 'Makanan utama', 1, true, now(), now()),
  ('c0mnucat0nasi000000000002', 'Nasi', 2, true, now(), now()),
  ('c0mnucat0miebakso00000003', 'Mie & bakso', 3, true, now(), now()),
  ('c0mnucat0camilan000000004', 'Camilan', 4, true, now(), now()),
  ('c0mnucat0minuman000000005', 'Minuman', 5, true, now(), now()),
  ('c0mnucat0pakethemat000006', 'Paket hemat', 6, true, now(), now()),
  ('c0mnucat0lainnya000000007', 'Lainnya', 7, true, now(), now())
ON CONFLICT ((lower("name"))) DO NOTHING;

-- Urutan: bawaan sesuai urutan, kategori lain urut abjad, "Lainnya" paling akhir.
UPDATE "menu_categories" c
SET "sort_order" = r."pos"
FROM (
  SELECT c2."id",
         row_number() OVER (
           ORDER BY coalesce(d."pos", 500), lower(c2."name"), c2."id"
         ) AS "pos"
  FROM "menu_categories" c2
  LEFT JOIN (
    VALUES ('makanan utama', 1), ('nasi', 2), ('mie & bakso', 3), ('camilan', 4),
           ('minuman', 5), ('paket hemat', 6), ('lainnya', 1000)
  ) AS d("name", "pos") ON d."name" = lower(c2."name")
) r
WHERE c."id" = r."id";

ALTER TABLE "menu_categories" ALTER COLUMN "updated_at" DROP DEFAULT;

-- CreateIndex
CREATE INDEX "menu_items_category_id_idx" ON "menu_items"("category_id");

-- Gambar kategori menu (opsional).
ALTER TABLE "menu_categories" ADD COLUMN "image_asset_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "menu_categories_image_asset_id_key" ON "menu_categories"("image_asset_id");

-- AddForeignKey
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_image_asset_id_fkey" FOREIGN KEY ("image_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ───────────── 2. Kategori warung dikelola admin ─────────────

-- AlterTable
ALTER TABLE "shop_categories" ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "shop_categories" ALTER COLUMN "updated_at" DROP DEFAULT;

CREATE UNIQUE INDEX "shop_categories_name_lower_key" ON "shop_categories" (lower("name"));

ALTER TABLE "shop_categories" ADD CONSTRAINT "shop_categories_slug_format" CHECK (
  "slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") <= 40
);
