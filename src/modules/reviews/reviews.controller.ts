import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CurrentUser, Public, Roles } from '@/common/decorators';
import { PaginationQueryDto } from '@/common/dto/pagination.dto';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { IsTrimmedString } from '@/common/validators';
import { PartnerActiveGuard } from '@/modules/partners/access/partner-active.guard';
import { COURIER_REVIEW_TAGS, ReviewsService, SHOP_REVIEW_TAGS } from './reviews.service';

export class ShopRatingDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional({
    enum: SHOP_REVIEW_TAGS,
    isArray: true,
    description: 'Tag sesuai bintang: 4–5 "Apa yang kamu suka?", 1–3 "Apa yang perlu diperbaiki?"',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(SHOP_REVIEW_TAGS.length)
  @IsIn(SHOP_REVIEW_TAGS, { each: true })
  tags: string[] = [];

  @ApiPropertyOptional({ maxLength: 200, example: 'Kopinya pas, nggak terlalu manis.' })
  @IsOptional()
  @IsTrimmedString(1, 200)
  comment?: string;
}

export class CourierRatingDto {
  @ApiProperty({ minimum: 1, maximum: 5, example: 4 })
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional({
    enum: COURIER_REVIEW_TAGS,
    isArray: true,
    description: 'Tag sesuai bintang: 4–5 hal yang disukai, 1–3 hal yang perlu diperbaiki',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(COURIER_REVIEW_TAGS.length)
  @IsIn(COURIER_REVIEW_TAGS, { each: true })
  tags: string[] = [];

  @ApiPropertyOptional({ maxLength: 200, example: 'Kurirnya ramah dan cepat sampai.' })
  @IsOptional()
  @IsTrimmedString(1, 200)
  comment?: string;
}

export class OrderReviewDto {
  @ApiProperty({ type: ShopRatingDto })
  @ValidateNested()
  @Type(() => ShopRatingDto)
  shop!: ShopRatingDto;

  @ApiPropertyOptional({ type: CourierRatingDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CourierRatingDto)
  courier?: CourierRatingDto;
}

export class ParcelReviewDto {
  @ApiProperty({ type: CourierRatingDto })
  @ValidateNested()
  @Type(() => CourierRatingDto)
  courier!: CourierRatingDto;
}

export class ReplyDto {
  @ApiProperty({ maxLength: 200, example: 'Terima kasih, Kak! Ditunggu pesanan berikutnya.' })
  @IsTrimmedString(1, 200)
  reply!: string;
}

const CUID = new ParseCuidPipe();

@ApiTags('ulasan')
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post('orders/:id/review')
  @ApiBearerAuth('access-token')
  @Roles('CUSTOMER')
  @ApiOperation({
    summary: '"Kirim ulasan" (06b): warung (publik) + kurir (hanya tim Antarin)',
    description:
      '409 REVIEW_NOT_ALLOWED {reason: NOT_DELIVERED | WINDOW_CLOSED | ALREADY_REVIEWED}.',
  })
  reviewOrder(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: OrderReviewDto,
  ) {
    return this.reviews.reviewOrder(u.id, id, dto);
  }

  @Get('orders/:id/review')
  @ApiBearerAuth('access-token')
  @Roles('CUSTOMER')
  @ApiOperation({ summary: 'Status ulasan pesanan (tombol "Beri ulasan")' })
  orderReview(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string) {
    return this.reviews.orderReviewState(u.id, id);
  }

  @Post('parcels/:id/review')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @Roles('CUSTOMER')
  @ApiOperation({ summary: 'Rating kurir kiriman barang' })
  async reviewParcel(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: ParcelReviewDto,
  ) {
    await this.reviews.reviewParcel(u.id, id, dto.courier);
  }

  @Public()
  @Get('shops/:id/reviews')
  @ApiOperation({ summary: 'Ulasan warung (publik) + ringkasan bintang' })
  shopReviews(@Param('id', CUID) id: string, @Query() q: PaginationQueryDto) {
    return this.reviews.listForShop(id, q);
  }

  @Get('merchant/reviews')
  @ApiBearerAuth('access-token')
  @Roles('MERCHANT')
  @ApiOperation({ summary: 'Ulasan (M09)' })
  merchantReviews(@CurrentUser() u: AuthUser, @Query() q: PaginationQueryDto) {
    return this.reviews.listForMerchant(u.id, q);
  }

  @Get('courier/reviews')
  @ApiBearerAuth('access-token')
  @Roles('COURIER')
  // Operasional mitra: 403 PARTNER_NOT_APPROVED sampai pendaftaran disetujui admin.
  @UseGuards(PartnerActiveGuard)
  @ApiOperation({
    summary: 'Ulasan untuk kurir: rating & tag dari pelanggan + ringkasan bintang + jumlah per tag',
    description:
      'Terbaru dulu. items[]: jobType, jobId, code, customerName ("Sinta R."), rating, tags, createdAt. ' +
      'summary: average (null bila belum ada), count, distribution (persen per bintang 5..1). ' +
      'tags: semua tag baku kurir beserta jumlahnya (0 bila belum pernah dipilih).',
  })
  courierReviews(@CurrentUser() u: AuthUser, @Query() q: PaginationQueryDto) {
    return this.reviews.listForCourier(u.id, q);
  }

  @Post('merchant/reviews/:id/reply')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @Roles('MERCHANT')
  @ApiOperation({ summary: '"Balas ulasan" (M09)' })
  reply(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string, @Body() dto: ReplyDto) {
    return this.reviews.reply(u.id, id, dto.reply);
  }
}
