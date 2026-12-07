import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import { JsonNullInterceptor } from '@/common/interceptors/json-null.interceptor';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { PartnerActiveGuard } from '@/modules/partners/access/partner-active.guard';
import { AcceptOfferResponse, OfferResponse } from './dispatch.dto';
import { DispatchService } from './dispatch.service';

@ApiTags('kurir / tawaran order')
@ApiBearerAuth('access-token')
@Roles('COURIER')
// Operasional mitra: 403 PARTNER_NOT_APPROVED sampai pendaftaran disetujui admin.
@UseGuards(PartnerActiveGuard)
@Controller('courier/offers')
export class CourierOffersController {
  constructor(private readonly dispatch: DispatchService) {}

  @Get()
  @ApiOperation({
    summary: 'Semua tawaran yang menunggu jawaban (K01 "Order masuk", rebutan)',
    description:
      'Satu kurir bisa memegang beberapa tawaran; yang paling cepat habis di depan. Tawaran baru ' +
      'dikirim real-time lewat socket `offer`; `offer:closed` {offerId, reason: EXPIRED | TAKEN | ' +
      'BUSY | UNAVAILABLE} saat tawaran ditutup.',
  })
  @ApiOkResponse({ type: [OfferResponse] })
  list(@CurrentUser() u: AuthUser): Promise<OfferResponse[]> {
    return this.dispatch.list(u.id);
  }

  @Get('current')
  @UseInterceptors(JsonNullInterceptor)
  @ApiOperation({
    summary: 'Satu tawaran yang paling cepat habis (klien lama)',
    description: 'Pakai GET /courier/offers untuk semua tawaran. JSON null bila tidak ada.',
  })
  @ApiOkResponse({ type: OfferResponse })
  current(@CurrentUser() u: AuthUser): Promise<OfferResponse | null> {
    return this.dispatch.current(u.id);
  }

  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '"Terima order" (siapa cepat dia dapat) — 409 OFFER_EXPIRED / OFFER_UNAVAILABLE (diambil ' +
      'kurir lain) / COURIER_OFFLINE / COURIER_HAS_ACTIVE_JOB',
  })
  @ApiOkResponse({ type: AcceptOfferResponse })
  accept(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<AcceptOfferResponse> {
    return this.dispatch.accept(u.id, id);
  }

  @Post(':id/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '"Tolak" — kurir ini dilewati; semua kurir gelombang menolak → gelombang berikutnya',
  })
  @ApiNoContentResponse()
  async decline(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    await this.dispatch.decline(u.id, id);
  }
}
