import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ParcelGoodsType, ParcelSize } from '@/infrastructure/prisma/generated/enums';
import { LatLngDto } from '@/modules/addresses/dto/address.dto';

export class OfferPickupResponse {
  @ApiProperty({ example: 'Bakmi Jaya', description: 'Warung / nama pengirim' }) name!: string;
  @ApiProperty() address!: string;
  @ApiProperty({ example: 800, description: 'Kurir → titik jemput' }) distanceMeters!: number;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
}

export class OfferDropResponse {
  @ApiProperty() address!: string;
  @ApiProperty({ example: 2100, description: 'Titik jemput → titik antar' })
  distanceMeters!: number;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
}

export class OfferParcelInfo {
  @ApiProperty({ enum: ParcelSize }) size!: ParcelSize;
  @ApiProperty({ example: 'Sedang' }) sizeLabel!: string;
  @ApiProperty({ example: 2 }) weightKg!: number;
  @ApiProperty({ enum: ParcelGoodsType }) goodsType!: ParcelGoodsType;
}

export class OfferItem {
  @ApiProperty({ example: 'Bakmi ayam pangsit' }) name!: string;
  @ApiProperty({ example: 2 }) qty!: number;
}

/** Kartu "Order baru" (K01). */
export class OfferResponse {
  @ApiProperty() offerId!: string;
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] }) type!: 'FOOD' | 'PARCEL';
  @ApiProperty() jobId!: string;
  @ApiProperty({ example: 'ANT-2381' }) code!: string;
  @ApiProperty({ description: 'Hitung mundur' }) expiresAt!: Date;
  @ApiProperty({ example: 20 }) timeoutSec!: number;
  @ApiProperty({ type: OfferPickupResponse, description: '"Ambil di warung · 0,8 km"' })
  pickup!: OfferPickupResponse;
  @ApiProperty({ type: OfferDropResponse, description: '"Antar ke · 2,1 km"' })
  drop!: OfferDropResponse;
  @ApiProperty({ nullable: true, type: Number, example: 2 }) itemCount!: number | null;
  @ApiPropertyOptional({
    type: [OfferItem],
    description: 'Hanya makanan: menu yang tidak dihapus (tidak ada untuk kiriman)',
  })
  items?: OfferItem[];
  @ApiPropertyOptional({
    type: OfferParcelInfo,
    description: 'Hanya kirim barang: ukuran, berat, isi (tidak ada untuk makanan)',
  })
  parcel?: OfferParcelInfo;
  @ApiProperty({ example: 5400, description: '"Pendapatanmu"' }) earning!: number;
  @ApiProperty({ example: 2.9, description: '"Total 2,9 km"' }) totalDistanceKm!: number;
  @ApiProperty({ example: 18, description: '"±18 mnt"' }) estMinutes!: number;
}

export class AcceptOfferResponse {
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] }) type!: 'FOOD' | 'PARCEL';
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
}
