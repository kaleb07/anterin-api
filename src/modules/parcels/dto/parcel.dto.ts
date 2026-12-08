import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '@/common/dto/pagination.dto';
import { IsIndonesianPhone, IsTrimmedString } from '@/common/validators';
import {
  ParcelCancelReason,
  ParcelGoodsType,
  ParcelSize,
  ParcelStatus,
} from '@/infrastructure/prisma/generated/enums';
import { LatLngDto } from '@/modules/addresses/dto/address.dto';
import { COURIER_STAGES, type CourierStage } from '@/common/types/courier-job';
import {
  CourierJobReviewResponse,
  CourierProofResponse,
  CourierTimelineStep,
  OrderCourierResponse,
  OrderEtaResponse,
} from '@/modules/orders/dto/order.dto';
import type { CourierParcelAction, ParcelAction } from '../parcel-rules';

// ───────────── Input ─────────────

/** Titik jemput/tujuan (05b): alamat tersimpan ATAU ketik/pilih lewat peta. */
export class ParcelPointDto {
  @ApiPropertyOptional({ description: 'Alamat tersimpan (12c). Bila diisi, field lain diabaikan.' })
  @IsOptional()
  @IsString()
  addressId?: string;

  @ApiPropertyOptional({ example: 'Jl. Ganesha No. 10, Coblong' })
  @ValidateIf((o: ParcelPointDto) => !o.addressId)
  @IsTrimmedString(5, 255)
  address?: string;

  @ApiPropertyOptional({ example: 'Gedung Labtek V, lantai 2' })
  @IsOptional()
  @IsTrimmedString(0, 255)
  detail?: string;

  @ApiPropertyOptional({ type: LatLngDto })
  @ValidateIf((o: ParcelPointDto) => !o.addressId)
  @ValidateNested()
  @Type(() => LatLngDto)
  location?: LatLngDto;
}

const SIZES = Object.values(ParcelSize);

export class ParcelQuoteDto {
  @ApiProperty({ type: ParcelPointDto })
  @ValidateNested()
  @Type(() => ParcelPointDto)
  pickup!: ParcelPointDto;

  @ApiProperty({ type: ParcelPointDto })
  @ValidateNested()
  @Type(() => ParcelPointDto)
  drop!: ParcelPointDto;

  @ApiProperty({ enum: ParcelSize })
  @IsIn(SIZES)
  size!: ParcelSize;

  @ApiProperty({
    example: 2,
    description: 'Berat (kg, bulat). Maks: Kecil 5, Sedang 10, Besar 20.',
  })
  @IsInt()
  @Min(1)
  @Max(20)
  weightKg!: number;
}

/** 05e "Bayar & cari kurir". */
export class CreateParcelDto extends ParcelQuoteDto {
  @ApiProperty({ example: 'Rina Wulandari' })
  @IsTrimmedString(2, 100)
  receiverName!: string;

  @IsIndonesianPhone({ mobileOnly: true })
  receiverPhone!: string;

  @ApiPropertyOptional({ example: 'Rumah cat hijau, sebelah warung' })
  @IsOptional()
  @IsTrimmedString(1, 200)
  courierNote?: string;

  @ApiProperty({ enum: ParcelGoodsType, description: 'Isi paket' })
  @IsIn(Object.values(ParcelGoodsType))
  goodsType!: ParcelGoodsType;

  @ApiPropertyOptional({ description: 'Wajib bila isi paket "Lainnya"' })
  @ValidateIf((o: CreateParcelDto) => o.goodsType === 'OTHER' || o.goodsNote !== undefined)
  @IsTrimmedString(3, 100)
  goodsNote?: string;

  @ApiProperty({ example: true, description: 'Centang "Paket tidak berisi barang terlarang"' })
  @IsBoolean()
  @Equals(true, { message: 'Lengkapi persetujuan isi paket.' })
  prohibitedItemsConsent!: boolean;

  @ApiProperty({
    example: 18000,
    description: 'Total ongkir di layar; beda → 409 ORDER_PRICE_CHANGED',
  })
  @IsInt()
  @Min(0)
  expectedTotal!: number;
}

export class CancelParcelDto {
  @ApiProperty({
    enum: ParcelCancelReason,
    description: 'Salah alamat / Barang belum siap / Kurir terlalu lama / Lainnya',
  })
  @IsIn(Object.values(ParcelCancelReason))
  reason!: ParcelCancelReason;

