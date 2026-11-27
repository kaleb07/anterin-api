-- Wilayah kerja kurir (task.md Fase 3, desain 10b/K14): 1 utama + maks 2 tambahan.

-- Layanan & badge "Butuh kurir" per area
ALTER TABLE "service_areas" ADD COLUMN "needs_couriers" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "serves_food" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "serves_parcel" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "courier_work_areas" (
    "courier_id" TEXT NOT NULL,
    "area_id" TEXT NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_work_areas_pkey" PRIMARY KEY ("courier_id","area_id")
);

CREATE INDEX "courier_work_areas_area_id_idx" ON "courier_work_areas"("area_id");

ALTER TABLE "courier_work_areas" ADD CONSTRAINT "courier_work_areas_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "courier_work_areas" ADD CONSTRAINT "courier_work_areas_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Tepat satu wilayah utama per kurir.
CREATE UNIQUE INDEX "courier_work_areas_one_primary" ON "courier_work_areas" ("courier_id") WHERE "is_primary";

-- Pindahkan data lama (area pertama = utama, maks 3 area).
INSERT INTO "courier_work_areas" ("courier_id", "area_id", "is_primary")
SELECT "user_id", "area_id", rn = 1
FROM (
  SELECT "user_id", "area_id", row_number() OVER (PARTITION BY "user_id" ORDER BY "area_id") AS rn
  FROM "courier_service_areas"
) t
WHERE rn <= 3;

ALTER TABLE "courier_service_areas" DROP CONSTRAINT "courier_service_areas_area_id_fkey";
ALTER TABLE "courier_service_areas" DROP CONSTRAINT "courier_service_areas_user_id_fkey";
DROP TABLE "courier_service_areas";

-- Data awal sesuai task.md & desain 10b: 5 area aktif Bandung + Jatinangor nonaktif.
UPDATE "service_areas" SET "serves_parcel" = false WHERE "name" = 'Cidadap';
UPDATE "service_areas" SET "needs_couriers" = true WHERE "name" IN ('Cicendo', 'Bandung Wetan');
-- Area dari desain lama yang tidak ada di data awal: hapus bila belum dipakai, selain itu nonaktifkan.
DELETE FROM "service_areas" s
WHERE s."name" IN ('Sumur Bandung', 'Lengkong')
  AND NOT EXISTS (SELECT 1 FROM "courier_work_areas" w WHERE w."area_id" = s."id");
UPDATE "service_areas" SET "active" = false WHERE "name" IN ('Sumur Bandung', 'Lengkong');
