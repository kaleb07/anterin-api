import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '@/common/dto/pagination.dto';
import { IsTrimmedString } from '@/common/validators';
import { OrderCancelReason, OrderStatus } from '@/infrastructure/prisma/generated/enums';
import { LatLngDto } from '@/modules/addresses/dto/address.dto';
import { COURIER_STAGES, type CourierStage } from '@/common/types/courier-job';
import type { CourierOrderAction, OrderAction } from '../order-state-machine';

// ───────────── Input ─────────────

export class CheckoutItemDto {
  @ApiProperty()
  @IsString()
  menuItemId!: string;

  @ApiProperty({ minimum: 1, maximum: 50, example: 2 })
  @IsInt()
  @Min(1)
  @Max(50)
  qty!: number;

  @ApiPropertyOptional({ example: 'Saus dipisah', description: 'Catatan per menu' })
  @IsOptional()
  @IsTrimmedString(1, 100)
  note?: string;
}

/** 04b "Bayar" — semua harga dihitung ulang server; `expectedTotal` = total yang dilihat pelanggan. */
export class CheckoutDto {
  @ApiProperty()
  @IsString()
  shopId!: string;

  @ApiProperty({ type: [CheckoutItemDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Keranjang kosong.' })
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CheckoutItemDto)
  items!: CheckoutItemDto[];

  @ApiProperty({ description: 'Alamat antar tersimpan (12c)' })
  @IsString()
  addressId!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'Voucher pesanan, sama seperti quote: kosong = terhemat, null = tanpa voucher, id = pilihan',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  promoId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Voucher ongkir: kosong = terhemat, null = tanpa voucher, id = pilihan',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  deliveryPromoId?: string | null;

  @ApiProperty({
    example: 51000,
    description: 'Total di layar konfirmasi; beda → 409 ORDER_PRICE_CHANGED',
  })
  @IsInt()
  @Min(0)
  expectedTotal!: number;

  @ApiPropertyOptional({
    example: 'Pagar hijau, titip satpam',
    description: '"Catatan untuk kurir"',
  })
  @IsOptional()
  @IsTrimmedString(1, 200)
  courierNote?: string;

  @ApiPropertyOptional({
    example: 'Tanpa daun bawang',
    description: '"Catatan pesanan" untuk warung',
  })
  @IsOptional()
  @IsTrimmedString(1, 200)
  shopNote?: string;
}

export class CancelOrderDto {
  @ApiProperty({
    enum: OrderCancelReason,
    description: 'Salah pilih menu / Salah alamat / Mau ganti warung / Lainnya',
  })
  @IsIn(Object.values(OrderCancelReason))
  reason!: OrderCancelReason;

  @ApiPropertyOptional({ description: 'Wajib bila alasan "Lainnya"' })
  @ValidateIf((o: CancelOrderDto) => o.reason === 'OTHER' || o.note !== undefined)
  @IsTrimmedString(3, 200)
  note?: string;
}

export const PREP_MINUTES = [10, 15, 20, 30] as const;

export class AcceptOrderDto {
  @ApiProperty({ enum: PREP_MINUTES, example: 15, description: '"Siap dalam"' })
  @IsIn(PREP_MINUTES)
  prepMinutes!: (typeof PREP_MINUTES)[number];
}

/** M13 "Menu habis → Hapus & lanjutkan". */
export class RemoveItemsDto {
  @ApiProperty({ type: [String], description: 'id baris pesanan (items[].id) yang habis' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  itemIds!: string[];

  @ApiPropertyOptional({
    description:
      'true = hanya hitung pratinjau ("Dikembalikan ke saldo pelanggan", "Pendapatan warung jadi")',
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'Keterangan (opsional)' })
  @IsOptional()
  @IsTrimmedString(1, 200)
  note?: string;
}

export class RemoveItemsResponse {
  @ApiProperty({ example: 24000, description: 'Dikembalikan ke saldo pelanggan' }) refund!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ example: 7200, description: 'Pendapatan warung jadi' }) merchantEarning!: number;
  @ApiProperty({ type: [String] }) removedItemIds!: string[];
}

export class RejectOrderDto {
  @ApiProperty({ example: 'Bahan habis' })
  @IsTrimmedString(3, 200)
  reason!: string;
}

/** "Ambil pesanan" (K02) — kurir mencentang semua item aktif + foto bukti jemput. */
export class CourierPickupOrderDto {
  @ApiProperty({ description: 'publicId foto bukti jemput (purpose PICKUP_PROOF)' })
  @IsString()
  proofPublicId!: string;

  @ApiProperty({
    type: [String],
    description:
      'id baris pesanan (items[].id) yang sudah dicek — harus semua item yang tidak dihapus',
  })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  checkedItemIds!: string[];
}

/** "Serahkan" (K02) — foto bukti serah terima opsional. */
export class CourierDeliverOrderDto {
  @ApiPropertyOptional({ description: 'publicId foto bukti serah terima (purpose DELIVERY_PROOF)' })
  @IsOptional()
  @IsString()
  proofPublicId?: string;
}

export const CUSTOMER_TABS = ['ACTIVE', 'DONE', 'CANCELLED'] as const;
export const MERCHANT_TABS = ['NEW', 'IN_PROGRESS', 'READY', 'DONE', 'CANCELLED'] as const;
export const COURIER_TABS = ['ACTIVE', 'DONE'] as const;

export class CustomerOrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: CUSTOMER_TABS,
    description: 'Riwayat (06): Berjalan / Selesai / Dibatalkan',
  })
  @IsOptional()
  @IsIn(CUSTOMER_TABS)
  tab?: (typeof CUSTOMER_TABS)[number];
}

