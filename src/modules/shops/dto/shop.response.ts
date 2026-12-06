import { ApiProperty } from '@nestjs/swagger';
import { ShopOperationalStatus } from '@/infrastructure/prisma/generated/enums';
import { LatLngDto } from '@/modules/addresses/dto/address.dto';
import { PageMetaDto } from '@/common/dto/pagination.dto';

export class ShopCategoryResponse {
  @ApiProperty({ example: 'mie-bakso' }) slug!: string;
  @ApiProperty({ example: 'Mie & bakso' }) name!: string;
}

/** Kategori warung aktif untuk filter beranda (GET /shop-categories) — dengan ikon. */
export class ShopCategoryOptionResponse extends ShopCategoryResponse {
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Gambar kategori (CDN, SVG dikirim sebagai PNG), null bila belum ada',
  })
  imageUrl!: string | null;
}

export class OpenStateResponse {
  @ApiProperty() isOpen!: boolean;
  @ApiProperty({
    enum: ['INACTIVE', 'MANUAL_CLOSED', 'BREAK', 'HOLIDAY', 'OUTSIDE_HOURS', 'NO_SCHEDULE'],
    nullable: true,
    description: 'HOLIDAY = hari libur warung / sudah tutup lebih awal hari ini',
  })
  reason!: string | null;
  @ApiProperty({
    nullable: true,
    type: Date,
    description: 'Bila buka: kapan tutup (termasuk tutup lebih awal karena hari libur)',
  })
  closesAt!: Date | null;
  @ApiProperty({
    description:
      'Buka karena merchant membuka manual di luar jam operasional (sampai ditutup manual)',
  })
  manual!: boolean;
  @ApiProperty({
    nullable: true,
    type: Date,
    description:
      'Untuk label "Tutup · buka 08.00" (melewati hari libur). Saat "tutup sementara": akhir istirahat.',
  })
  nextOpenAt!: Date | null;
  @ApiProperty({
    description:
      'Warung sedang ramai (pesanan berjalan ≥ batas warung): checkout baru ditolak 409 SHOP_BUSY. Tidak mengubah isOpen.',
  })
  busy!: boolean;
}

export class RatingResponse {
  @ApiProperty({ example: 4.7, nullable: true, type: Number }) average!: number | null;
  @ApiProperty({ example: 1200 }) count!: number;
}

export class ShopHoursResponse {
  @ApiProperty() dayOfWeek!: number;
  @ApiProperty({ example: '08:00' }) open!: string;
  @ApiProperty({ example: '21:00' }) close!: string;
}

export class ShopListResponse {
  @ApiProperty({ type: () => [ShopListItemResponse] }) items!: ShopListItemResponse[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
  @ApiProperty({ description: 'Jumlah warung buka dalam hasil (layar 02 "11 warung buka")' })
  openCount!: number;
}

export class MenuItemResponse {
  @ApiProperty() id!: string;
  @ApiProperty() categoryId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ example: 27500, description: 'Harga normal (integer rupiah)' }) price!: number;
  @ApiProperty({ nullable: true, type: String }) photoUrl!: string | null;
  @ApiProperty({ description: 'false = label "Habis"' }) isAvailable!: boolean;
  @ApiProperty() isRecommended!: boolean;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Harga spesial yang sedang berlaku (harga normal tampil dicoret)',
  })
  specialPrice!: number | null;
  @ApiProperty({ nullable: true, type: String }) specialPromoTitle!: string | null;
  @ApiProperty({ nullable: true, type: Date }) specialEndsAt!: Date | null;
}

/** Kelompok menu per kategori GLOBAL (hanya kategori yang berisi menu warung ini). */
export class MenuCategoryResponse {
  @ApiProperty({ description: 'Id kategori menu global' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Urutan global (diatur admin)' }) sortOrder!: number;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Gambar kategori (CDN), null bila belum ada',
  })
  imageUrl!: string | null;
  @ApiProperty({ type: [MenuItemResponse] }) items!: MenuItemResponse[];
}

/** Pilihan kategori menu untuk merchant (kategori global aktif). */
export class MenuCategoryOptionResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Minuman' }) name!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Gambar kategori (CDN), null bila belum ada',
  })
  imageUrl!: string | null;
}

export class ShopPromoSummaryResponse {
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: ['PCT', 'NOMINAL'] }) type!: 'PCT' | 'NOMINAL';
  @ApiProperty({ nullable: true, type: Number }) percent!: number | null;
  @ApiProperty({ nullable: true, type: Number }) amount!: number | null;
  @ApiProperty({ nullable: true, type: Number }) maxDiscount!: number | null;
  @ApiProperty() minSubtotal!: number;
  @ApiProperty({ enum: ['ALL', 'SELECTED'] }) scope!: 'ALL' | 'SELECTED';
  @ApiProperty() stackWithSpecialPrice!: boolean;
  @ApiProperty() endsAt!: Date;
}

