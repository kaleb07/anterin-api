-- Voucher ongkir terpisah dari voucher pesanan (1 ongkir + 1 pesanan per pesanan).
ALTER TABLE "orders" ADD COLUMN "delivery_promo_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "delivery_promo_title" TEXT;
