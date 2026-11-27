import { ApiProperty } from '@nestjs/swagger';
import { LatLngDto } from './address.dto';

export class AddressResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Kos' }) label!: string;
  @ApiProperty() address!: string;
  @ApiProperty({ nullable: true, type: String }) detail!: string | null;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty() receiverName!: string;
  @ApiProperty({ example: '+6281234567890' }) receiverPhone!: string;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
  @ApiProperty({ nullable: true, type: String }) placeId!: string | null;
  @ApiProperty() isPrimary!: boolean;
  @ApiProperty() createdAt!: Date;
}