  @ApiPropertyOptional({ description: 'Wajib bila "Lainnya"' })
  @ValidateIf((o: CancelParcelDto) => o.reason === 'OTHER' || o.note !== undefined)
  @IsTrimmedString(3, 200)
  note?: string;
}

export class PickupParcelDto {
  @ApiProperty({ description: 'publicId foto bukti jemput (purpose PICKUP_PROOF)' })
  @IsString()
  proofPublicId!: string;
}

export class DeliverParcelDto {
  @ApiProperty({ example: '4827', description: 'PIN yang disebutkan penerima' })
  @Matches(/^\d{4}$/, { message: 'PIN 4 digit.' })
  pin!: string;

  @ApiPropertyOptional({ description: 'publicId foto bukti serah terima (purpose DELIVERY_PROOF)' })
  @IsOptional()
  @IsString()
  proofPublicId?: string;
}

export const COURIER_PARCEL_TABS = ['ACTIVE', 'DONE'] as const;

export class CourierParcelsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: COURIER_PARCEL_TABS, default: 'ACTIVE' })
  @IsOptional()
  @IsIn(COURIER_PARCEL_TABS)
  tab: (typeof COURIER_PARCEL_TABS)[number] = 'ACTIVE';
}

// ───────────── Respons ─────────────

export class ParcelSizeOption {
  @ApiProperty({ enum: ParcelSize }) size!: ParcelSize;
  @ApiProperty({ example: 'Sedang' }) label!: string;
  @ApiProperty({ example: '40×30×20 cm' }) dimensions!: string;
  @ApiProperty({ example: 10 }) maxKg!: number;
  @ApiProperty() hint!: string;
  @ApiProperty({ example: 18000, description: 'Tarif dasar' }) baseFee!: number;
}

export class ParcelOptionsResponse {
  @ApiProperty({ type: [ParcelSizeOption] }) sizes!: ParcelSizeOption[];
  @ApiProperty({ example: 3, description: 'Berat termasuk tarif dasar (kg)' }) freeKg!: number;
  @ApiProperty({ example: 1000, description: 'Tambahan per kg di atas freeKg' })
  perKgAbove!: number;
  @ApiProperty({ description: 'Pilihan isi paket' }) goodsTypes!: {
    value: ParcelGoodsType;
    label: string;
  }[];
}

export class ParcelQuoteArea {
  @ApiProperty({
    description: 'false = kiriman ditolak (AREA_UNAVAILABLE / AREA_INACTIVE / AREA_CLOSED)',
  })
  ok!: boolean;
  @ApiProperty({ nullable: true, enum: ['PICKUP', 'DROP'] }) point!: 'PICKUP' | 'DROP' | null;
  @ApiProperty({ nullable: true, enum: ['OUTSIDE', 'INACTIVE', 'SERVICE_UNAVAILABLE', 'CLOSED'] })
  reason!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Area titik jemput' }) id!:
    string | null;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
  @ApiProperty({ nullable: true, type: Date }) nextOpenAt!: Date | null;
  @ApiProperty({ description: 'Ongkir memakai tarif khusus area' }) customFees!: boolean;
}

export class ParcelQuoteResponse {
  @ApiProperty({ enum: ParcelSize }) size!: ParcelSize;
  @ApiProperty() weightKg!: number;
  @ApiProperty({ example: 18000, description: '"Tarif dasar · Sedang"' }) baseFee!: number;
  @ApiProperty({ example: 0, description: '"Tambahan berat"' }) weightFee!: number;
  @ApiProperty({ example: 18000 }) total!: number;
  @ApiProperty({ example: 6.2 }) distanceKm!: number;
  @ApiProperty({ description: 'Estimasi perjalanan (menit)' }) durationMin!: number;
  @ApiProperty({ description: 'true = jarak estimasi (bukan Routes API)' }) estimated!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Jalur jemput → antar (Google encoded polyline); null bila jarak estimasi',
  })
  polyline!: string | null;
  @ApiProperty({ type: ParcelQuoteArea }) area!: ParcelQuoteArea;
}

export class ParcelPointResponse {
  @ApiProperty() address!: string;
  @ApiProperty({ nullable: true, type: String }) detail!: string | null;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
  @ApiProperty({ example: 'Sinta Rahma' }) name!: string;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
}

