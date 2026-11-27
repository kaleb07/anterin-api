import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { QuoteRequestDto, QuoteResponse } from './dto/quote.dto';
import { QuoteService } from './quote.service';

@ApiTags('pricing')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER')
@Controller('pricing')
export class PricingController {
  constructor(private readonly quotes: QuoteService) {}

  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rincian pembayaran keranjang (04b): harga spesial, promo, ongkir, total',
    description:
      'Satu promo per pesanan (otomatis yang paling hemat, atau `promoId` pilihan). Promo yang ' +
      'tidak berlaku tetap dikembalikan dengan `message` (mis. "Belanja Rp50.000 lagi…"). ' +
      'Harga final dihitung ulang saat checkout.',
  })
  @ApiOkResponse({ type: QuoteResponse })
  quote(@CurrentUser() u: AuthUser, @Body() dto: QuoteRequestDto): Promise<QuoteResponse> {
    return this.quotes.quote(u.id, dto);
  }
}
