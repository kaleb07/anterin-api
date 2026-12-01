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
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import type { Paginated } from '@/common/dto/pagination.dto';
import { IdempotencyInterceptor } from '@/common/interceptors/idempotency.interceptor';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { PartnerActiveGuard } from '@/modules/partners/access/partner-active.guard';
import {
  CancelParcelDto,
  CourierParcelResponse,
  CourierParcelsQueryDto,
  CreateParcelDto,
  CustomerHistoryQueryDto,
  DeliverParcelDto,
  type HistoryItemResponse,
  ParcelOptionsResponse,
  ParcelQuoteDto,
  ParcelQuoteResponse,
  ParcelResponse,
  PickupParcelDto,
} from './dto/parcel.dto';
import { HistoryService } from './history.service';
import { ParcelsQueryService } from './parcels-query.service';
import { ParcelsService } from './parcels.service';

const CUID = new ParseCuidPipe();

@ApiTags('kirim barang (pengirim)')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER')
@Controller()
export class CustomerParcelsController {
  constructor(
    private readonly parcels: ParcelsService,
    private readonly query: ParcelsQueryService,
    private readonly history: HistoryService,
  ) {}

  @Get('parcels/options')
  @ApiOperation({ summary: 'Pilihan ukuran (dimensi, maks berat, tarif dasar) & isi paket (05)' })
  @ApiOkResponse({ type: ParcelOptionsResponse })
  options(): Promise<ParcelOptionsResponse> {
    return this.query.options();
  }

  @Post('parcels/quote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Estimasi ongkir · 6,2 km · 2 kg" (05/05e)' })
  @ApiOkResponse({ type: ParcelQuoteResponse })
  quote(@CurrentUser() u: AuthUser, @Body() dto: ParcelQuoteDto): Promise<ParcelQuoteResponse> {
    return this.parcels.quote(u.id, dto);
  }

  @Post('parcels')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUID per kiriman (cegah bayar dobel)',
  })
  @ApiOperation({
    summary: '"Bayar & cari kurir" (05e → 05f) — ongkir ditahan, PIN dibuat',
    description:
      '409 ORDER_PRICE_CHANGED bila ongkir beda dari `expectedTotal`; 409 INSUFFICIENT_BALANCE.',
  })
  @ApiCreatedResponse({ type: ParcelResponse })
  async create(@CurrentUser() u: AuthUser, @Body() dto: CreateParcelDto): Promise<ParcelResponse> {
    const p = await this.parcels.create(u.id, dto);
    return this.query.getForSender(u.id, p.id);
  }

  @Get('parcels/:id')
  @ApiOperation({
    summary: 'Lacak kiriman (05d, 05i, 05k, 05l) — termasuk PIN & tautan lacak penerima',
  })
  @ApiOkResponse({ type: ParcelResponse })
  get(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<ParcelResponse> {
    return this.query.getForSender(u.id, id);
  }

  @Post('parcels/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Batalkan (05j) — hanya sebelum paket diambil; ongkir kembali penuh',
    description: '409 PARCEL_NOT_CANCELLABLE bila paket sudah dijemput.',
  })
  @ApiOkResponse({ type: ParcelResponse })
  async cancel(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CancelParcelDto,
  ): Promise<ParcelResponse> {
    await this.parcels.cancel(this.query.sender(u.id), id, dto.reason, dto.note);
    return this.query.getForSender(u.id, id);
  }

  @Get('history')
  @ApiOperation({ summary: 'Riwayat pesanan (06): makanan + kirim barang' })
  list(
    @CurrentUser() u: AuthUser,
    @Query() q: CustomerHistoryQueryDto,
  ): Promise<Paginated<HistoryItemResponse>> {
    return this.history.list(u.id, q);
  }
}

@ApiTags('kirim barang (kurir)')
@ApiBearerAuth('access-token')
@Roles('COURIER')
// Operasional mitra: 403 PARTNER_NOT_APPROVED sampai pendaftaran disetujui admin.
@UseGuards(PartnerActiveGuard)
@Controller('courier/parcels')
export class CourierParcelsController {
  constructor(
    private readonly parcels: ParcelsService,
    private readonly query: ParcelsQueryService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Kiriman aktif / riwayat kurir' })
  list(
    @CurrentUser() u: AuthUser,
    @Query() q: CourierParcelsQueryDto,
  ): Promise<Paginated<CourierParcelResponse>> {
    return this.query.listForCourier(u.id, q);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Detail (K13, K12) — PIN tidak pernah ditampilkan ke kurir',
    description:
      'Tahap, timeline dengan tempat, foto bukti, ulasan. Juga untuk kiriman yang dibatalkan setelah kurir ditugaskan.',
  })
  @ApiOkResponse({ type: CourierParcelResponse })
  get(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<CourierParcelResponse> {
    return this.query.getForCourier(u.id, id);
  }

  @Post(':id/arrived')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '"Saya sudah di lokasi jemput"' })
  @ApiNoContentResponse()
  async arrived(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<void> {
    await this.parcels.arrivedAtPickup(this.query.courier(u.id), id);
  }

  @Post(':id/pickup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Jemput paket — foto bukti wajib (purpose PICKUP_PROOF)' })
  @ApiOkResponse({ type: CourierParcelResponse })
  async pickup(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: PickupParcelDto,
  ): Promise<CourierParcelResponse> {
    await this.parcels.pickUp(this.query.courier(u.id), id, dto.proofPublicId);
    return this.query.getForCourier(u.id, id);
  }

  @Post(':id/start-delivery')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Antar" — paket menuju penerima' })
  @ApiOkResponse({ type: CourierParcelResponse })
  async startDelivery(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
  ): Promise<CourierParcelResponse> {
    await this.parcels.startDelivery(this.query.courier(u.id), id);
    return this.query.getForCourier(u.id, id);
  }

  @Post(':id/arrived-drop')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '"Saya sudah di lokasi tujuan" — catat waktu tiba (idempoten)',
    description: 'Hanya saat IN_TRANSIT; selain itu 409 PARCEL_INVALID_TRANSITION {status}.',
  })
  @ApiNoContentResponse()
  async arrivedDrop(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<void> {
    await this.parcels.arrivedAtDrop(this.query.courier(u.id), id);
  }

  @Post(':id/deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '"Serahkan (PIN)" — selesai bila PIN cocok',
    description:
      '400 PARCEL_PIN_INVALID {remainingAttempts}; salah ke-5 → 423 PARCEL_PIN_LOCKED {ticketCode} (tiket admin otomatis). ' +
      'Foto bukti serah terima opsional (purpose DELIVERY_PROOF) → 400 UPLOAD_INVALID.',
  })
  @ApiOkResponse({ type: CourierParcelResponse })
  async deliver(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: DeliverParcelDto,
  ): Promise<CourierParcelResponse> {
    await this.parcels.deliver(this.query.courier(u.id), id, dto.pin, dto.proofPublicId);
    return this.query.getForCourier(u.id, id);
  }
}