export class MerchantOrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: MERCHANT_TABS,
    default: 'NEW',
    description: 'M02: Baru / Diproses / Siap diambil / …',
  })
  @IsOptional()
  @IsIn(MERCHANT_TABS)
  tab: (typeof MERCHANT_TABS)[number] = 'NEW';
}

export class CourierOrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: COURIER_TABS, default: 'ACTIVE' })
  @IsOptional()
  @IsIn(COURIER_TABS)
  tab: (typeof COURIER_TABS)[number] = 'ACTIVE';
}

// ───────────── Respons ─────────────

export class OrderItemResponse {
  @ApiProperty({ description: 'id baris pesanan (dipakai hapus item & laporan kendala)' })
  id!: string;
  @ApiProperty() menuItemId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() qty!: number;
  @ApiProperty({ description: 'Harga normal' }) unitPrice!: number;
  @ApiProperty({ description: 'Setelah harga spesial' }) effectiveUnitPrice!: number;
  @ApiProperty() lineTotal!: number;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ description: 'Dihapus warung (menu habis) — tidak dihitung di total' })
  removed!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Foto menu saat ini (CDN, 240 px); null bila menu tanpa foto',
  })
  photoUrl!: string | null;
}

export class OrderShopResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Bakmi Jaya', description: 'Nama warung saat pesanan dibuat' })
  name!: string;
  @ApiProperty({ example: 'Jl. Dipatiukur No. 12, Coblong', description: 'Alamat warung saat ini' })
  address!: string;
  @ApiProperty({ type: LatLngDto, description: 'Titik jemput (marker warung di peta lacak)' })
  location!: LatLngDto;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Foto profil warung (foto akun pemilik, CDN); null → inisial',
  })
  logoUrl!: string | null;
}

export class OrderDeliveryResponse {
  @ApiProperty({ nullable: true, type: String, example: 'Rumah' }) label!: string | null;
  @ApiProperty() address!: string;
  @ApiProperty({ nullable: true, type: String }) detail!: string | null;
  @ApiProperty() receiverName!: string;
  @ApiProperty() receiverPhone!: string;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
  @ApiProperty({ nullable: true, type: String }) courierNote!: string | null;
  @ApiProperty({ example: 1.2 }) distanceKm!: number;
}

export class OrderCourierResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Andi P.' }) name!: string;
  @ApiProperty({ example: 'Honda Beat' }) vehicle!: string;
  @ApiProperty({ example: 'D 4821 XY' }) plate!: string;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 4.8,
    description: 'Rata-rata rating kurir',
  })
  rating!: number | null;
  @ApiProperty({ nullable: true, type: String, description: 'Untuk tombol telepon' }) phone!:
    string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Foto profil (null → inisial)' })
  avatarUrl!: string | null;
}

