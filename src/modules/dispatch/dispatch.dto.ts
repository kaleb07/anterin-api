import { ApiProperty } from '@nestjs/swagger';

/** Kartu "Order baru" (K01). */
export class OfferResponse {
  @ApiProperty() offerId!: string;
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] }) type!: 'FOOD' | 'PARCEL';
  @ApiProperty() jobId!: string;
  @ApiProperty({ example: 'ANT-2381' }) code!: string;
  @ApiProperty({ description: 'Hitung mundur' }) expiresAt!: Date;
  @ApiProperty({ example: 20 }) timeoutSec!: number;
  @ApiProperty({ description: '"Ambil di warung · 0,8 km"' })
  pickup!: { name: string; address: string; distanceMeters: number };
  @ApiProperty({ description: '"Antar ke · 2,1 km"' })
  drop!: { address: string; distanceMeters: number };
  @ApiProperty({ nullable: true, type: Number, example: 2 }) itemCount!: number | null;
  @ApiProperty({ example: 5400, description: '"Pendapatanmu"' }) earning!: number;
  @ApiProperty({ example: 2.9, description: '"Total 2,9 km"' }) totalDistanceKm!: number;
  @ApiProperty({ example: 18, description: '"±18 mnt"' }) estMinutes!: number;
}

export class AcceptOfferResponse {
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] }) type!: 'FOOD' | 'PARCEL';
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
}
