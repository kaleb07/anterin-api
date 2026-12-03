-- Foto profil user (semua peran, termasuk admin): aset upload purpose AVATAR, publik via CDN.
-- Hanya menambah kolom nullable; aman untuk data yang ada. Aset dihapus → kolom jadi NULL.

-- AlterTable
ALTER TABLE "users" ADD COLUMN "avatar_asset_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "users_avatar_asset_id_key" ON "users"("avatar_asset_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_avatar_asset_id_fkey" FOREIGN KEY ("avatar_asset_id") REFERENCES "uploaded_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
