import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LatLngDto } from '@/modules/addresses/dto/address.dto';
import { OpenStateResponse } from '@/modules/shops/dto/shop.response';

export class CartItemDto {
  @ApiProperty()
  @IsString()
  menuItemId!: string;

  @ApiProperty({ minimum: 1, maximum: 50, example: 2 })
  @IsInt()
  @Min(1)
  @Max(50)
  qty!: number;
}

/** Layar 04/04b – hitung keranjang: harga spesial, promo, ongkir, total. */
export class QuoteRequestDto {
  @ApiProperty()
  @IsString()
  shopId!: string;

  @ApiProperty({ type: [CartItemDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Keranjang kosong.' })
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  items!: CartItemDto[];

  @ApiPropertyOptional({
    description: 'Alamat tersimpan (12c). Wajib salah satu: addressId atau location.',
  })
  @IsOptional()
  @IsString()
  addressId?: string;

  @ApiPropertyOptional({ type: LatLngDto, description: 'Titik antar bila bukan alamat tersimpan' })
  @IsOptional()
  @ValidateNested()
  @Type(() => LatLngDto)
  location?: LatLngDto;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'Voucher pesanan. Kosong = pilih paling hemat otomatis; null = tanpa voucher; id = pilihan',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  promoId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'Voucher ongkir. Kosong = pilih paling hemat otomatis; null = tanpa voucher; id = pilihan',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  deliveryPromoId?: string | null;
}

export class QuoteLineResponse {
  @ApiProperty() menuItemId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() qty!: number;
  @ApiProperty({ description: 'Harga normal' }) unitPrice!: number;
  @ApiProperty({ description: 'Setelah harga spesial' }) effectiveUnitPrice!: number;
  @ApiProperty({ nullable: true, type: String }) specialPromoId!: string | null;
  @ApiProperty() lineTotal!: number;
}

export class QuotePromoResponse {
  @ApiProperty() promoId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: ['PCT', 'NOMINAL', 'DELIVERY_FEE'] }) type!: string;
  @ApiProperty({ description: 'false = tampil abu-abu' }) eligible!: boolean;
  @ApiProperty({ nullable: true, type: String }) reason!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Belanja Rp50.000 lagi untuk memakai promo ini.',
  })
  message!: string | null;
  @ApiProperty() shortfall!: number;
  @ApiProperty() itemDiscount!: number;
  @ApiProperty() deliveryDiscount!: number;
  @ApiProperty({ nullable: true, type: Number }) percent!: number | null;
  @ApiProperty({ nullable: true, type: Number }) amount!: number | null;
  @ApiProperty({ nullable: true, type: Number }) maxDiscount!: number | null;
  @ApiProperty() minSubtotal!: number;
  @ApiProperty({ enum: ['ALL', 'SELECTED'] }) scope!: string;
  @ApiProperty() stackWithSpecialPrice!: boolean;
  @ApiProperty({ enum: ['UNLIMITED', 'ONCE_PER_DAY', 'ONCE_PER_PROMO'] }) customerLimit!: string;
  @ApiProperty() endsAt!: Date;
}

export class QuoteDeliveryResponse {
  @ApiProperty() distanceMeters!: number;
  @ApiProperty({ example: 1.2 }) distanceKm!: number;
  @ApiProperty({ description: 'Estimasi perjalanan kurir (menit)' }) durationMin!: number;
  @ApiProperty({ description: 'true = jarak estimasi (bukan Routes API)' }) estimated!: boolean;
  @ApiProperty({ example: 8, description: 'Jarak maksimal pengantaran (A09)' })
  maxDistanceKm!: number;
  @ApiProperty({ description: 'false = terlalu jauh, checkout ditolak (409 DELIVERY_TOO_FAR)' })
  withinRange!: boolean;
  @ApiProperty({ description: 'Ongkir sebelum potongan' }) fee!: number;
  @ApiProperty() discount!: number;
}

export class QuoteOrderableResponse {
  @ApiProperty() ok!: boolean;
  @ApiProperty({ type: OpenStateResponse }) shopState!: OpenStateResponse;
  @ApiProperty({ type: [String], description: 'Menu habis' }) unavailableItemIds!: string[];
}

export class QuoteAreaResponse {
  @ApiProperty({
    description: 'false = checkout ditolak (AREA_UNAVAILABLE / AREA_INACTIVE / AREA_CLOSED)',
  })
  ok!: boolean;
  @ApiProperty({ nullable: true, enum: ['PICKUP', 'DROP'], description: 'Titik yang bermasalah' })
  point!: 'PICKUP' | 'DROP' | null;
  @ApiProperty({ nullable: true, enum: ['OUTSIDE', 'INACTIVE', 'SERVICE_UNAVAILABLE', 'CLOSED'] })
  reason!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Area warung (tarif & jam operasional)',
  })
  id!: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Coblong' }) name!: string | null;
  @ApiProperty({ nullable: true, type: Date }) nextOpenAt!: Date | null;
  @ApiProperty({ description: 'Ongkir memakai tarif khusus area' }) customFees!: boolean;
}

export class QuoteResponse {
  @ApiProperty() shopId!: string;
  @ApiProperty() shopName!: string;
  @ApiProperty({ type: [QuoteLineResponse] }) lines!: QuoteLineResponse[];
  @ApiProperty({ description: 'Total harga normal' }) originalSubtotal!: number;
  @ApiProperty({ description: '"Subtotal" (setelah harga spesial)' }) subtotal!: number;
  @ApiProperty({ type: [QuotePromoResponse] }) promos!: QuotePromoResponse[];
  @ApiProperty({ nullable: true, type: String, description: 'Voucher pesanan terpakai' })
  appliedPromoId!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Voucher ongkir terpakai' })
  appliedDeliveryPromoId!: string | null;
  @ApiProperty({ nullable: true, type: Object, description: 'Promo pilihan yang tidak berlaku' })
  rejectedPromo!: { promoId: string; reason: string; message: string } | null;
  @ApiProperty({ description: '"Promo · Diskon 10%"' }) itemDiscount!: number;
  @ApiProperty({ type: QuoteDeliveryResponse }) delivery!: QuoteDeliveryResponse;
  @ApiProperty({ example: 51000 }) total!: number;
  @ApiProperty({ type: QuoteAreaResponse }) area!: QuoteAreaResponse;
  @ApiProperty({ type: QuoteOrderableResponse }) orderable!: QuoteOrderableResponse;
}
