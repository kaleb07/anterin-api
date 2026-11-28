import { Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { AcceptOfferResponse, OfferResponse } from './dispatch.dto';
import { DispatchService } from './dispatch.service';

@ApiTags('kurir / tawaran order')
@ApiBearerAuth('access-token')
@Roles('COURIER')
@Controller('courier/offers')
export class CourierOffersController {
  constructor(private readonly dispatch: DispatchService) {}

  @Get('current')
  @ApiOperation({
    summary: 'Tawaran yang sedang menunggu jawaban (K01 "Order baru")',
    description:
      'Tawaran baru juga dikirim real-time lewat socket event `offer`. null bila tidak ada.',
  })
  @ApiOkResponse({ type: OfferResponse })
  current(@CurrentUser() u: AuthUser): Promise<OfferResponse | null> {
    return this.dispatch.current(u.id);
  }

  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Terima order" — 409 OFFER_EXPIRED / OFFER_UNAVAILABLE' })
  @ApiOkResponse({ type: AcceptOfferResponse })
  accept(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<AcceptOfferResponse> {
    return this.dispatch.accept(u.id, id);
  }

  @Post(':id/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '"Tolak" — order ditawarkan ke kurir berikutnya' })
  @ApiNoContentResponse()
  async decline(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    await this.dispatch.decline(u.id, id);
  }
}
