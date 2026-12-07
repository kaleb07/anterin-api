import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import type { FieldError } from '@/common/pipes/validation.pipe';
import { DAY_MS, toWibDate, wibDateStart } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, Promo, PromoItem } from '@/infrastructure/prisma/generated/client';
import { AuditService } from '@/modules/audit/audit.service';
import { liveCheck } from '@/modules/pricing/promo-rules';
import { formatHHmm, parseHHmm } from '@/modules/shops/opening-hours';
import { ShopsService } from '@/modules/shops/shops.service';
import type { PromoResponse, UpsertDeliveryPromoDto, UpsertShopPromoDto } from './dto/promo.dto';
import { toPromoRule } from './promo-rules-read.service';

type PromoWithItems = Promo & {
  items: (PromoItem & { menuItem: { name: string; price: number } })[];
};
type ScheduleDto = Omit<UpsertDeliveryPromoDto, 'amount' | 'areaIds'>;

const MAX_PERIOD_DAYS = 366;

/**
 * Manajemen promo (M06 untuk warung; admin untuk potongan ongkir platform).
 * Satu logika promo: PCT | NOMINAL | ITEM_PRICE (warung) dan DELIVERY_FEE (platform).
 */
@Injectable()
export class PromosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shops: ShopsService,
    private readonly audit: AuditService,
  ) {}

  // ───────────── Warung ─────────────

  async listForMerchant(ownerId: string): Promise<PromoResponse[]> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const rows = await this.prisma.promo.findMany({
      where: { shopId },
      include: { items: { include: { menuItem: { select: { name: true, price: true } } } } },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
    return rows.map((p) => this.toResponse(p));
  }

  async createShopPromo(ownerId: string, dto: UpsertShopPromoDto): Promise<PromoResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const { data, items } = await this.shopPromoData(shopId, dto);
    const promo = await this.prisma.promo.create({
      data: { ...data, shopId, type: dto.type, createdById: ownerId, items: { create: items } },
    });
    return this.getShopPromo(ownerId, promo.id);
  }

  async updateShopPromo(
    ownerId: string,
    id: string,
    dto: UpsertShopPromoDto,
  ): Promise<PromoResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const existing = await this.ownedShopPromo(shopId, id);
    if (existing.type !== dto.type) {
      throw this.invalid([
        { field: 'type', messages: ['Jenis promo tidak bisa diubah. Buat promo baru.'] },
      ]);
    }
    const { data, items } = await this.shopPromoData(shopId, dto, existing.status);
    await this.prisma.$transaction(async (tx) => {
      await tx.promoItem.deleteMany({ where: { promoId: id } });
      await tx.promo.update({ where: { id }, data: { ...data, items: { create: items } } });
    });
    return this.getShopPromo(ownerId, id);
  }

  async publishShopPromo(ownerId: string, id: string): Promise<PromoResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.publish(await this.ownedShopPromo(shopId, id));
    return this.getShopPromo(ownerId, id);
  }

  async setShopPromoActive(ownerId: string, id: string, active: boolean): Promise<PromoResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.setActive(await this.ownedShopPromo(shopId, id), active);
    return this.getShopPromo(ownerId, id);
  }

  async deleteShopPromo(ownerId: string, id: string): Promise<void> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.remove(await this.ownedShopPromo(shopId, id));
  }

  async getShopPromo(ownerId: string, id: string): Promise<PromoResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.ownedShopPromo(shopId, id);
    return this.toResponse(await this.loadFull(id));
  }

  // ───────────── Platform (admin) ─────────────

  async listPlatform(): Promise<PromoResponse[]> {
    const rows = await this.prisma.promo.findMany({
      where: { shopId: null },
      include: { items: { include: { menuItem: { select: { name: true, price: true } } } } },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
    return rows.map((p) => this.toResponse(p));
  }

  async createPlatform(adminId: string, dto: UpsertDeliveryPromoDto): Promise<PromoResponse> {
    const data = this.scheduleData(dto, dto.publish ? 'ACTIVE' : 'DRAFT');
    const areaIds = await this.validAreaIds(dto.areaIds);
    const promo = await this.prisma.$transaction(async (tx) => {
      const created = await tx.promo.create({
        data: { ...data, type: 'DELIVERY_FEE', amount: dto.amount, areaIds, createdById: adminId },
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'promo.create',
          entityType: 'promo',
          entityId: created.id,
          after: this.auditView(created),
        },
        tx,
      );
      return created;
    });
    return this.toResponse(await this.loadFull(promo.id));
  }

  async updatePlatform(
    adminId: string,
    id: string,
    dto: UpsertDeliveryPromoDto,
  ): Promise<PromoResponse> {
    const existing = await this.platformPromo(id);
    const data = this.scheduleData(dto, existing.status);
    const areaIds = await this.validAreaIds(dto.areaIds);
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.promo.update({
        where: { id },
        data: { ...data, amount: dto.amount, areaIds },
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'promo.update',
          entityType: 'promo',
          entityId: id,
          before: this.auditView(existing),
          after: this.auditView(updated),
        },
        tx,
      );
    });
    return this.toResponse(await this.loadFull(id));
  }

  async publishPlatform(adminId: string, id: string): Promise<PromoResponse> {
    const existing = await this.platformPromo(id);
    await this.publish(existing, adminId);
    return this.toResponse(await this.loadFull(id));
  }

  async setPlatformActive(adminId: string, id: string, active: boolean): Promise<PromoResponse> {
    await this.setActive(await this.platformPromo(id), active, adminId);
    return this.toResponse(await this.loadFull(id));
  }

  async deletePlatform(adminId: string, id: string): Promise<void> {
    await this.remove(await this.platformPromo(id), adminId);
  }

  // ───────────── Bersama ─────────────

  private async publish(p: Promo, adminId?: string): Promise<void> {
    if (p.status !== 'DRAFT') throw this.notEditable('Promo sudah diterbitkan.');
    if (p.endsAt.getTime() <= Date.now()) {
      throw this.invalid([{ field: 'endDate', messages: ['Periode promo sudah lewat.'] }]);
    }
    await this.transition(p, 'ACTIVE', 'promo.publish', adminId);
  }

  private async setActive(p: Promo, active: boolean, adminId?: string): Promise<void> {
    if (p.status === 'DRAFT') throw this.notEditable('Terbitkan promo terlebih dahulu.');
    await this.transition(
      p,
      active ? 'ACTIVE' : 'INACTIVE',
      active ? 'promo.activate' : 'promo.deactivate',
      adminId,
    );
  }

  private async transition(
    p: Promo,
    status: Promo['status'],
    action: string,
    adminId?: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.promo.update({ where: { id: p.id }, data: { status } });
      if (adminId) {
        await this.audit.record(
          {
            actorId: adminId,
            action,
            entityType: 'promo',
            entityId: p.id,
            before: { status: p.status },
            after: { status },
          },
          tx,
        );
      }
    });
  }

  /** Promo yang sudah dipakai tidak boleh dihapus (riwayat pesanan & kuota) — nonaktifkan saja. */
  private async remove(p: Promo, adminId?: string): Promise<void> {
    const used =
      p.usedCount > 0 ||
      (await this.prisma.promoRedemption.count({ where: { promoId: p.id } })) > 0;
    if (used) {
      throw new AppException(
        ErrorCode.PROMO_IN_USE,
        'Promo sudah pernah dipakai. Nonaktifkan saja.',
        HttpStatus.CONFLICT,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.promo.delete({ where: { id: p.id } });
      if (adminId) {
        await this.audit.record(
          {
            actorId: adminId,
            action: 'promo.delete',
            entityType: 'promo',
            entityId: p.id,
            before: this.auditView(p),
          },
          tx,
        );
      }
    });
  }

  /** Validasi & bentuk data promo warung per jenis. */
  private async shopPromoData(
    shopId: string,
    dto: UpsertShopPromoDto,
    currentStatus?: Promo['status'],
  ): Promise<{
    data: Omit<Prisma.PromoUncheckedCreateInput, 'type' | 'createdById'>;
    items: { menuItemId: string; specialPrice: number | null }[];
  }> {
    const errors: FieldError[] = [];
    const scope = dto.type === 'ITEM_PRICE' ? 'SELECTED' : (dto.scope ?? 'ALL');
    const items = dto.items ?? [];

    if (dto.type === 'PCT' && !dto.percent)
      errors.push({ field: 'percent', messages: ['Besar diskon wajib diisi.'] });
    if (dto.type !== 'PCT' && (dto.percent || dto.maxDiscount)) {
      errors.push({
        field: 'percent',
        messages: ['Persen & maksimal potongan hanya untuk jenis Persen.'],
      });
    }
    if (dto.type === 'NOMINAL' && !dto.amount)
      errors.push({ field: 'amount', messages: ['Besar potongan wajib diisi.'] });
    if (dto.type !== 'NOMINAL' && dto.amount)
      errors.push({ field: 'amount', messages: ['Potongan rupiah hanya untuk jenis Potongan.'] });
    if (scope === 'SELECTED' && items.length === 0)
      errors.push({ field: 'items', messages: ['Pilih minimal 1 menu.'] });
    if (scope === 'ALL' && items.length > 0)
      errors.push({ field: 'items', messages: ['Hapus daftar menu atau pilih "Menu pilihan".'] });
    if (new Set(items.map((i) => i.menuItemId)).size !== items.length) {
      errors.push({ field: 'items', messages: ['Menu tidak boleh dobel.'] });
    }
    if (dto.type === 'ITEM_PRICE' && items.some((i) => !i.specialPrice)) {
      errors.push({ field: 'items', messages: ['Harga spesial wajib diisi untuk setiap menu.'] });
    }
    if (dto.type !== 'ITEM_PRICE' && items.some((i) => i.specialPrice)) {
      errors.push({ field: 'items', messages: ['Harga spesial hanya untuk jenis Harga spesial.'] });
    }

    // Menu harus milik warung ini; harga spesial < harga normal.
    const owned = await this.shops.menuItemsOf(
      shopId,
      items.map((i) => i.menuItemId),
    );
    items.forEach((i, idx) => {
      const menu = owned.get(i.menuItemId);
      if (!menu)
        errors.push({
          field: `items.${idx}.menuItemId`,
          messages: ['Menu tidak ditemukan di warungmu.'],
        });
      else if (i.specialPrice && i.specialPrice >= menu.price) {
        errors.push({
          field: `items.${idx}.specialPrice`,
          messages: ['Harga spesial harus lebih murah dari harga normal.'],
        });
      }
    });
    if (errors.length) throw this.invalid(errors);

    const status = currentStatus ?? (dto.publish ? 'ACTIVE' : 'DRAFT');
    return {
      data: {
        ...this.scheduleData(dto, status),
        percent: dto.type === 'PCT' ? dto.percent : null,
        amount: dto.type === 'NOMINAL' ? dto.amount : null,
        maxDiscount: dto.type === 'PCT' ? (dto.maxDiscount ?? null) : null,
        minSubtotal: dto.type === 'ITEM_PRICE' ? 0 : dto.minSubtotal,
        scope,
        stackWithSpecialPrice:
          dto.type === 'ITEM_PRICE' ? false : (dto.stackWithSpecialPrice ?? false),
      },
      items: items.map((i) => ({ menuItemId: i.menuItemId, specialPrice: i.specialPrice ?? null })),
    };
  }

  /** Periode (tanggal WIB inklusif → [startsAt, endsAt)), hari, jam, kuota. */
  private scheduleData(dto: ScheduleDto, status: Promo['status']) {
    const errors: FieldError[] = [];
    let startsAt: Date | null = null;
    let endsAt: Date | null = null;
    try {
      startsAt = wibDateStart(dto.startDate);
      endsAt = new Date(wibDateStart(dto.endDate).getTime() + DAY_MS);
    } catch {
      errors.push({ field: 'startDate', messages: ['Tanggal tidak valid.'] });
    }
    if (startsAt && endsAt) {
      if (endsAt <= startsAt)
        errors.push({
          field: 'endDate',
          messages: ['Tanggal berakhir harus setelah tanggal mulai.'],
        });
      if (endsAt.getTime() - startsAt.getTime() > MAX_PERIOD_DAYS * DAY_MS) {
        errors.push({ field: 'endDate', messages: ['Periode promo maksimal 1 tahun.'] });
      }
      if (status === 'ACTIVE' && endsAt.getTime() <= Date.now()) {
        errors.push({ field: 'endDate', messages: ['Periode promo sudah lewat.'] });
      }
    }
    const hasStart = dto.startTime !== undefined;
    const hasEnd = dto.endTime !== undefined;
    let startMinute: number | null = null;
    let endMinute: number | null = null;
    if (hasStart !== hasEnd) {
      errors.push({ field: 'endTime', messages: ['Isi jam mulai dan jam selesai.'] });
    } else if (hasStart && hasEnd) {
      startMinute = parseHHmm(dto.startTime!);
      endMinute = parseHHmm(dto.endTime!);
      if (endMinute <= startMinute)
        errors.push({ field: 'endTime', messages: ['Jam selesai harus setelah jam mulai.'] });
    }
    if (errors.length) throw this.invalid(errors);

    return {
      status,
      title: dto.title,
      terms: dto.terms ?? null,
      minSubtotal: dto.minSubtotal,
      startsAt: startsAt!,
      endsAt: endsAt!,
      daysOfWeek: [...dto.daysOfWeek].sort(),
      startMinute,
      endMinute,
      quotaTotal: dto.quotaTotal ?? null,
      customerLimit: dto.customerLimit ?? 'UNLIMITED',
    };
  }

  /** Wilayah promo ongkir harus ada (kosong = semua wilayah). */
  private async validAreaIds(ids: string[] | undefined): Promise<string[]> {
    const unique = [...new Set(ids ?? [])];
    if (!unique.length) return [];
    const found = await this.prisma.serviceArea.count({ where: { id: { in: unique } } });
    if (found !== unique.length) {
      throw this.invalid([{ field: 'areaIds', messages: ['Ada wilayah yang tidak ditemukan.'] }]);
    }
    return unique;
  }

  private async ownedShopPromo(shopId: string, id: string): Promise<Promo> {
    const p = await this.prisma.promo.findFirst({ where: { id, shopId } });
    if (!p) throw new NotFoundException();
    return p;
  }

  private async platformPromo(id: string): Promise<Promo> {
    const p = await this.prisma.promo.findFirst({ where: { id, shopId: null } });
    if (!p) throw new NotFoundException();
    return p;
  }

  private loadFull(id: string): Promise<PromoWithItems> {
    return this.prisma.promo.findUniqueOrThrow({
      where: { id },
      include: { items: { include: { menuItem: { select: { name: true, price: true } } } } },
    });
  }

  toResponse(p: PromoWithItems): PromoResponse {
    return {
      id: p.id,
      type: p.type,
      status: p.status,
      title: p.title,
      terms: p.terms,
      percent: p.percent,
      amount: p.amount,
      maxDiscount: p.maxDiscount,
      minSubtotal: p.minSubtotal,
      scope: p.scope,
      stackWithSpecialPrice: p.stackWithSpecialPrice,
      startDate: toWibDate(p.startsAt),
      endDate: toWibDate(new Date(p.endsAt.getTime() - DAY_MS)),
      daysOfWeek: p.daysOfWeek,
      startTime: p.startMinute === null ? null : formatHHmm(p.startMinute),
      endTime: p.endMinute === null ? null : formatHHmm(p.endMinute),
      quotaTotal: p.quotaTotal,
      usedCount: p.usedCount,
      customerLimit: p.customerLimit,
      items: p.items.map((i) => ({
        menuItemId: i.menuItemId,
        name: i.menuItem.name,
        price: i.menuItem.price,
        specialPrice: i.specialPrice,
      })),
      areaIds: p.areaIds,
      isLiveNow: liveCheck(toPromoRule(p), new Date()) === null,
      createdAt: p.createdAt,
    };
  }

  private auditView(p: Promo): Prisma.InputJsonValue {
    return {
      type: p.type,
      status: p.status,
      title: p.title,
      amount: p.amount,
      minSubtotal: p.minSubtotal,
      startsAt: p.startsAt.toISOString(),
      endsAt: p.endsAt.toISOString(),
      quotaTotal: p.quotaTotal,
      areaIds: p.areaIds,
    };
  }

  private invalid(details: FieldError[]): AppException {
    return new AppException(
      ErrorCode.PROMO_INVALID,
      'Data promo tidak valid.',
      HttpStatus.BAD_REQUEST,
      details,
    );
  }

  private notEditable(message: string): AppException {
    return new AppException(ErrorCode.PROMO_NOT_EDITABLE, message, HttpStatus.CONFLICT);
  }
}