export class ParcelTimelineStep {
  @ApiProperty({
    enum: ['CREATED', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'],
  })
  step!: string;
  @ApiProperty({ example: 'Kurir ditugaskan' }) label!: string;
  @ApiProperty({ nullable: true, type: Date }) at!: Date | null;
}

class ParcelBase {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'ANT-2402' }) code!: string;
  @ApiProperty({ enum: ParcelStatus }) status!: ParcelStatus;
  @ApiProperty({ example: 'Kurir menuju lokasi jemput' }) statusLabel!: string;
  @ApiProperty({ type: ParcelPointResponse }) pickup!: ParcelPointResponse;
  @ApiProperty({ type: ParcelPointResponse }) drop!: ParcelPointResponse;
  @ApiProperty({ enum: ParcelSize }) size!: ParcelSize;
  @ApiProperty({ example: 'Sedang' }) sizeLabel!: string;
  @ApiProperty({ example: '40×30×20 cm' }) dimensions!: string;
  @ApiProperty() weightKg!: number;
  @ApiProperty({ enum: ParcelGoodsType }) goodsType!: ParcelGoodsType;
  @ApiProperty({ nullable: true, type: String }) goodsNote!: string | null;
  @ApiProperty({ nullable: true, type: String }) courierNote!: string | null;
  @ApiProperty({ example: 6.2 }) distanceKm!: number;
  @ApiProperty({ nullable: true, enum: ParcelCancelReason })
  cancelReason!: ParcelCancelReason | null;
  @ApiProperty({ nullable: true, type: String }) cancelNote!: string | null;
  @ApiProperty({ nullable: true, type: Date }) cancelledAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

/** Pengirim (05d, 05f, 05i, 05k, 05l). */
export class ParcelResponse extends ParcelBase {
  @ApiProperty() actions!: ParcelAction[];
  @ApiProperty({ type: [ParcelTimelineStep] }) timeline!: ParcelTimelineStep[];
  @ApiProperty({ example: 18000 }) baseFee!: number;
  @ApiProperty() weightFee!: number;
  @ApiProperty({ example: 18000, description: '"Ongkir (ditahan)"' }) total!: number;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '4827',
    description: 'PIN serah terima (null setelah selesai/batal)',
  })
  pin!: string | null;
  @ApiProperty({ description: 'Tautan lacak publik untuk penerima ("Bagikan" / "Salin link")' })
  trackingUrl!: string;
  @ApiProperty({ nullable: true, type: OrderCourierResponse })
  courier!: OrderCourierResponse | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Foto bukti jemput (privat, 10 menit)',
  })
  pickupProofUrl!: string | null;
  @ApiProperty({ description: '"Batalkan" tampil — hanya sebelum paket diambil' })
  canCancel!: boolean;
  @ApiProperty({ description: 'Batas pencarian kurir (15 menit)' }) searchDeadline!: Date;
  @ApiProperty({ nullable: true, type: OrderEtaResponse }) eta!: OrderEtaResponse | null;
  @ApiProperty({ description: 'PIN terkunci (5× salah) — ditangani admin' }) pinLocked!: boolean;
}

/** Kurir (K02, K12, K13). PIN tidak pernah dikirim ke kurir. */
export class CourierParcelResponse extends ParcelBase {
  @ApiProperty({
    description: 'PICK_UP → START_DELIVERY → ARRIVED_DROP → DELIVER (tidak ada saat PIN terkunci)',
  })
  actions!: CourierParcelAction[];
  @ApiProperty({ enum: COURIER_STAGES }) stage!: CourierStage;
  @ApiProperty({ example: 18000 }) deliveryFee!: number;
  @ApiProperty({ example: 10 }) courierCutPct!: number;
  @ApiProperty({ example: 16200, description: '"Pendapatanmu" (Rp0 bila kiriman dibatalkan)' })
  courierEarning!: number;
  @ApiProperty({ nullable: true, type: Date }) arrivedAtPickupAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) arrivedAtDropAt!: Date | null;
  @ApiProperty({
    type: [CourierTimelineStep],
    description: 'Timeline dengan tempat (alamat singkat)',
  })
  timeline!: CourierTimelineStep[];
  @ApiProperty({ type: [CourierProofResponse] }) proofs!: CourierProofResponse[];
  @ApiProperty({ nullable: true, type: CourierJobReviewResponse })
  review!: CourierJobReviewResponse | null;
  @ApiProperty({ description: 'Sisa percobaan PIN' }) pinAttemptsLeft!: number;
  @ApiProperty() pinLocked!: boolean;
  @ApiProperty({ nullable: true, type: String, description: 'Foto profil pengirim (kontak)' })
  senderAvatarUrl!: string | null;
}

