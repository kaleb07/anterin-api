import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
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
import {
  decryptAesGcm,
  encryptAesGcm,
  hmacSha256,
  randomNumericCode,
  safeEqual,
} from '@/common/utils/crypto';
import type { LatLng } from '@/common/utils/geo';
import { appConfig, type AppConfig } from '@/config/app.config';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { MapsService } from '@/infrastructure/maps/maps.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Parcel, Prisma } from '@/infrastructure/prisma/generated/client';
import type { ParcelCancelReason, ParcelStatus } from '@/infrastructure/prisma/generated/enums';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AddressesService } from '@/modules/addresses/addresses.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { ServiceAreasService, areaError } from '@/modules/service-areas/service-areas.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { TicketsService } from '@/modules/tickets/tickets.service';
import { NotificationsService } from '@/modules/notifications/notifications.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { UsersService } from '@/modules/users/users.service';
import type {
  CreateParcelDto,
  ParcelPointDto,
  ParcelQuoteDto,
  ParcelQuoteResponse,
} from './dto/parcel.dto';
import {
  type ParcelAction,
  type ParcelActor,
  IllegalParcelTransitionError,
  PARCEL_REFUND_ACTIONS,
  PARCEL_SIZES,
  PIN_MAX_ATTEMPTS,
  nextParcelStatus,
  parcelCourierStage,
  parcelFee,
  parcelSettlementLines,
  splitParcel,
} from './parcel-rules';

type Tx = Prisma.TransactionClient;

export interface ParcelActorRef {
  role: ParcelActor;
  userId: string | null;
  scope: Prisma.ParcelWhereInput;
}

interface ResolvedPoint {
  address: string;
  detail: string | null;
  note: string | null;
  location: LatLng;
  name: string | null;
  phone: string | null;
}

const TIMESTAMP_OF: Partial<Record<ParcelStatus, keyof Parcel>> = {
  ASSIGNED: 'assignedAt',
  PICKED_UP: 'pickedUpAt',
  IN_TRANSIT: 'inTransitAt',
  DELIVERED: 'deliveredAt',
  NO_COURIER: 'cancelledAt',
  CANCELLED_BY_CUSTOMER: 'cancelledAt',
  CANCELLED_BY_ADMIN: 'cancelledAt',
};

/**
 * Kirim barang (Fase 7): ongkir ditahan saat dibuat, PIN serah terima terenkripsi, foto bukti
 * jemput wajib, selesai hanya bila PIN cocok (maks 5×, lalu terkunci + tiket otomatis).
 */
@Injectable()
export class ParcelsService {
  private readonly logger = new Logger(ParcelsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly addresses: AddressesService,
    private readonly users: UsersService,
    private readonly uploads: UploadsService,
    private readonly tickets: TicketsService,
    private readonly maps: MapsService,
    private readonly settings: SettingsService,
    private readonly areas: ServiceAreasService,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
    @Inject(appConfig.KEY) private readonly app: AppConfig,
    @InjectQueue(QueueName.PARCELS) private readonly queue: Queue<{ parcelId: string }>,
    private readonly events: EventEmitter2,
    private readonly notifications: NotificationsService,
  ) {}

  // ───────────── Quote & buat (05, 05e) ─────────────

  async quote(userId: string, dto: ParcelQuoteDto): Promise<ParcelQuoteResponse> {
    const [pickup, drop] = await Promise.all([
      this.resolvePoint(userId, dto.pickup, 'pickup'),
      this.resolvePoint(userId, dto.drop, 'drop'),
    ]);
    return this.price(dto, pickup.location, drop.location);
  }

