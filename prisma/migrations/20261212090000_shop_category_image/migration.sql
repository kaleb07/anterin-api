-- Gambar kategori warung (opsional): ikon filter beranda pelanggan. Memakai upload purpose
-- CATEGORY_IMAGE yang sama dengan kategori menu (admin, publik via CDN). Hanya menambah kolom
-- nullable; aman untuk data yang ada.

-- AlterTable
ALTER TABLE "shop_categories" ADD COLUMN "image_asset_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "shop_categories_image_asset_id_key" ON "shop_categories"("image_asset_id");

-- AddForeignKey
ALTER TABLE "shop_categories" ADD CONSTRAINT "shop_categories_image_asset_id_fkey" FOREIGN KEY ("image_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
