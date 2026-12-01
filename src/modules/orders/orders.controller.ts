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
  AcceptOrderDto,
  CancelOrderDto,
  CheckoutDto,
  CourierDeliverOrderDto,
  CourierOrderResponse,
  CourierOrdersQueryDto,
  CourierPickupOrderDto,
  CustomerOrdersQueryDto,
  MerchantOrderResponse,
  MerchantOrdersOverview,
  MerchantOrdersQueryDto,
  OrderResponse,
  RejectOrderDto,
  RemoveItemsDto,
  RemoveItemsResponse,
} from './dto/order.dto';
import { OrdersQueryService } from './orders-query.service';
import { OrdersService } from './orders.service';

const CUID = new ParseCuidPipe();

@ApiTags('pesanan (pelanggan)')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER')
@Controller('orders')
export class CustomerOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly query: OrdersQueryService,
  ) {}

  @Post()
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUID per checkout (cegah bayar dobel)',
  })
  @ApiOperation({
    summary: '"Bayar" (04b) → pesanan dibuat, saldo ditahan (04c)',
    description:
      'Harga/promo/ongkir dihitung ulang server. 409: ORDER_PRICE_CHANGED (total beda dari `expectedTotal`), ' +
      'SHOP_CLOSED, SHOP_BUSY (pesanan berjalan warung mencapai batas), MENU_ITEM_UNAVAILABLE, ' +
      'PROMO_NOT_APPLICABLE, INSUFFICIENT_BALANCE. Warung dengan terima otomatis langsung ACCEPTED.',
  })
  @ApiCreatedResponse({ type: OrderResponse })
  async checkout(@CurrentUser() u: AuthUser, @Body() dto: CheckoutDto): Promise<OrderResponse> {
    const order = await this.orders.checkout(u.id, dto);
    return this.query.getForCustomer(u.id, order.id);
  }

  @Get()
  @ApiOperation({ summary: 'Riwayat (06)' })
  list(
    @CurrentUser() u: AuthUser,
    @Query() q: CustomerOrdersQueryDto,
  ): Promise<Paginated<OrderResponse>> {
    return this.query.listForCustomer(u.id, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Lacak / detail pesanan (05c, 06c, 06d)' })
  @ApiOkResponse({ type: OrderResponse })
  get(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<OrderResponse> {
    return this.query.getForCustomer(u.id, id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Batalkan (04d, 05h) — hanya sebelum mulai dimasak; saldo kembali penuh',
    description: '409 ORDER_NOT_CANCELLABLE bila warung sudah mulai memasak.',
  })
  @ApiOkResponse({ type: OrderResponse })
  async cancel(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CancelOrderDto,
  ): Promise<OrderResponse> {
    await this.orders.cancelByCustomer(this.query.customer(u.id), id, dto.reason, dto.note);
    return this.query.getForCustomer(u.id, id);
  }
}

@ApiTags('pesanan (warung)')
@ApiBearerAuth('access-token')
@Roles('MERCHANT')
// Operasional mitra: 403 PARTNER_NOT_APPROVED sampai pendaftaran disetujui admin.
@UseGuards(PartnerActiveGuard)
@Controller('merchant/orders')
export class MerchantOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly query: OrdersQueryService,
  ) {}

  @Get('overview')
  @ApiOperation({
    summary:
      'Beranda (M01): pesanan baru, banner dibatalkan pelanggan, badge tab, penjualan hari ini',
  })
  @ApiOkResponse({ type: MerchantOrdersOverview })
  overview(@CurrentUser() u: AuthUser): Promise<MerchantOrdersOverview> {
    return this.query.overviewForMerchant(u.id);
  }

  @Get()
  @ApiOperation({ summary: 'Pesanan (M02) per tab' })
  list(
    @CurrentUser() u: AuthUser,
    @Query() q: MerchantOrdersQueryDto,
  ): Promise<Paginated<MerchantOrderResponse>> {
    return this.query.listForMerchant(u.id, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detail pesanan (M03, M16, M17)' })
  @ApiOkResponse({ type: MerchantOrderResponse })
  get(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<MerchantOrderResponse> {
    return this.query.getForMerchant(u.id, id);
  }

  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Terima pesanan" + "Siap dalam" (M01)' })
  @ApiOkResponse({ type: MerchantOrderResponse })
  async accept(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: AcceptOrderDto,
  ): Promise<MerchantOrderResponse> {
    await this.orders.accept(await this.query.merchant(u.id), id, dto.prepMinutes);
    return this.query.getForMerchant(u.id, id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Tolak" — saldo pelanggan kembali penuh' })
  @ApiOkResponse({ type: MerchantOrderResponse })
  async reject(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: RejectOrderDto,
  ): Promise<MerchantOrderResponse> {
    await this.orders.reject(await this.query.merchant(u.id), id, dto.reason);
    return this.query.getForMerchant(u.id, id);
  }

  @Post(':id/start-cooking')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Mulai masak" (M17) — sejak ini pelanggan tidak bisa membatalkan' })
  @ApiOkResponse({ type: MerchantOrderResponse })
  async startCooking(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
  ): Promise<MerchantOrderResponse> {
    await this.orders.startCooking(await this.query.merchant(u.id), id);
    return this.query.getForMerchant(u.id, id);
  }

  @Post(':id/ready')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Tandai siap diambil" (M03)' })
  @ApiOkResponse({ type: MerchantOrderResponse })
  async ready(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
  ): Promise<MerchantOrderResponse> {
    await this.orders.markReady(await this.query.merchant(u.id), id);
    return this.query.getForMerchant(u.id, id);
  }

  @Post(':id/hand-over')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '"Serahkan ke kurir" — cocokkan kode pesanan dengan aplikasi kurir',
    description: '409 ORDER_COURIER_NOT_ASSIGNED bila belum ada kurir.',
  })
  @ApiOkResponse({ type: MerchantOrderResponse })
  async handOver(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
  ): Promise<MerchantOrderResponse> {
    await this.orders.handOver(await this.query.merchant(u.id), id);
    return this.query.getForMerchant(u.id, id);
  }

  @Post(':id/remove-items')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Kendala "Menu habis" → "Hapus & lanjutkan" (M13)',
    description:
      'Hanya saat Diterima/Dimasak. Selisih dikembalikan ke saldo pelanggan otomatis; `dryRun` untuk pratinjau.',
  })
  @ApiOkResponse({ type: RemoveItemsResponse })
  async removeItems(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: RemoveItemsDto,
  ): Promise<RemoveItemsResponse> {
    return this.orders.removeItems(await this.query.merchant(u.id), id, dto.itemIds, {
      dryRun: dto.dryRun,
      note: dto.note,
    });
  }

  @Post(':id/acknowledge-cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Tutup banner "dibatalkan pelanggan" (M01)' })
  @ApiNoContentResponse()
  async acknowledge(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<void> {
    await this.orders.acknowledgeCancellation(await this.query.merchant(u.id), id);
  }
}

@ApiTags('pesanan (kurir)')
@ApiBearerAuth('access-token')
@Roles('COURIER')
// Operasional mitra: 403 PARTNER_NOT_APPROVED sampai pendaftaran disetujui admin.
@UseGuards(PartnerActiveGuard)
@Controller('courier/orders')
export class CourierOrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly query: OrdersQueryService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Order aktif / selesai milik kurir (K02, K04)' })
  list(
    @CurrentUser() u: AuthUser,
    @Query() q: CourierOrdersQueryDto,
  ): Promise<Paginated<CourierOrderResponse>> {
    return this.query.listForCourier(u.id, q);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Detail (K02, K04) — tahap, timeline, foto bukti, ulasan',
    description:
      'Juga untuk pesanan yang dibatalkan setelah kurir ditugaskan (pendapatan Rp0, stage CANCELLED).',
  })
  @ApiOkResponse({ type: CourierOrderResponse })
  get(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<CourierOrderResponse> {
    return this.query.getForCourier(u.id, id);
  }

  @Post(':id/arrived-pickup')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '"Saya sudah di warung" — catat waktu tiba (idempoten)',
    description: 'Saat ACCEPTED/COOKING/READY; selain itu 409 ORDER_INVALID_TRANSITION {status}.',
  })
  @ApiNoContentResponse()
  async arrivedPickup(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<void> {
    await this.orders.courierArrivedPickup(this.query.courier(u.id), id);
  }

  @Post(':id/pickup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '"Ambil pesanan" — cek semua item + foto bukti jemput (purpose PICKUP_PROOF)',
    description:
      'Hanya saat READY (warung menandai siap) → PICKED_UP, sama dengan "Serahkan ke kurir" warung. ' +
      '409 ORDER_INVALID_TRANSITION {status}; 400 VALIDATION_ERROR (checkedItemIds ≠ semua item aktif); 400 UPLOAD_INVALID.',
  })
  @ApiOkResponse({ type: CourierOrderResponse })
  async pickup(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CourierPickupOrderDto,
  ): Promise<CourierOrderResponse> {
    await this.orders.courierPickUp(
      this.query.courier(u.id),
      id,
      dto.proofPublicId,
      dto.checkedItemIds,
    );
    return this.query.getForCourier(u.id, id);
  }

  @Post(':id/arrived-drop')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '"Saya sudah di tujuan" — catat waktu tiba (idempoten)',
    description: 'Hanya saat PICKED_UP; selain itu 409 ORDER_INVALID_TRANSITION {status}.',
  })
  @ApiNoContentResponse()
  async arrivedDrop(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string): Promise<void> {
    await this.orders.courierArrivedDrop(this.query.courier(u.id), id);
  }

  @Post(':id/deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '"Serahkan" ke pelanggan → selesai; saldo dibagi ke warung, kurir, komisi',
    description: 'Foto bukti serah terima opsional (purpose DELIVERY_PROOF) → 400 UPLOAD_INVALID.',
  })
  @ApiOkResponse({ type: CourierOrderResponse })
  async deliver(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CourierDeliverOrderDto,
  ): Promise<CourierOrderResponse> {
    await this.orders.deliver(this.query.courier(u.id), id, dto.proofPublicId);
    return this.query.getForCourier(u.id, id);
  }
}