  async create(userId: string, dto: CreateParcelDto, at: Date = new Date()): Promise<Parcel> {
    const [sender, pickup, drop, fees, timeouts] = await Promise.all([
      this.users.getActive(userId),
      this.resolvePoint(userId, dto.pickup, 'pickup'),
      this.resolvePoint(userId, dto.drop, 'drop'),
      this.settings.get('finance.fees'),
      this.settings.get('operations.timeouts'),
    ]);
    const quote = await this.price(dto, pickup.location, drop.location);
    if (!quote.area.ok) {
      const check = await this.areas.availability(
        quote.area.point === 'DROP' ? drop.location : pickup.location,
        'parcel',
        at,
      );
      throw areaError(check, quote.area.point ?? 'PICKUP');
    }
    if (quote.total !== dto.expectedTotal) {
      throw new AppException(
        ErrorCode.ORDER_PRICE_CHANGED,
        'Ongkir berubah. Periksa lagi sebelum membayar.',
        HttpStatus.CONFLICT,
        { total: quote.total, quote },
      );
    }
    const split = splitParcel(quote.total, fees.courierCutPct);
    const courierNote = [pickup.note, dto.courierNote].filter(Boolean).join(' · ') || null;

    const parcel = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('order_code_seq') AS n`;
      const created = await tx.parcel.create({
        data: {
          code: `ANT-${rows[0].n}`,
          senderId: userId,
          areaId: quote.area.id,
          pickupAddress: pickup.address,
          pickupDetail: pickup.detail,
          pickupLat: pickup.location.lat,
          pickupLng: pickup.location.lng,
          senderName: pickup.name ?? sender.name, // kontak di titik jemput (alamat tersimpan) atau pemilik akun
          senderPhone: pickup.phone ?? sender.phone,
          dropAddress: drop.address,
          dropDetail: drop.detail,
          dropLat: drop.location.lat,
          dropLng: drop.location.lng,
          receiverName: dto.receiverName,
          receiverPhone: dto.receiverPhone,
          courierNote,
          size: dto.size,
          weightGrams: dto.weightKg * 1000,
          goodsType: dto.goodsType,
          goodsNote: dto.goodsNote ?? null,
          prohibitedConsentAt: at,
          baseFee: quote.baseFee,
          weightFee: quote.weightFee,
          total: quote.total,
          distanceMeters: Math.round(quote.distanceKm * 1000),
          travelMinutes: quote.durationMin,
          courierCutPct: fees.courierCutPct,
          courierEarning: split.courierEarning,
          platformEarning: split.platformEarning,
          pinEnc: encryptAesGcm(this.auth.encryptionKey, randomNumericCode(4)),
          searchDeadline: new Date(at.getTime() + timeouts.courierSearchMinutes * 60_000),
          createdAt: at,
          events: {
            create: {
              toStatus: 'SEARCHING_COURIER',
              actorId: userId,
              actorRole: 'CUSTOMER',
              createdAt: at,
            },
          },
        },
      });
      await this.ledger.post(
        {
          type: 'PARCEL_HOLD',
          idempotencyKey: `parcel:hold:${created.id}`,
          description: `Kirim barang ${created.code}`,
          reference: { type: 'parcel', id: created.id, code: created.code },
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
      'expire-search',
      { parcelId: parcel.id },
      {
        delay: Math.max(0, parcel.searchDeadline.getTime() - Date.now()),
        jobId: `parcel-expire-${parcel.id}`,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
    this.emit(parcel, null);
    return parcel;
  }

  // ───────────── Transisi ─────────────

  cancel(
    actor: ParcelActorRef,
    id: string,
    reason: ParcelCancelReason,
    note?: string,
  ): Promise<Parcel> {
    return this.transition(
      actor,
      id,
      'CANCEL',
      { cancelReason: reason, cancelNote: note ?? null },
      note ?? reason,
    );
  }

  /** Hook penugasan kurir — dipanggil dispatch (Fase 8). */
  async assignCourier(parcelId: string, courierId: string): Promise<Parcel> {
    const courier = await this.users.findById(courierId);
    if (courier?.role !== 'COURIER' || courier.status !== 'ACTIVE') {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Kurir tidak valid.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const parcel = await this.transition(
      { role: 'SYSTEM', userId: null, scope: {} },
      parcelId,
      'ASSIGN',
      { courierId },
      `COURIER_ASSIGNED:${courierId}`,
    );
    await this.removeJob(`parcel-expire-${parcelId}`);
    return parcel;
  }

  /** "Saya sudah di lokasi jemput" (K13) — hanya mencatat waktu, status tetap ASSIGNED. */
  async arrivedAtPickup(actor: ParcelActorRef, id: string): Promise<void> {
    const r = await this.prisma.parcel.updateMany({
      where: { AND: [actor.scope, { id, status: 'ASSIGNED', arrivedAtPickupAt: null }] },
      data: { arrivedAtPickupAt: new Date() },
    });
    if (r.count === 1) return;
    const p = await this.prisma.parcel.findFirst({ where: { AND: [actor.scope, { id }] } });
    if (!p) throw new NotFoundException();
    if (p.status !== 'ASSIGNED') throw this.invalid(p.status);
  }

  /** Jemput paket — foto bukti wajib (PICKUP_PROOF, privat). */
  async pickUp(actor: ParcelActorRef, id: string, proofPublicId: string): Promise<Parcel> {
    const p = await this.getScoped(actor, id);
    // Status dicek dulu agar kiriman yang sudah batal menjawab 409, bukan error unggahan.
    try {
      nextParcelStatus(p.status, 'PICK_UP', actor.role);
    } catch (err) {
      if (err instanceof IllegalParcelTransitionError) throw this.invalid(p.status);
      throw err;
    }
    const proof = await this.uploads.verify(actor.userId!, 'PICKUP_PROOF', proofPublicId);
    return this.transition(actor, id, 'PICK_UP', {}, undefined, async (tx) => {
      const attached = await this.uploads.markAttached(proof.asset, proof.resource, tx);
      await tx.parcel.update({ where: { id }, data: { pickupProofAssetId: attached.id } });
    });
  }

  /** "Saya sudah di lokasi tujuan" — hanya mencatat waktu (idempoten), status tetap IN_TRANSIT. */
  async arrivedAtDrop(actor: ParcelActorRef, id: string): Promise<void> {
    const r = await this.prisma.parcel.updateMany({
      where: { AND: [actor.scope, { id, status: 'IN_TRANSIT', arrivedAtDropAt: null }] },
      data: { arrivedAtDropAt: new Date() },
    });
    if (r.count === 1) return;
    const p = await this.prisma.parcel.findFirst({ where: { AND: [actor.scope, { id }] } });
    if (!p) throw new NotFoundException();
    if (p.status !== 'IN_TRANSIT') throw this.invalid(p.status);
  }

  startDelivery(actor: ParcelActorRef, id: string): Promise<Parcel> {
    return this.transition(actor, id, 'START_DELIVERY');
  }

  /** Keputusan tiket (mis. PIN terkunci): tandai diterima tanpa PIN, kurir dibayar. */
  adminComplete(adminId: string, id: string, note?: string): Promise<Parcel> {
    return this.transition(
      { role: 'ADMIN', userId: adminId, scope: {} },
      id,
      'ADMIN_COMPLETE',
      {},
      note,
    );
  }

  /** Keputusan tiket: batalkan kiriman, ongkir kembali penuh ke pengirim. */
  adminCancel(adminId: string, id: string, note: string): Promise<Parcel> {
    return this.transition(
      { role: 'ADMIN', userId: adminId, scope: {} },
      id,
      'ADMIN_CANCEL',
      { cancelNote: note },
      note,
    );
  }

  /**
   * Keputusan tiket "Ganti kurir": hanya sebelum paket diambil (ASSIGNED). Kurir & waktu tiba
   * dilepas, kiriman kembali SEARCHING_COURIER dengan batas pencarian baru (dispatch mengulang
   * pencarian tanpa kurir lama; tanpa kurir sampai batas → NO_COURIER + refund seperti biasa).
   */
  async adminUnassignCourier(
    adminId: string,
    id: string,
    courierId: string,
    note: string | null = null,
    now: Date = new Date(),
  ): Promise<Parcel> {
    const timeouts = await this.settings.get('operations.timeouts');
    const searchDeadline = new Date(now.getTime() + timeouts.courierSearchMinutes * 60_000);
    const { before, after } = await this.prisma.$transaction(async (tx) => {
      const p = await tx.parcel.findUnique({ where: { id } });
      if (!p) throw new NotFoundException();
      const r = await tx.parcel.updateMany({
        where: { id, courierId, status: 'ASSIGNED' },
        data: {
          status: 'SEARCHING_COURIER',
          courierId: null,
          assignedAt: null,
          arrivedAtPickupAt: null,
          searchDeadline,
        },
      });
      if (r.count !== 1) throw this.invalid(p.status);
      await tx.parcelEvent.create({
        data: {
          parcelId: id,
          fromStatus: p.status,
          toStatus: 'SEARCHING_COURIER',
          actorId: adminId,
          actorRole: 'ADMIN',
          note: `${COURIER_UNASSIGNED_NOTE}${courierId}`,
        },
      });
      return { before: p, after: await tx.parcel.findUniqueOrThrow({ where: { id } }) };
    });
    await this.removeJob(`parcel-expire-${id}`);
    await this.queue.add(
      'expire-search',
      { parcelId: id },
      {
        delay: Math.max(0, searchDeadline.getTime() - Date.now()),
        jobId: `parcel-expire-${id}`,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
    this.emit(after, before.status, false, {
      courierId,
      stage: parcelCourierStage(before),
      note,
    });
    return after;
  }

  /**
   * "Serahkan (PIN)": selesai hanya bila PIN cocok. Salah → percobaan bertambah (tersimpan walau
   * request gagal); salah ke-5 → terkunci + tiket otomatis prioritas tinggi. Foto bukti serah
   * terima opsional (DELIVERY_PROOF) diverifikasi SEBELUM PIN dicek agar unggahan yang salah tidak
   * menghabiskan percobaan PIN; aset baru ditandai terpakai bila PIN cocok.
   */
  async deliver(
    actor: ParcelActorRef,
    id: string,
    pin: string,
    proofPublicId?: string,
  ): Promise<Parcel> {
    const p = await this.getScoped(actor, id);
    if (p.pinLockedAt) throw this.locked(await this.lockTicketCode(p.id));
    try {
      nextParcelStatus(p.status, 'DELIVER', actor.role);
    } catch (err) {
      if (err instanceof IllegalParcelTransitionError) throw this.invalid(p.status);
      throw err;
    }

    const proof = proofPublicId
      ? await this.uploads.verify(actor.userId!, 'DELIVERY_PROOF', proofPublicId)
      : null;

    if (safeEqual(this.pinOf(p), pin)) {
      return this.transition(
        actor,
        id,
        'DELIVER',
        proof ? { deliveryProofAssetId: proof.asset.id } : {},
        undefined,
        proof
          ? async (tx) => {
              await this.uploads.markAttached(proof.asset, proof.resource, tx);
            }
          : undefined,
        { pinLockedAt: null },
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ pin_attempts: number; locked: boolean }[]>`
        UPDATE parcels
        SET pin_attempts = pin_attempts + 1,
            pin_locked_at = CASE WHEN pin_attempts + 1 >= ${PIN_MAX_ATTEMPTS} THEN now() ELSE NULL END,
            updated_at = now()
        WHERE id = ${id} AND status = 'IN_TRANSIT' AND pin_locked_at IS NULL
        RETURNING pin_attempts, pin_locked_at IS NOT NULL AS locked`;
      const row = rows[0];
      if (!row) return null; // keduluan: sudah terkunci/selesai
      if (row.locked) {
        const ticket = await this.tickets.createSystemTicket(tx, {
          category: 'PIN_LOCKED',
          priority: 'HIGH',
          title: 'PIN serah terima salah 5×',
          description: `Kurir memasukkan PIN salah ${PIN_MAX_ATTEMPTS}× untuk ${p.code}. Paket belum diserahkan; kiriman terkunci sampai ditangani admin.`,
          subject: { type: 'parcel', id: p.id, code: p.code },
        });
        await tx.parcelEvent.create({
          data: {
            parcelId: id,
            fromStatus: p.status,
            toStatus: p.status,
            actorId: actor.userId,
            actorRole: actor.role,
            note: `PIN_LOCKED:${ticket.code}`,
          },
        });
        return { locked: true as const, ticketCode: ticket.code, ticketId: ticket.id };
      }
      return { locked: false as const, remaining: PIN_MAX_ATTEMPTS - row.pin_attempts };
    });
    if (!result) {
      const now = await this.getScoped(actor, id);
      if (now.pinLockedAt) throw this.locked(await this.lockTicketCode(id));
      throw this.invalid(now.status);
    }
    if (result.locked) {
      await this.notifications.notifyAdmins({
        category: 'SYSTEM',
        type: 'admin.ticket_created',
        title: 'PIN serah terima terkunci',
        body: `${result.ticketCode} · ${p.code} terkunci setelah PIN salah ${PIN_MAX_ATTEMPTS}×.`,
        data: { ticketId: result.ticketId, code: result.ticketCode },
      });
      throw this.locked(result.ticketCode);
    }
    throw new AppException(
      ErrorCode.PARCEL_PIN_INVALID,
      'PIN tidak cocok.',
      HttpStatus.BAD_REQUEST,
      {
        remainingAttempts: result.remaining,
      },
    );
  }

  /** Job 15 menit / sapuan: tidak ada kurir → NO_COURIER + refund. */
  async expireSearch(id: string, now: Date = new Date()): Promise<boolean> {
    const p = await this.prisma.parcel.findUnique({
      where: { id },
      select: { status: true, searchDeadline: true },
    });
    if (!p || p.status !== 'SEARCHING_COURIER' || p.searchDeadline > now) return false;
    try {
      await this.transition(
        { role: 'SYSTEM', userId: null, scope: {} },
        id,
        'EXPIRE',
        {},
        'Tidak ada kurir tersedia',
      );
      return true;
    } catch (err) {
      if (err instanceof AppException && err.getStatus() === 409) return false;
      throw err;
    }
  }

  async expireOverdue(now: Date = new Date()): Promise<number> {
    const rows = await this.prisma.parcel.findMany({
      where: { status: 'SEARCHING_COURIER', searchDeadline: { lte: now } },
      select: { id: true },
      take: 200,
    });
    let n = 0;
    for (const r of rows) if (await this.expireSearch(r.id, now)) n++;
    return n;
  }

  // ───────────── Bantuan publik ─────────────

  pinOf(p: Pick<Parcel, 'pinEnc'>): string {
    return decryptAesGcm(this.auth.encryptionKey, p.pinEnc);
  }

  /** Token tautan lacak publik: `<id>.<hmac>` — bisa dibangun ulang tanpa disimpan, tidak bisa ditebak. */
  trackingToken(id: string): string {
    return `${id}.${hmacSha256(this.auth.encryptionKey, `parcel-track:${id}`).slice(0, 40)}`;
  }

  trackingUrl(id: string): string {
    return `${this.app.webUrl.replace(/\/$/, '')}/lacak/${this.trackingToken(id)}`;
  }

  /** null bila token tidak valid (respons 404 seragam). */
  parcelIdFromToken(token: string): string | null {
    const [id, mac] = token.split('.');
    if (!id || !mac || !/^c[a-z0-9]{24}$/.test(id)) return null;
    return safeEqual(this.trackingToken(id), token) ? id : null;
  }

  async getScoped(actor: ParcelActorRef, id: string): Promise<Parcel> {
    const p = await this.prisma.parcel.findFirst({ where: { AND: [actor.scope, { id }] } });
    if (!p) throw new NotFoundException();
    return p;
  }

  // ───────────── Internal ─────────────

  private async transition(
    actor: ParcelActorRef,
    id: string,
    action: ParcelAction,
    data: Prisma.ParcelUncheckedUpdateManyInput = {},
    note?: string,
    inTx?: (tx: Tx) => Promise<void>,
    extraWhere: Prisma.ParcelWhereInput = {},
  ): Promise<Parcel> {
    const p = await this.getScoped(actor, id);
    let to: ParcelStatus;
    try {
      to = nextParcelStatus(p.status, action, actor.role);
    } catch (err) {
      if (!(err instanceof IllegalParcelTransitionError)) throw err;
      if (action === 'CANCEL') {
        throw new AppException(
          ErrorCode.PARCEL_NOT_CANCELLABLE,
          'Paket sudah diambil kurir, jadi tidak bisa dibatalkan.',
          HttpStatus.CONFLICT,
          { status: p.status },
        );
      }
      throw this.invalid(p.status);
    }
    const stamp = TIMESTAMP_OF[to];
    const updated = await this.prisma.$transaction(async (tx) => {
      const r = await tx.parcel.updateMany({
        where: { id, status: p.status, ...extraWhere },
        data: { ...data, status: to, ...(stamp && { [stamp]: new Date() }) },
      });
      if (r.count !== 1) throw this.invalid(p.status);
      await tx.parcelEvent.create({
        data: {
          parcelId: id,
          fromStatus: p.status,
          toStatus: to,
          actorId: actor.userId,
          actorRole: actor.role,
          note: note ?? null,
        },
      });
      if (inTx) await inTx(tx);
      if (PARCEL_REFUND_ACTIONS.has(action)) await this.refund(tx, p, actor.userId);
      if (action === 'DELIVER' || action === 'ADMIN_COMPLETE')
        await this.settle(tx, p, actor.userId);
      return tx.parcel.findUniqueOrThrow({ where: { id } });
    });
    if (action === 'CANCEL' || action === 'ADMIN_CANCEL')
      await this.removeJob(`parcel-expire-${id}`);
    this.emit(updated, p.status, action === 'ASSIGN');
    return updated;
  }

  private emit(
    p: Parcel,
    prevStatus: string | null,
    courierAssigned = false,
    courierUnassigned?: CourierUnassigned,
  ): void {
    const event: JobStatusEvent = {
      type: 'PARCEL',
      id: p.id,
      code: p.code,
      status: p.status,
      prevStatus,
      courierId: p.courierId,
      customerId: p.senderId,
      courierAssigned,
      ...(courierUnassigned && { courierUnassigned }),
      at: new Date(),
    };
    // Listener (chat, dispatch, notifikasi, tracking) tidak ditunggu request, tetapi dilacak agar
    // shutdown menunggunya selesai (lihat BackgroundTasksDrain).
    runInBackground(this.events.emitAsync(JOB_STATUS_EVENT, event));
  }

  private async refund(tx: Tx, p: Parcel, actorId: string | null): Promise<void> {
    await this.ledger.post(
      {
        type: 'PARCEL_REFUND',
        idempotencyKey: `parcel:refund:${p.id}`,
        description: `Refund kirim barang ${p.code}`,
        reference: { type: 'parcel', id: p.id, code: p.code },
        createdById: actorId ?? undefined,
        lines: [
          { account: { userId: p.senderId, type: 'USER_HELD' }, debit: p.total },
          { account: { userId: p.senderId, type: 'USER_AVAILABLE' }, credit: p.total },
        ],
      },
      tx,
    );
  }

  private async settle(tx: Tx, p: Parcel, actorId: string | null): Promise<void> {
    await this.ledger.post(
      {
        type: 'PARCEL_SETTLED',
        idempotencyKey: `parcel:settle:${p.id}`,
        description: `Kirim barang ${p.code} selesai`,
        reference: { type: 'parcel', id: p.id, code: p.code },
        createdById: actorId ?? undefined,
        lines: parcelSettlementLines({
          senderId: p.senderId,
          courierId: p.courierId!,
          total: p.total,
          courierEarning: p.courierEarning,
          platformEarning: p.platformEarning,
        }),
      },
      tx,
    );
  }

  private async price(dto: ParcelQuoteDto, from: LatLng, to: LatLng): Promise<ParcelQuoteResponse> {
    if (dto.weightKg > PARCEL_SIZES[dto.size].maxKg) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [
          {
            field: 'weightKg',
            messages: [
              `Ukuran ${PARCEL_SIZES[dto.size].label} maksimal ${PARCEL_SIZES[dto.size].maxKg} kg.`,
            ],
          },
        ],
      );
    }
    const [defaults, route, pickupArea, dropArea] = await Promise.all([
      this.settings.get('pricing.parcel'),
      this.maps.route(from, to),
      // Fase 10b: area titik jemput menentukan tarif, status aktif & jam; tujuan harus di area aktif.
      this.areas.availability(from, 'parcel'),
      this.areas.availability(to, 'parcel'),
    ]);
    const areaFee = await this.areas.fees(pickupArea.area?.id);
    const tariff = {
      ...defaults,
      small: areaFee?.parcelSmall ?? defaults.small,
      medium: areaFee?.parcelMedium ?? defaults.medium,
      large: areaFee?.parcelLarge ?? defaults.large,
      perKgAbove: areaFee?.parcelPerKgAbove3 ?? defaults.perKgAbove,
    };
    const fee = parcelFee(dto.size, dto.weightKg, tariff);
    const dropOk = dropArea.available || dropArea.reason === 'CLOSED';
    const problem = !pickupArea.available
      ? { point: 'PICKUP' as const, a: pickupArea }
      : !dropOk
        ? { point: 'DROP' as const, a: dropArea }
        : null;
    return {
      size: dto.size,
      weightKg: dto.weightKg,
      ...fee,
      area: {
        ok: !problem,
        point: problem?.point ?? null,
        reason: problem?.a.reason ?? null,
        id: pickupArea.area?.id ?? null,
        name: pickupArea.area?.name ?? null,
        nextOpenAt: problem?.a.nextOpenAt ?? null,
        customFees: !!areaFee,
      },
      distanceKm: Math.round(route.distanceMeters / 100) / 10,
      durationMin: Math.max(1, Math.round(route.durationSec / 60)),
      estimated: route.source === 'ESTIMATE',
      // Jalur jemput → antar untuk peta konfirmasi (rute yang sama dengan dasar ongkir).
      polyline: route.polyline,
    };
  }

  private async resolvePoint(
    userId: string,
    p: ParcelPointDto,
    field: 'pickup' | 'drop',
  ): Promise<ResolvedPoint> {
    if (p.addressId) {
      const a = await this.addresses.getOwned(userId, p.addressId);
      return {
        address: a.address,
        detail: a.detail,
        note: a.note,
        location: a.location,
        name: a.receiverName,
        phone: a.receiverPhone,
      };
    }
    if (!p.address || !p.location) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field, messages: ['Pilih alamat tersimpan atau isi alamat & titik peta.'] }],
      );
    }
    return {
      address: p.address,
      detail: p.detail ?? null,
      note: null,
      location: p.location,
      name: null,
      phone: null,
    };
  }

  private async lockTicketCode(parcelId: string): Promise<string | null> {
    const t = await this.tickets.forSubject('parcel', parcelId);
    return t.find((x) => x.category === 'PIN_LOCKED')?.code ?? null;
  }

  private locked(ticketCode: string | null): AppException {
    return new AppException(
      ErrorCode.PARCEL_PIN_LOCKED,
      'PIN salah 5×. Kiriman dikunci dan admin sudah diberi tahu.',
      HttpStatus.LOCKED,
      { ticketCode },
    );
  }

  private invalid(status: ParcelStatus): AppException {
    return new AppException(
      ErrorCode.PARCEL_INVALID_TRANSITION,
      'Aksi ini tidak sesuai status kiriman.',
      HttpStatus.CONFLICT,
      { status },
    );
  }

  private async removeJob(jobId: string): Promise<void> {
    await this.queue.remove(jobId).catch((e: unknown) => {
      this.logger.warn(`Gagal menghapus job ${jobId}: ${String(e)}`);
    });
  }
}