export class OrderTimelineStep {
  @ApiProperty({
    enum: ['CREATED', 'ACCEPTED', 'COOKING', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
  })
  step!: string;
  @ApiProperty({ example: 'Diterima warung' }) label!: string;
  @ApiProperty({ nullable: true, type: Date }) at!: Date | null;
}

export class OrderEtaResponse {
  @ApiProperty({ description: 'Estimasi tiba paling cepat' }) earliest!: Date;
  @ApiProperty({ description: 'Estimasi tiba paling lambat' }) latest!: Date;
}

export class OrderPaymentResponse {
  @ApiProperty() originalSubtotal!: number;
  @ApiProperty({ description: '"Subtotal" (setelah harga spesial)' }) subtotal!: number;
  @ApiProperty() itemDiscount!: number;
  @ApiProperty({ nullable: true, type: String, example: 'Diskon 10%' }) promoTitle!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Gratis ongkir' })
  deliveryPromoTitle!: string | null;
  @ApiProperty() deliveryFee!: number;
  @ApiProperty() deliveryDiscount!: number;
  @ApiProperty({ example: 51000 }) total!: number;
  @ApiProperty({ enum: ['BALANCE'], description: '"Dibayar dengan saldo"' }) method!: 'BALANCE';
}

class OrderBase {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'ANT-2392' }) code!: string;
  @ApiProperty({ enum: OrderStatus }) status!: OrderStatus;
  @ApiProperty({ example: 'Menunggu warung' }) statusLabel!: string;
  @ApiProperty({ type: [OrderItemResponse] }) items!: OrderItemResponse[];
  @ApiProperty({ nullable: true, type: String }) shopNote!: string | null;
  @ApiProperty({ nullable: true, enum: OrderCancelReason }) cancelReason!: OrderCancelReason | null;
  @ApiProperty({ nullable: true, type: String }) cancelNote!: string | null;
  @ApiProperty({ nullable: true, type: Date }) cancelledAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

/** Pelanggan (04c, 05c, 05g, 06c, 06d). */
export class OrderResponse extends OrderBase {
  @ApiProperty({ description: 'Aksi yang bisa dilakukan peran ini sekarang (tombol FE)' })
  actions!: OrderAction[];
  @ApiProperty({ type: OrderShopResponse }) shop!: OrderShopResponse;
  @ApiProperty({ type: OrderDeliveryResponse }) delivery!: OrderDeliveryResponse;
  @ApiProperty({ type: OrderPaymentResponse }) payment!: OrderPaymentResponse;
  @ApiProperty({ nullable: true, type: OrderCourierResponse })
  courier!: OrderCourierResponse | null;
  @ApiProperty({ description: '"Batalkan pesanan" tampil (hanya sebelum mulai dimasak)' })
  canCancel!: boolean;
  @ApiProperty({ description: 'Batas warung merespons (5 menit)' }) merchantDeadline!: Date;
  @ApiProperty({ nullable: true, type: OrderEtaResponse }) eta!: OrderEtaResponse | null;
  @ApiProperty({ type: [OrderTimelineStep] }) timeline!: OrderTimelineStep[];
}

/** Ulasan pelanggan untuk pesanan ini (warung) — tampil di riwayat & detail pesanan merchant. */
export class MerchantOrderReviewResponse {
  @ApiProperty({ example: 5 }) rating!: number;
  @ApiProperty({ type: [String], example: ['Enak', 'Porsi pas'] }) tags!: string[];
  @ApiProperty({ nullable: true, type: String }) comment!: string | null;
  @ApiProperty({ nullable: true, type: String }) reply!: string | null;
  @ApiProperty() createdAt!: Date;
}

/** Warung (M01–M03, M16, M17). */
export class MerchantOrderResponse extends OrderBase {
  @ApiProperty({ description: 'Aksi yang bisa dilakukan peran ini sekarang (tombol FE)' })
  actions!: OrderAction[];
  @ApiProperty({ example: 'Laras W.' }) customerName!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Foto profil pelanggan; null → inisial',
  })
  customerAvatarUrl!: string | null;
  @ApiProperty() subtotal!: number;
  @ApiProperty({ description: 'Diskon promo warung' }) itemDiscount!: number;
  @ApiProperty({ example: 10 }) commissionPct!: number;
  @ApiProperty({ example: 5900, description: '"Komisi Antarin 10%"' }) commission!: number;
  @ApiProperty({ example: 53100, description: '"Masuk ke saldo warung" / "Pendapatanmu"' })
  merchantEarning!: number;
  @ApiProperty({ nullable: true, type: Number }) prepMinutes!: number | null;
  @ApiProperty({ description: 'Hitung mundur "Sisa 02:40"' }) merchantDeadline!: Date;
  @ApiProperty({ nullable: true, type: OrderCourierResponse })
  courier!: OrderCourierResponse | null;
  @ApiProperty({ nullable: true, type: Date }) acceptedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) cookingAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) readyAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) pickedUpAt!: Date | null;
  @ApiProperty({
    nullable: true,
    type: MerchantOrderReviewResponse,
    description: 'Ulasan pelanggan; null bila belum diulas',
  })
  review!: MerchantOrderReviewResponse | null;
}