export class ShopListItemResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: [ShopCategoryResponse] }) categories!: ShopCategoryResponse[];
  @ApiProperty({ example: 1.2 }) distanceKm!: number;
  @ApiProperty({ type: RatingResponse }) rating!: RatingResponse;
  @ApiProperty({ nullable: true, type: String }) bannerUrl!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Foto profil warung (foto akun pemilik, CDN); null → inisial',
  })
  logoUrl!: string | null;
  @ApiProperty({ type: OpenStateResponse }) openState!: OpenStateResponse;
  @ApiProperty() isFavorite!: boolean;
  @ApiProperty({ nullable: true, type: String, example: 'Diskon 20% menu pilihan' })
  promoTitle!: string | null;
  @ApiProperty({
    example: 28,
    description:
      'Estimasi tiba (menit): waktu siap bawaan warung + perkiraan perjalanan dari jarak',
  })
  etaMinutes!: number;
  @ApiProperty({ type: [ShopPromoSummaryResponse], description: 'Promo keranjang yang berlaku' })
  promos!: ShopPromoSummaryResponse[];
  @ApiProperty({
    type: [MenuItemResponse],
    description:
      'Cuplikan ≤ 10 menu tersedia (rekomendasi dulu). Hanya di GET /shops; [] di tempat lain.',
  })
  menuPreview!: MenuItemResponse[];
}

export class ShopDetailResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty() address!: string;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
  @ApiProperty({ type: [ShopCategoryResponse] }) categories!: ShopCategoryResponse[];
  @ApiProperty({ type: [ShopHoursResponse] }) hours!: ShopHoursResponse[];
  @ApiProperty({ type: RatingResponse }) rating!: RatingResponse;
  @ApiProperty({ nullable: true, type: String }) bannerUrl!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Foto profil warung (foto akun pemilik, CDN); null → inisial',
  })
  logoUrl!: string | null;
  @ApiProperty({ type: OpenStateResponse }) openState!: OpenStateResponse;
  @ApiProperty({ nullable: true, type: Number }) distanceKm!: number | null;
  @ApiProperty() isFavorite!: boolean;
  @ApiProperty({ type: [MenuItemResponse], description: 'Bagian "Rekomendasi"' })
  recommended!: MenuItemResponse[];
  @ApiProperty({ type: [ShopPromoSummaryResponse], description: '"Diskon untukmu"' })
  promos!: ShopPromoSummaryResponse[];
  @ApiProperty({ type: [MenuCategoryResponse] }) menu!: MenuCategoryResponse[];
}

export class ShopSettingsResponse {
  @ApiProperty({ description: 'Terima pesanan baru otomatis' }) autoAccept!: boolean;
  @ApiProperty({ enum: [10, 15, 20, 30], description: '"Siap dalam" untuk terima otomatis' })
  defaultPrepMinutes!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    minimum: 1,
    maximum: 50,
    description: 'Maks. pesanan berjalan (baru/diterima/dimasak); null = tanpa batas',
  })
  maxActiveOrders!: number | null;
  @ApiProperty({
    nullable: true,
    type: Date,
    description: '"Tutup sementara" berakhir (buka otomatis); null = tidak sedang tutup sementara',
  })
  breakUntil!: Date | null;
}

export class ShopHolidayResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: '2026-12-25', description: 'Tanggal WIB' }) date!: string;
  @ApiProperty({ nullable: true, type: String, example: 'Natal' }) note!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '15:00',
    description: 'WIB. null = tutup seharian',
  })
  closesEarlyAt!: string | null;
}

/** Tampilan merchant (M10): termasuk status aktif & status manual. */
export class MerchantShopResponse extends ShopDetailResponse {
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ enum: ShopOperationalStatus }) opStatus!: ShopOperationalStatus;
  @ApiProperty({ type: ShopSettingsResponse }) settings!: ShopSettingsResponse;
  @ApiProperty({ type: [ShopHolidayResponse], description: 'Hari libur mendatang (maks. 10)' })
  holidays!: ShopHolidayResponse[];
}

// ───────────── "Pilihan terlaris" (01) ─────────────

export class BestSellerShopRefResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ example: 1.2, description: 'Jarak garis lurus (km, 1 desimal)' })
  distanceKm!: number;
  @ApiProperty({ type: RatingResponse }) rating!: RatingResponse;
  @ApiProperty({ description: 'Sama dengan `openState.isOpen` warung' }) isOpen!: boolean;
  @ApiProperty({ nullable: true, type: String, example: 'Diskon 20% menu pilihan' })
  promoTitle!: string | null;
}

export class BestSellerMenuItemResponse {
  @ApiProperty() menuItemId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true, type: String }) photoUrl!: string | null;
  @ApiProperty({ example: 27500, description: 'Harga normal (integer rupiah)' }) price!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Harga spesial yang sedang berlaku (harga normal tampil dicoret)',
  })
  specialPrice!: number | null;
  @ApiProperty({ nullable: true, type: String }) specialPromoTitle!: string | null;
  @ApiProperty({ description: 'false = label "Habis"' }) isAvailable!: boolean;
  @ApiProperty({
    example: 128,
    description: '"X terjual": Σ qty pada pesanan selesai dalam `windowDays` (0 = cadangan)',
  })
  soldCount!: number;
  @ApiProperty({ type: BestSellerShopRefResponse }) shop!: BestSellerShopRefResponse;
}

export class BestSellerShopResponse extends ShopListItemResponse {
  @ApiProperty({
    example: 42,
    description: '"X terjual": jumlah pesanan selesai dalam `windowDays` (0 = cadangan)',
  })
  soldCount!: number;
}

export class BestSellersResponse {
  @ApiProperty({ example: 30, description: 'Jendela hitung "X terjual" (hari)' })
  windowDays!: number;
  @ApiProperty({ type: [BestSellerMenuItemResponse], description: 'Tab "Menu"' })
  menu!: BestSellerMenuItemResponse[];
  @ApiProperty({ type: [BestSellerShopResponse], description: 'Tab "Warung"' })
  shops!: BestSellerShopResponse[];
}
