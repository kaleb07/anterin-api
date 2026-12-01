-- Pengaturan operasional warung (M10): terima otomatis, "Siap dalam" bawaan, batas pesanan
-- berjalan, tutup sementara (istirahat dengan waktu berakhir) & hari libur / tutup lebih awal.

-- AlterTable
ALTER TABLE "shops" ADD COLUMN     "auto_accept" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "break_until" TIMESTAMP(3),
ADD COLUMN     "default_prep_minutes" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "max_active_orders" INTEGER;

-- CreateTable
CREATE TABLE "shop_holidays" (
    "id" TEXT NOT NULL,
    "shop_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "note" TEXT,
    "closes_early_minute" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shop_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shop_holidays_shop_id_date_key" ON "shop_holidays"("shop_id", "date");

-- AddForeignKey
ALTER TABLE "shop_holidays" ADD CONSTRAINT "shop_holidays_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shops"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ───────────── Guard tambahan (ditulis manual) ─────────────

ALTER TABLE "shops" ADD CONSTRAINT "shops_operations_valid" CHECK (
  "default_prep_minutes" IN (10, 15, 20, 30)
  AND ("max_active_orders" IS NULL OR "max_active_orders" BETWEEN 1 AND 50)
  -- break_until hanya bermakna saat istirahat.
  AND ("break_until" IS NULL OR "op_status" = 'BREAK')
);

ALTER TABLE "shop_holidays" ADD CONSTRAINT "shop_holidays_valid" CHECK (
  ("note" IS NULL OR char_length("note") BETWEEN 1 AND 60)
  AND ("closes_early_minute" IS NULL OR "closes_early_minute" BETWEEN 0 AND 1439)
);