/** Langkah timeline kurir (K02/K04/K13); `place` = warung / alamat singkat. */
export class CourierTimelineStep {
  @ApiProperty({
    enum: ['CREATED', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'],
  })
  step!: string;
  @ApiProperty({ example: 'Diambil' }) label!: string;
  @ApiProperty({ nullable: true, type: Date }) at!: Date | null;
  @ApiProperty({ nullable: true, type: String, example: 'Bakmi Jaya' }) place!: string | null;
}

/** Foto bukti kurir — URL privat bertanda tangan (±10 menit). */
export class CourierProofResponse {
  @ApiProperty({ enum: ['PICKUP', 'DELIVERY'] }) kind!: 'PICKUP' | 'DELIVERY';
  @ApiProperty() url!: string;
  @ApiProperty({ nullable: true, type: Date }) at!: Date | null;
}

/** Ulasan pelanggan untuk kurir pada pekerjaan ini (K04). */
export class CourierJobReviewResponse {
  @ApiProperty({ example: 5 }) rating!: number;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Rating kurir tidak punya komentar saat ini → selalu null',
  })
  comment!: string | null;
  @ApiProperty({ type: [String], example: ['Ramah', 'Cepat'] }) tags!: string[];
  @ApiProperty({ example: 'Sinta R.' }) customerName!: string;
}

export class CourierOrderPickupResponse {
  @ApiProperty() shopName!: string;
  @ApiProperty() address!: string;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
  @ApiProperty({ nullable: true, type: String, description: 'Telepon warung' }) phone!:
    string | null;
}

/** Kurir (K02, K04). */
export class CourierOrderResponse extends OrderBase {
  @ApiProperty({
    description: 'ARRIVED_PICKUP → PICK_UP (saat READY) → ARRIVED_DROP → DELIVER',
  })
  actions!: CourierOrderAction[];
  @ApiProperty({ enum: COURIER_STAGES }) stage!: CourierStage;
  @ApiProperty({ type: CourierOrderPickupResponse }) pickup!: CourierOrderPickupResponse;
  @ApiProperty({ type: OrderDeliveryResponse }) delivery!: OrderDeliveryResponse;
  @ApiProperty({ example: 6000 }) deliveryFee!: number;
  @ApiProperty({ example: 10 }) courierCutPct!: number;
  @ApiProperty({ example: 5400, description: '"Pendapatanmu" (Rp0 bila pesanan dibatalkan)' })
  courierEarning!: number;
  @ApiProperty({ nullable: true, type: Date, description: 'Warung menandai siap diambil' })
  readyAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) arrivedAtPickupAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) pickedUpAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) arrivedAtDropAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) deliveredAt!: Date | null;
  @ApiProperty({ type: [CourierTimelineStep] }) timeline!: CourierTimelineStep[];
  @ApiProperty({ type: [CourierProofResponse] }) proofs!: CourierProofResponse[];
  @ApiProperty({ nullable: true, type: CourierJobReviewResponse })
  review!: CourierJobReviewResponse | null;
  @ApiProperty({ nullable: true, type: String, description: 'Foto profil pelanggan (kontak)' })
  customerAvatarUrl!: string | null;
}

export class MerchantOrdersOverview {
  @ApiProperty({ description: 'Jumlah per tab (badge M02)' })
  counts!: { new: number; inProgress: number; ready: number };
  @ApiProperty({ type: [MerchantOrderResponse], description: 'Kartu "Pesanan baru" (M01)' })
  incoming!: MerchantOrderResponse[];
  @ApiProperty({
    type: [MerchantOrderResponse],
    description: 'Banner "dibatalkan pelanggan" (M01/M16) yang belum ditutup',
  })
  cancelledByCustomer!: MerchantOrderResponse[];
  @ApiProperty({ description: '"Penjualan hari ini" (WIB)' })
  today!: { sales: number; orders: number };
}
