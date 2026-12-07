import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { runInBackground } from '@/common/background/background-tasks';
import {
  COURIER_UNASSIGNED_NOTE,
  type CourierUnassigned,
  JOB_STATUS_EVENT,
  type JobStatusEvent,
} from '@/common/events/job-events';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Order, Prisma } from '@/infrastructure/prisma/generated/client';
import type { OrderCancelReason, OrderStatus } from '@/infrastructure/prisma/generated/enums';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AddressesService } from '@/modules/addresses/addresses.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { QuoteService } from '@/modules/pricing/quote.service';
import { PromoRedemptionsService } from '@/modules/promos/promo-redemptions.service';
import { type AreaReason, areaError } from '@/modules/service-areas/service-areas.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { NotificationsService, rupiah } from '@/modules/notifications/notifications.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { UsersService } from '@/modules/users/users.service';
import type { CheckoutDto } from './dto/order.dto';
import { ARRIVE_PICKUP_STATUSES, courierStage } from './order-presenter';
import { settlementLines, splitOrder } from './order-settlement';
import {
  type OrderAction,
  type OrderActor,
  COURIER_ASSIGNABLE,
  IllegalTransitionError,
  REFUND_ACTIONS,
  TRANSITIONS,
  nextStatus,
} from './order-state-machine';

type Tx = Prisma.TransactionClient;

/** Catatan jejak (order_events) untuk pesanan yang diterima otomatis oleh pengaturan warung. */
export const AUTO_ACCEPT_NOTE = 'AUTO_ACCEPT';

export interface OrderJob {
  orderId: string;
}

/** Siapa yang melakukan aksi; `scope` membatasi pesanan yang boleh disentuh (anti-IDOR → 404). */
export interface ActorRef {
  role: OrderActor;
  userId: string | null;
  scope: Prisma.OrderWhereInput;
}

const TIMESTAMP_OF: Partial<Record<OrderStatus, keyof Order>> = {
  ACCEPTED: 'acceptedAt',
  COOKING: 'cookingAt',
  READY: 'readyAt',
  PICKED_UP: 'pickedUpAt',
  DELIVERED: 'deliveredAt',
  REJECTED: 'cancelledAt',
  AUTO_CANCELLED: 'cancelledAt',
  CANCELLED_BY_CUSTOMER: 'cancelledAt',
  CANCELLED_BY_ADMIN: 'cancelledAt',
};

/**
 * Pesanan makanan (Fase 6): checkout (hold saldo), transisi state machine, penugasan kurir,
 * refund penuh & settlement — semua mutasi saldo lewat LedgerService dalam transaksi yang sama
 * dengan perubahan status.
 */
