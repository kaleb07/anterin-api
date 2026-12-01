-- Daftar tunggu area (01d "Kabari saya saat tersedia"): satu titik per pelanggan. Saat area aktif
-- (baru/diaktifkan/digeser) memuat titik ini, pelanggan diberi notifikasi in-app `area.available`
-- sekali (`notified_at`). Titik disimpan sebagai geometry 4326 (sama dengan service_areas.polygon)
-- agar ST_Contains memakai indeks GIST.

-- CreateTable
CREATE TABLE "area_waitlist" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "location" geometry(Point,4326) NOT NULL,
    "label" TEXT,
    "notified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "area_waitlist_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "area_waitlist_user_id_key" ON "area_waitlist"("user_id");

-- CreateIndex
CREATE INDEX "area_waitlist_location_gist" ON "area_waitlist" USING GIST ("location");

-- AddForeignKey
ALTER TABLE "area_waitlist" ADD CONSTRAINT "area_waitlist_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

ALTER TABLE "area_waitlist" ADD CONSTRAINT "area_waitlist_valid" CHECK (
  ("label" IS NULL OR char_length("label") BETWEEN 1 AND 120)
  AND ST_Y("location") BETWEEN -90 AND 90
  AND ST_X("location") BETWEEN -180 AND 180
);