/** Posisi kurir untuk penerima (tanpa kecepatan, tanpa id kurir). */
export class PublicCourierLocation {
  @ApiProperty({ example: -6.8871 }) lat!: number;
  @ApiProperty({ example: 107.5882 }) lng!: number;
  @ApiProperty({ nullable: true, type: Number, example: 270, description: 'Arah (derajat 0–360)' })
  heading!: number | null;
  @ApiProperty({
    example: 1764500000000,
    description: 'Waktu posisi dari perangkat kurir (epoch ms) — "Lokasi terakhir HH.MM"',
  })
  ts!: number;
  @ApiProperty({
    description:
      'true = kurir tidak mengirim lokasi > 30 dtk; ini posisi terakhir yang diterima (≤5 menit)',
  })
  stale!: boolean;
}

/** Halaman lacak publik untuk penerima (tanpa login, via token). */
export class PublicTrackingResponse {
  @ApiProperty({ example: 'ANT-2402' }) code!: string;
  @ApiProperty({ enum: ParcelStatus }) status!: ParcelStatus;
  @ApiProperty() statusLabel!: string;
  @ApiProperty({ example: 'Sinta R.' }) senderName!: string;
  @ApiProperty({ example: 'Raka A.' }) receiverName!: string;
  @ApiProperty() dropAddress!: string;
  @ApiProperty({ type: LatLngDto, description: 'Titik antar (marker tujuan di peta)' })
  dropLocation!: LatLngDto;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'PIN untuk disebutkan ke kurir (null setelah selesai/batal)',
  })
  pin!: string | null;
  @ApiProperty({ nullable: true, description: 'Kurir: nama singkat & plat' })
  courier!: { name: string; vehicle: string; plate: string } | null;
  @ApiProperty({ type: [ParcelTimelineStep] }) timeline!: ParcelTimelineStep[];
  @ApiProperty({ nullable: true, type: OrderEtaResponse }) eta!: OrderEtaResponse | null;
  @ApiProperty({
    nullable: true,
    type: PublicCourierLocation,
    description:
      'Posisi kurir — hanya saat PICKED_UP/IN_TRANSIT dengan kurir ditugaskan dan ada posisi ≤5 menit; selain itu null',
  })
  courierLocation!: PublicCourierLocation | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Rute kurir → titik antar dari ETA terakhir (Google encoded polyline, presisi 5). null sebelum dijemput, setelah selesai, atau mode estimasi',
  })
  route!: string | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 12,
    description: 'Menit tiba dari ETA live terakhir (target titik antar); null bila belum ada',
  })
  etaMinutes!: number | null;
}

export class CustomerHistoryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: ['ALL', 'ACTIVE', 'FOOD', 'PARCEL'],
    default: 'ALL',
    description: '06: Semua / Berjalan / Makanan / Kirim barang',
  })
  @IsOptional()
  @IsIn(['ALL', 'ACTIVE', 'FOOD', 'PARCEL'])
  tab: 'ALL' | 'ACTIVE' | 'FOOD' | 'PARCEL' = 'ALL';
}

export class HistoryItemResponse {
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] }) kind!: 'FOOD' | 'PARCEL';
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'ANT-2392' }) code!: string;
  @ApiProperty({ example: 'Bakmi Jaya' }) title!: string;
  @ApiProperty({ example: 'Makanan · 2 item' }) subtitle!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ example: 'Dalam perjalanan' }) statusLabel!: string;
  @ApiProperty({ description: 'Masih berjalan (tombol "Lacak")' }) active!: boolean;
  @ApiProperty() total!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'Rating yang diberikan pelanggan: warung (makanan) / kurir (kirim barang); null bila belum',
  })
  rating!: number | null;
  @ApiProperty({
    description: 'Selesai ≤ 7 hari lalu & belum diulas → tampilkan badge "Ulas"',
  })
  canReview!: boolean;
}