@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly quotes: QuoteService,
    private readonly shops: ShopsService,
    private readonly addresses: AddressesService,
    private readonly users: UsersService,
    private readonly promos: PromoRedemptionsService,
    private readonly settings: SettingsService,
    @InjectQueue(QueueName.ORDERS) private readonly queue: Queue<OrderJob>,
    private readonly events: EventEmitter2,
    private readonly notifications: NotificationsService,
    private readonly uploads: UploadsService,
  ) {}

  // ───────────── Checkout (04b) ─────────────

  async checkout(userId: string, dto: CheckoutDto, at: Date = new Date()): Promise<Order> {
    const ids = dto.items.map((i) => i.menuItemId);
    if (new Set(ids).size !== ids.length) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'items', messages: ['Menu yang sama cukup ditulis sekali (atur jumlahnya).'] }],
      );
    }

    // Harga, promo & ongkir selalu dihitung ulang server (QuoteService = sumber yang sama dengan 04b).
    const quote = await this.quotes.quote(
      userId,
      {
        shopId: dto.shopId,
        items: dto.items.map((i) => ({ menuItemId: i.menuItemId, qty: i.qty })),
        addressId: dto.addressId,
        promoId: dto.promoId,
        deliveryPromoId: dto.deliveryPromoId,
      },
      at,
    );
    if (!quote.orderable.ok) {
      await this.shops.assertOrderable(dto.shopId, ids, at); // SHOP_CLOSED / SHOP_BUSY / MENU_ITEM_UNAVAILABLE
      if (!quote.area.ok) {
        throw areaError(
          {
            available: false,
            reason: quote.area.reason as AreaReason,
            area: quote.area.id
              ? { id: quote.area.id, name: quote.area.name ?? '', city: '' }
              : null,
            services: { food: false, parcel: false },
            open: false,
            hoursToday: null,
            nextOpenAt: quote.area.nextOpenAt,
          },
          quote.area.point ?? 'PICKUP',
        );
      }
    }
    if (quote.rejectedPromo) {
      throw new AppException(
        ErrorCode.PROMO_NOT_APPLICABLE,
        quote.rejectedPromo.message,
        HttpStatus.CONFLICT,
        {
          reason: quote.rejectedPromo.reason,
          promoId: quote.rejectedPromo.promoId,
        },
      );
    }
    if (quote.total !== dto.expectedTotal) {
      throw new AppException(
        ErrorCode.ORDER_PRICE_CHANGED,
        'Total pesanan berubah. Periksa lagi sebelum membayar.',
        HttpStatus.CONFLICT,
        { total: quote.total, quote },
      );
    }

    if (!quote.delivery.withinRange) {
      throw new AppException(
        ErrorCode.DELIVERY_TOO_FAR,
        `Alamat terlalu jauh dari warung (maks. ${quote.delivery.maxDistanceKm} km).`,
        HttpStatus.CONFLICT,
        { distanceKm: quote.delivery.distanceKm, maxDistanceKm: quote.delivery.maxDistanceKm },
      );
    }
    const [address, fees, timeouts] = await Promise.all([
      this.addresses.getOwned(userId, dto.addressId),
      this.settings.get('finance.fees'),
      this.settings.get('operations.timeouts'),
    ]);
    const split = splitOrder({
      subtotal: quote.subtotal,
      itemDiscount: quote.itemDiscount,
      deliveryFee: quote.delivery.fee,
      deliveryDiscount: quote.delivery.discount,
      commissionPct: fees.merchantCommissionPct,
      courierCutPct: fees.courierCutPct,
    });
    if (split.total !== quote.total) throw new Error('Total quote dan pembagian hasil tidak sama');

    const notes = new Map(dto.items.map((i) => [i.menuItemId, i.note ?? null]));
    const appliedPromo = quote.promos.find((p) => p.promoId === quote.appliedPromoId) ?? null;
    const appliedDeliveryPromo =
      quote.promos.find((p) => p.promoId === quote.appliedDeliveryPromoId) ?? null;
    const courierNote = [address.note, dto.courierNote].filter(Boolean).join(' · ') || null;

    const order = await this.prisma.$transaction(async (tx) => {
      // Checkout paralel pelanggan yang sama diproses berurutan (batas promo per pelanggan & saldo).
      await this.users.lockForUpdate(userId, tx);
      // Batas "maks. pesanan berjalan" warung (409 SHOP_BUSY) — dihitung di transaksi yang sama.
      await this.shops.assertCapacity(quote.shopId, tx);
      const created = await tx.order.create({
        data: {
          code: await this.nextCode(tx),
          customerId: userId,
          shopId: quote.shopId,
          areaId: quote.area.id,
          shopName: quote.shopName,
          deliveryLabel: address.label,
          deliveryAddress: address.address,
          deliveryDetail: address.detail,
          receiverName: address.receiverName,
          receiverPhone: address.receiverPhone,
          deliveryLat: address.location.lat,
          deliveryLng: address.location.lng,
          courierNote,
          shopNote: dto.shopNote ?? null,
          originalSubtotal: quote.originalSubtotal,
          subtotal: quote.subtotal,
          itemDiscount: quote.itemDiscount,
          deliveryFee: quote.delivery.fee,
          deliveryDiscount: quote.delivery.discount,
          total: quote.total,
          promoId: appliedPromo?.promoId ?? null,
          promoTitle: appliedPromo?.title ?? null,
          deliveryPromoId: appliedDeliveryPromo?.promoId ?? null,
          deliveryPromoTitle: appliedDeliveryPromo?.title ?? null,
          distanceMeters: quote.delivery.distanceMeters,
          travelMinutes: quote.delivery.durationMin,
          commissionPct: fees.merchantCommissionPct,
          courierCutPct: fees.courierCutPct,
          merchantEarning: split.merchantEarning,
          courierEarning: split.courierEarning,
          platformEarning: split.platformEarning,
          merchantDeadline: new Date(at.getTime() + timeouts.merchantResponseMinutes * 60_000),
          createdAt: at,
          items: {
            create: quote.lines.map((l) => ({
              menuItemId: l.menuItemId,
              name: l.name,
              qty: l.qty,
              unitPrice: l.unitPrice,
              effectiveUnitPrice: l.effectiveUnitPrice,
              specialPromoId: l.specialPromoId,
              lineTotal: l.lineTotal,
              note: notes.get(l.menuItemId) ?? null,
            })),
          },
          events: {
            create: {
              toStatus: 'PENDING_MERCHANT',
              actorId: userId,
              actorRole: 'CUSTOMER',
              createdAt: at,
            },
          },
        },
      });

      // Pemakaian promo: voucher pesanan + voucher ongkir + setiap harga spesial yang terpakai
      // (kuota & batas pelanggan).
      const redemptions = new Map<string, number>();
      if (appliedPromo) redemptions.set(appliedPromo.promoId, appliedPromo.itemDiscount);
      if (appliedDeliveryPromo)
        redemptions.set(appliedDeliveryPromo.promoId, appliedDeliveryPromo.deliveryDiscount);
      for (const l of quote.lines) {
        if (!l.specialPromoId) continue;
        redemptions.set(
          l.specialPromoId,
          (redemptions.get(l.specialPromoId) ?? 0) + (l.unitPrice - l.effectiveUnitPrice) * l.qty,
        );
      }
      for (const [promoId, discount] of redemptions) {
        await this.promos.redeem(tx, { promoId, userId, orderId: created.id, discount, at });
      }

      // Saldo tersedia → ditahan (409 INSUFFICIENT_BALANCE membatalkan seluruh transaksi).
      await this.ledger.post(
        {
          type: 'ORDER_HOLD',
          idempotencyKey: `order:hold:${created.id}`,
          description: `Pesanan ${created.code} · ${created.shopName}`,
          reference: { type: 'order', id: created.id, code: created.code },
          createdById: userId,
          lines: [
            { account: { userId, type: 'USER_AVAILABLE' }, debit: created.total },
            { account: { userId, type: 'USER_HELD' }, credit: created.total },
          ],
        },
        tx,
      );
      return created;
    });

    await this.queue.add(
      'auto-cancel',
      { orderId: order.id },
      {
        delay: Math.max(0, order.merchantDeadline.getTime() - Date.now()),
        jobId: `order-auto-cancel-${order.id}`,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
    this.emit(order, null);
    return (await this.tryAutoAccept(order)) ?? order;
  }

  /**
   * Pengaturan warung "terima otomatis": jalur yang sama dengan tombol "Terima pesanan" (state
   * machine, jejak, notifikasi, hapus job batal otomatis) dengan "Siap dalam" bawaan warung.
   * Dijalankan setelah checkout commit; kegagalan apa pun hanya dicatat — pesanan tetap
   * PENDING_MERCHANT dan warung bisa menerima manual.
   */
  async tryAutoAccept(order: Pick<Order, 'id' | 'shopId'>): Promise<Order | null> {
    try {
      const cfg = await this.shops.autoAcceptConfig(order.shopId, order.id);
      if (!cfg) return null;
      return await this.accept(
        { role: 'MERCHANT', userId: cfg.ownerId, scope: { shopId: order.shopId } },
        order.id,
        cfg.prepMinutes,
        AUTO_ACCEPT_NOTE,
      );
    } catch (err) {
      this.logger.warn(`Terima otomatis gagal untuk pesanan ${order.id}: ${String(err)}`);
      return null;
    }
  }

  // ───────────── Transisi ─────────────

  accept(actor: ActorRef, id: string, prepMinutes: number, note?: string): Promise<Order> {
    return this.transition(actor, id, 'ACCEPT', { prepMinutes }, note);
  }

  reject(actor: ActorRef, id: string, reason: string): Promise<Order> {
    return this.transition(actor, id, 'REJECT', { cancelNote: reason }, reason);
  }

  cancelByCustomer(
    actor: ActorRef,
    id: string,
    reason: OrderCancelReason,
    note?: string,
  ): Promise<Order> {
    return this.transition(
      actor,
      id,
      'CANCEL',
      { cancelReason: reason, cancelNote: note ?? null },
      note ?? reason,
    );
  }

  startCooking(actor: ActorRef, id: string): Promise<Order> {
    return this.transition(actor, id, 'START_COOKING');
  }

  markReady(actor: ActorRef, id: string): Promise<Order> {
    return this.transition(actor, id, 'MARK_READY');
  }

  /** "Serahkan ke kurir" — hanya bila kurir sudah ditugaskan (kode pesanan dicocokkan di app). */
  handOver(actor: ActorRef, id: string): Promise<Order> {
    return this.transition(actor, id, 'HAND_OVER');
  }

  /**
   * "Serahkan" (K02). Foto bukti serah terima opsional (DELIVERY_PROOF, privat) — status dicek dulu
   * agar pesanan yang sudah batal menjawab 409, bukan error unggahan.
   */
  async deliver(actor: ActorRef, id: string, proofPublicId?: string): Promise<Order> {
    if (!proofPublicId) return this.transition(actor, id, 'DELIVER');
    await this.assertCanTransition(actor, id, 'DELIVER');
    const proof = await this.uploads.verify(actor.userId!, 'DELIVERY_PROOF', proofPublicId);
    return this.transition(
      actor,
      id,
      'DELIVER',
      { deliveryProofAssetId: proof.asset.id },
      undefined,
      async (tx) => {
        await this.uploads.markAttached(proof.asset, proof.resource, tx);
      },
    );
  }

  // ───────────── Tahap kurir (K02) ─────────────

  /** "Saya sudah di warung" — hanya mencatat waktu (idempoten), status tidak berubah. */
  async courierArrivedPickup(actor: ActorRef, id: string, now: Date = new Date()): Promise<void> {
    await this.markArrival(actor, id, ARRIVE_PICKUP_STATUSES, 'courierArrivedPickupAt', now);
  }

  /** "Saya sudah di tujuan" — hanya saat pesanan dibawa (PICKED_UP), idempoten. */
  async courierArrivedDrop(actor: ActorRef, id: string, now: Date = new Date()): Promise<void> {
    await this.markArrival(actor, id, ['PICKED_UP'], 'courierArrivedDropAt', now);
  }

  /**
   * "Ambil pesanan" lewat aplikasi kurir: READY → PICKED_UP lewat jalur yang sama dengan tombol
   * warung "Serahkan ke kurir" (state machine, jejak, event & notifikasi). Kurir wajib mencentang
   * SEMUA item yang tidak dihapus dan mengunggah foto bukti jemput (PICKUP_PROOF, privat).
   */
  async courierPickUp(
    actor: ActorRef,
    id: string,
    proofPublicId: string,
    checkedItemIds: string[],
  ): Promise<Order> {
    const order = await this.assertCanTransition(actor, id, 'PICK_UP');
    const active = await this.prisma.orderItem.findMany({
      where: { orderId: id, removedAt: null },
      select: { id: true },
    });
    const checked = new Set(checkedItemIds);
    if (
      checked.size !== checkedItemIds.length ||
      checked.size !== active.length ||
      active.some((i) => !checked.has(i.id))
    ) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'checkedItemIds', messages: ['Cek semua item sebelum mengambil pesanan.'] }],
      );
    }
    const proof = await this.uploads.verify(actor.userId!, 'PICKUP_PROOF', proofPublicId);
    return this.transition(
      actor,
      order.id,
      'PICK_UP',
      { pickedItemsChecked: true, pickupProofAssetId: proof.asset.id },
      undefined,
      async (tx) => {
        await this.uploads.markAttached(proof.asset, proof.resource, tx);
      },
    );
  }

  /** Keputusan tiket: "Selesaikan order" — warung & kurir dibayar (hanya setelah diambil kurir). */
  adminComplete(adminId: string, id: string, note?: string): Promise<Order> {
    return this.transition(
      { role: 'ADMIN', userId: adminId, scope: {} },
      id,
      'ADMIN_COMPLETE',
      {},
      note,
    );
  }

  /** Keputusan tiket: "Batalkan pesanan" — semua dana kembali ke pelanggan. */
  adminCancel(adminId: string, id: string, note: string): Promise<Order> {
    return this.transition(
      { role: 'ADMIN', userId: adminId, scope: {} },
      id,
      'ADMIN_CANCEL',
      { cancelNote: note },
      note,
    );
  }

  /**
   * Keputusan tiket "Ganti kurir": kurir dilepas selama pesanan belum diambil (ACCEPTED/COOKING/
   * READY). Status tidak berubah; penugasan & waktu tiba kurir dihapus. Dispatch mencari kurir lain
   * (tanpa kurir lama) bila sudah COOKING/READY; ACCEPTED menunggu "Mulai masak" seperti biasa.
   */
  async adminUnassignCourier(
    adminId: string,
    id: string,
    courierId: string,
    note: string | null = null,
  ): Promise<Order> {
    const { before, after } = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id } });
      if (!order) throw new NotFoundException();
      const r = await tx.order.updateMany({
        where: { id, courierId, status: { in: [...COURIER_ASSIGNABLE] } },
        data: { courierId: null, courierAssignedAt: null, courierArrivedPickupAt: null },
      });
      if (r.count !== 1) {
        throw this.invalid(order.status, 'Kurir pesanan ini tidak bisa diganti saat ini.');
      }
      await tx.orderEvent.create({
        data: {
          orderId: id,
          fromStatus: order.status,
          toStatus: order.status,
          actorId: adminId,
          actorRole: 'ADMIN',
          note: `${COURIER_UNASSIGNED_NOTE}${courierId}`,
        },
      });
      return { before: order, after: await tx.order.findUniqueOrThrow({ where: { id } }) };
    });
    this.emit(after, before.status, false, { courierId, stage: courierStage(before), note });
    return after;
  }

  /**
   * M13 "Menu habis → Hapus & lanjutkan": item dihapus saat ACCEPTED/COOKING, selisih dikembalikan
   * dari saldo ditahan. Diskon promo keranjang disesuaikan proporsional (promo tetap berlaku walau
   * min. belanja tidak lagi terpenuhi); ongkir & potongan ongkir tidak berubah; pembagian hasil
   * dihitung ulang dengan persen yang dibekukan saat checkout.
   */
  async removeItems(
    actor: ActorRef,
    id: string,
    orderItemIds: string[],
    opts: { dryRun?: boolean; note?: string } = {},
  ): Promise<{ refund: number; total: number; merchantEarning: number; removedItemIds: string[] }> {
    const order = await this.prisma.order.findFirst({
      where: { AND: [actor.scope, { id }] },
      include: { items: true },
    });
    if (!order) throw new NotFoundException();
    if (order.status !== 'ACCEPTED' && order.status !== 'COOKING') throw this.invalid(order.status);
    const active = order.items.filter((i) => !i.removedAt);
    const ids = [...new Set(orderItemIds)];
    if (!ids.length || ids.some((x) => !active.find((i) => i.id === x))) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'itemIds', messages: ['Pilih menu yang ada di pesanan ini.'] }],
      );
    }
    const remaining = active.filter((i) => !ids.includes(i.id));
    if (!remaining.length) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [
          {
            field: 'itemIds',
            messages: ['Semua menu habis? Tolak pesanan agar saldo pelanggan kembali penuh.'],
          },
        ],
      );
    }
    const subtotal = remaining.reduce((s, i) => s + i.lineTotal, 0);
    const originalSubtotal = remaining.reduce((s, i) => s + i.unitPrice * i.qty, 0);
    const itemDiscount =
      order.subtotal > 0 ? Math.round((order.itemDiscount * subtotal) / order.subtotal) : 0;
    const split = splitOrder({
      subtotal,
      itemDiscount,
      deliveryFee: order.deliveryFee,
      deliveryDiscount: order.deliveryDiscount,
      commissionPct: order.commissionPct,
      courierCutPct: order.courierCutPct,
    });
    const refund = order.total - split.total;
    const preview = {
      refund,
      total: split.total,
      merchantEarning: split.merchantEarning,
      removedItemIds: ids,
    };
    if (opts.dryRun) return preview;

    await this.prisma.$transaction(async (tx) => {
      const r = await tx.order.updateMany({
        where: { id, status: { in: ['ACCEPTED', 'COOKING'] }, total: order.total },
        data: {
          originalSubtotal,
          subtotal,
          itemDiscount,
          total: split.total,
          merchantEarning: split.merchantEarning,
          courierEarning: split.courierEarning,
          platformEarning: split.platformEarning,
        },
      });
      if (r.count !== 1) throw this.invalid(order.status); // keduluan perubahan lain
      await tx.orderItem.updateMany({
        where: { id: { in: ids }, orderId: id },
        data: { removedAt: new Date() },
      });
      await tx.orderEvent.create({
        data: {
          orderId: id,
          fromStatus: order.status,
          toStatus: order.status,
          actorId: actor.userId,
          actorRole: actor.role,
          note: `ITEMS_REMOVED:${ids.join(',')}${opts.note ? ` — ${opts.note}` : ''}`,
        },
      });
      if (refund > 0) {
        await this.ledger.post(
          {
            type: 'ORDER_ADJUSTED',
            idempotencyKey: `order:remove-items:${id}:${[...ids].sort().join(',')}`,
            description: `Menu habis, selisih ${order.code} dikembalikan`,
            reference: { type: 'order', id, code: order.code },
            createdById: actor.userId ?? undefined,
            lines: [
              { account: { userId: order.customerId, type: 'USER_HELD' }, debit: refund },
              { account: { userId: order.customerId, type: 'USER_AVAILABLE' }, credit: refund },
            ],
          },
          tx,
        );
      }
    });

    const names = order.items
      .filter((i) => ids.includes(i.id))
      .map((i) => i.name)
      .join(', ');
    await this.notifications.notify(order.customerId, {
      category: 'ORDER',
      type: 'order.items_removed',
      title: 'Ada menu yang habis',
      body: `${names} dihapus dari ${order.code}. Selisih ${rupiah(refund)} dikembalikan ke saldo.`,
      data: { type: 'FOOD', id, code: order.code },
    });
    return preview;
  }

  /** Job 5 menit / sapuan berkala. false bila pesanan sudah direspons warung. */
  async autoCancel(id: string, now: Date = new Date()): Promise<boolean> {
    const order = await this.prisma.order.findUnique({
      where: { id },
      select: { status: true, merchantDeadline: true },
    });
    if (!order || order.status !== 'PENDING_MERCHANT' || order.merchantDeadline > now) return false;
    try {
      await this.transition(
        { role: 'SYSTEM', userId: null, scope: {} },
        id,
        'AUTO_CANCEL',
        {},
        'Warung tidak merespons 5 menit',
      );
      return true;
    } catch (err) {
      if (err instanceof AppException && err.getStatus() === 409) return false; // keduluan warung
      throw err;
    }
  }

  async autoCancelOverdue(now: Date = new Date()): Promise<number> {
    const overdue = await this.prisma.order.findMany({
      where: { status: 'PENDING_MERCHANT', merchantDeadline: { lte: now } },
      select: { id: true },
      take: 200,
    });
    let n = 0;
    for (const o of overdue) if (await this.autoCancel(o.id, now)) n++;
    return n;
  }

  /**
   * Hook penugasan kurir — dipanggil dispatch (Fase 8). Kurir harus aktif & berperan COURIER;
   * pesanan belum punya kurir dan berstatus ACCEPTED/COOKING/READY.
   */
  async assignCourier(orderId: string, courierId: string): Promise<Order> {
    const courier = await this.users.findById(courierId);
    if (courier?.role !== 'COURIER' || courier.status !== 'ACTIVE') {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Kurir tidak valid.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const assigned = await this.prisma.$transaction(async (tx) => {
      const r = await tx.order.updateMany({
        where: { id: orderId, courierId: null, status: { in: [...COURIER_ASSIGNABLE] } },
        data: { courierId, courierAssignedAt: new Date() },
      });
      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order) throw new NotFoundException();
      if (r.count !== 1)
        throw this.invalid(order.status, 'Pesanan tidak bisa diberi kurir saat ini.');
      await tx.orderEvent.create({
        data: {
          orderId,
          fromStatus: order.status,
          toStatus: order.status,
          actorId: null,
          actorRole: 'SYSTEM',
          note: `COURIER_ASSIGNED:${courierId}`,
        },
      });
      return { ...order, courierId };
    });
    this.emit(assigned, assigned.status, true);
    return assigned;
  }

  /** Merchant menutup banner pembatalan (M01). */
  async acknowledgeCancellation(actor: ActorRef, id: string): Promise<void> {
    const r = await this.prisma.order.updateMany({
      where: { AND: [actor.scope, { id, status: 'CANCELLED_BY_CUSTOMER', merchantAckAt: null }] },
      data: { merchantAckAt: new Date() },
    });
    if (
      r.count === 0 &&
      !(await this.prisma.order.count({ where: { AND: [actor.scope, { id }] } }))
    ) {
      throw new NotFoundException();
    }
  }

  /** Cek kepemilikan (404) & tabel transisi (409) tanpa menulis — sebelum verifikasi unggahan. */
  private async assertCanTransition(
    actor: ActorRef,
    id: string,
    action: OrderAction,
  ): Promise<Order> {
    const order = await this.prisma.order.findFirst({ where: { AND: [actor.scope, { id }] } });
    if (!order) throw new NotFoundException();
    try {
      nextStatus(order.status, action, actor.role);
    } catch (err) {
      if (err instanceof IllegalTransitionError) throw this.invalid(order.status);
      throw err;
    }
    return order;
  }

  /** Catat waktu tiba (idempoten): 404 bila bukan pesanan aktor, 409 bila status tidak sesuai. */
  private async markArrival(
    actor: ActorRef,
    id: string,
    statuses: readonly OrderStatus[],
    field: 'courierArrivedPickupAt' | 'courierArrivedDropAt',
    now: Date,
  ): Promise<void> {
    const r = await this.prisma.order.updateMany({
      where: { AND: [actor.scope, { id, status: { in: [...statuses] }, [field]: null }] },
      data: { [field]: now },
    });
    if (r.count === 1) return;
    const order = await this.prisma.order.findFirst({ where: { AND: [actor.scope, { id }] } });
    if (!order) throw new NotFoundException();
    if (!statuses.includes(order.status)) throw this.invalid(order.status);
  }

  /** Inti semua transisi: cek kepemilikan (404), tabel transisi (409), update bersyarat + ledger + jejak. */
  private async transition(
    actor: ActorRef,
    id: string,
    action: OrderAction,
    data: Prisma.OrderUncheckedUpdateManyInput = {},
    note?: string,
    inTx?: (tx: Tx) => Promise<void>,
  ): Promise<Order> {
    const order = await this.prisma.order.findFirst({ where: { AND: [actor.scope, { id }] } });
    if (!order) throw new NotFoundException();

    let to: OrderStatus;
    try {
      to = nextStatus(order.status, action, actor.role);
    } catch (err) {
      if (!(err instanceof IllegalTransitionError)) throw err;
      if (action === 'CANCEL') {
        throw new AppException(
          ErrorCode.ORDER_NOT_CANCELLABLE,
          'Pesanan sudah diproses warung, jadi tidak bisa dibatalkan.',
          HttpStatus.CONFLICT,
          { status: order.status },
        );
      }
      throw this.invalid(order.status);
    }
    if (action === 'HAND_OVER' && !order.courierId) {
      throw new AppException(
        ErrorCode.ORDER_COURIER_NOT_ASSIGNED,
        'Belum ada kurir untuk pesanan ini.',
        HttpStatus.CONFLICT,
      );
    }

    const now = new Date();
    const stamp = TIMESTAMP_OF[to];
    const updated = await this.prisma.$transaction(async (tx) => {
      const r = await tx.order.updateMany({
        where: { id, status: order.status },
        data: { ...data, status: to, ...(stamp && { [stamp]: now }) },
      });
      if (r.count !== 1) throw this.invalid(order.status); // keduluan aksi lain
      await tx.orderEvent.create({
        data: {
          orderId: id,
          fromStatus: order.status,
          toStatus: to,
          actorId: actor.userId,
          actorRole: actor.role,
          note: note ?? null,
        },
      });
      if (inTx) await inTx(tx);
      if (REFUND_ACTIONS.has(action)) await this.refund(tx, order, actor.userId);
      if (action === 'DELIVER' || action === 'ADMIN_COMPLETE') {
        await this.settle(tx, order, actor.userId);
      }
      return tx.order.findUniqueOrThrow({ where: { id } });
    });

    if (TRANSITIONS[action].from.includes('PENDING_MERCHANT') && action !== 'AUTO_CANCEL') {
      await this.queue.remove(`order-auto-cancel-${id}`).catch((e: unknown) => {
        this.logger.warn(`Gagal menghapus job batal otomatis ${id}: ${String(e)}`);
      });
    }
    this.emit(updated, order.status);
    return updated;
  }

  private emit(
    o: Order,
    prevStatus: string | null,
    courierAssigned = false,
    courierUnassigned?: CourierUnassigned,
  ): void {
    const event: JobStatusEvent = {
      type: 'FOOD',
      id: o.id,
      code: o.code,
      status: o.status,
      prevStatus,
      courierId: o.courierId,
      customerId: o.customerId,
      courierAssigned,
      ...(courierUnassigned && { courierUnassigned }),
      at: new Date(),
    };
    // Listener (chat, dispatch, notifikasi, tracking) tidak ditunggu request, tetapi dilacak agar
    // shutdown menunggunya selesai (lihat BackgroundTasksDrain).
    runInBackground(this.events.emitAsync(JOB_STATUS_EVENT, event));
  }

  /** Refund penuh: ditahan → tersedia, kuota promo dikembalikan. */
  private async refund(tx: Tx, order: Order, actorId: string | null): Promise<void> {
    await this.ledger.post(
      {
        type: 'ORDER_REFUND',
        idempotencyKey: `order:refund:${order.id}`,
        description: `Refund pesanan ${order.code}`,
        reference: { type: 'order', id: order.id, code: order.code },
        createdById: actorId ?? undefined,
        lines: [
          { account: { userId: order.customerId, type: 'USER_HELD' }, debit: order.total },
          { account: { userId: order.customerId, type: 'USER_AVAILABLE' }, credit: order.total },
        ],
      },
      tx,
    );
    await this.promos.release(tx, order.id);
  }

  /** DELIVERED: saldo ditahan pelanggan dibagi ke warung, kurir, komisi (dibekukan saat checkout). */
  private async settle(tx: Tx, order: Order, actorId: string | null): Promise<void> {
    const pickup = await this.shops.pickupInfo(order.shopId);
    await this.ledger.post(
      {
        type: 'ORDER_SETTLED',
        idempotencyKey: `order:settle:${order.id}`,
        description: `Pesanan ${order.code} selesai`,
        reference: { type: 'order', id: order.id, code: order.code },
        createdById: actorId ?? undefined,
        lines: settlementLines({
          customerId: order.customerId,
          merchantId: pickup.ownerId,
          courierId: order.courierId!,
          total: order.total,
          merchantEarning: order.merchantEarning,
          courierEarning: order.courierEarning,
          platformEarning: order.platformEarning,
        }),
      },
      tx,
    );
  }

  private async nextCode(tx: Tx): Promise<string> {
    const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('order_code_seq') AS n`;
    return `ANT-${rows[0].n}`;
  }

  private invalid(
    status: OrderStatus,
    message = 'Aksi ini tidak sesuai status pesanan.',
  ): AppException {
    return new AppException(ErrorCode.ORDER_INVALID_TRANSITION, message, HttpStatus.CONFLICT, {
      status,
    });
  }
}
