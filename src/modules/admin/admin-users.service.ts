import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, User } from '@/infrastructure/prisma/generated/client';
import type { OtpPurpose, UserRole, UserStatus } from '@/infrastructure/prisma/generated/enums';
import { AuditService } from '@/modules/audit/audit.service';
import { AuthService } from '@/modules/auth/auth.service';
import { TokenService } from '@/modules/auth/token.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { NotificationsService, rupiah } from '@/modules/notifications/notifications.service';
import { PartnerApplicationsService } from '@/modules/partners/partner-applications.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { CourierAvailabilityService } from '@/modules/tracking/courier-availability.service';
import { UsersService } from '@/modules/users/users.service';

export interface AdjustBalanceInput {
  direction: 'CREDIT' | 'DEBIT';
  amount: number;
  reason: string;
  /** Lawan akun: komisi platform (default) atau kas bank admin (koreksi transfer nyata). */
  counterAccount?: 'PLATFORM' | 'ADMIN_BANK';
}

/** A07 Pengguna: daftar, detail, tangguhkan/aktifkan, penyesuaian saldo manual (wajib alasan + audit). */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly tokens: TokenService,
    private readonly auth: AuthService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly availability: CourierAvailabilityService,
    private readonly shops: ShopsService,
    private readonly partners: PartnerApplicationsService,
  ) {}

  async list(q: {
    q?: string;
    role?: UserRole;
    status?: UserStatus;
    page: number;
    limit: number;
    skip: number;
  }): Promise<Paginated<ReturnType<AdminUsersService['row']>>> {
    const where: Prisma.UserWhereInput = {
      ...(q.role && { role: q.role }),
      ...(q.status && { status: q.status }),
      ...(q.q && {
        OR: [
          { name: { contains: q.q, mode: 'insensitive' } },
          { email: { contains: q.q.toLowerCase() } },
          { phone: { contains: q.q.replace(/\D/g, '') || q.q } },
        ],
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.user.count({ where }),
    ]);
    const [balances, avatars] = await Promise.all([
      this.balances(rows.map((r) => r.id)),
      this.users.avatarUrls(rows.map((r) => r.id)),
    ]);
    return paginate(
      rows.map((u) => this.row(u, balances.get(u.id), avatars.get(u.id))),
      total,
      q,
    );
  }

  async detail(id: string) {
    const u = await this.users.findById(id);
    if (!u) throw new NotFoundException();
    const [balance, lastSession, orders, parcels, deliveries, shop, vehicles] = await Promise.all([
      this.ledger.balances(id),
      this.prisma.refreshToken.findFirst({
        where: { userId: id },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
      this.prisma.order.count({ where: { customerId: id } }),
      this.prisma.parcel.count({ where: { senderId: id } }),
      u.role === 'COURIER'
        ? Promise.all([
            this.prisma.order.count({ where: { courierId: id, status: 'DELIVERED' } }),
            this.prisma.parcel.count({ where: { courierId: id, status: 'DELIVERED' } }),
          ]).then(([a, b]) => a + b)
        : 0,
      u.role === 'MERCHANT'
        ? this.prisma.shop.findUnique({ where: { ownerId: id }, select: { id: true, name: true } })
        : null,
      u.role === 'COURIER' ? this.partners.courierVehicles([id]) : null,
    ]);
    const [shopOrders, avatars] = await Promise.all([
      shop ? this.prisma.order.count({ where: { shopId: shop.id } }) : 0,
      this.users.avatarUrls([id]),
    ]);
    return {
      ...this.row(u, balance, avatars.get(id)),
      phone: u.phone,
      emailVerifiedAt: u.emailVerifiedAt,
      lastActiveAt: lastSession?.createdAt ?? null,
      activity: {
        orders: u.role === 'MERCHANT' ? shopOrders : orders,
        parcels,
        deliveries,
      },
      shop,
      vehicle: vehicles?.get(id) ?? null,
    };
  }

  /** "Tangguhkan akun": semua sesi dicabut seketika, kurir offline, warung ditutup. */
  async suspend(adminId: string, id: string, reason: string) {
    const u = await this.target(adminId, id);
    if (u.status !== 'ACTIVE' && u.status !== 'UNVERIFIED')
      throw this.notAllowed('Akun tidak dalam status aktif.');
    await this.prisma.$transaction(async (tx) => {
      await this.users.update(id, { status: 'SUSPENDED' }, tx);
      await this.audit.record(
        {
          actorId: adminId,
          action: 'user.suspend',
          entityType: 'user',
          entityId: id,
          before: { status: u.status },
          after: { status: 'SUSPENDED', reason },
        },
        tx,
      );
    });
    await this.tokens.revokeAllSessions(id);
    if (u.role === 'COURIER') await this.availability.forceOffline(id);
    if (u.role === 'MERCHANT') await this.shops.setStatus(id, 'CLOSED').catch(() => undefined);
    return this.detail(id);
  }

  async activate(adminId: string, id: string, reason?: string) {
    const u = await this.target(adminId, id);
    if (u.status !== 'SUSPENDED') throw this.notAllowed('Akun tidak sedang ditangguhkan.');
    await this.prisma.$transaction(async (tx) => {
      await this.users.update(id, { status: 'ACTIVE' }, tx);
      await this.audit.record(
        {
          actorId: adminId,
          action: 'user.activate',
          entityType: 'user',
          entityId: id,
          before: { status: u.status },
          after: { status: 'ACTIVE', reason: reason ?? null },
        },
        tx,
      );
    });
    return this.detail(id);
  }

  /** "Penyesuaian saldo manual" — hanya untuk koreksi, lewat ledger (ADJUSTMENT) + audit log. */
  async adjustBalance(adminId: string, id: string, dto: AdjustBalanceInput) {
    const u = await this.target(adminId, id);
    const counter =
      dto.counterAccount === 'ADMIN_BANK' ? ('ADMIN_BANK' as const) : ('COMMISSION' as const);
    const credit = dto.direction === 'CREDIT';
    await this.prisma.$transaction(async (tx) => {
      await this.ledger.post(
        {
          type: 'ADJUSTMENT',
          idempotencyKey: `admin:adjust:${randomUUID()}`,
          description: `Penyesuaian admin: ${dto.reason}`,
          reference: { type: 'user', id },
          createdById: adminId,
          lines: credit
            ? [
                { account: { userId: id, type: 'USER_AVAILABLE' }, credit: dto.amount },
                { account: { system: counter }, debit: dto.amount },
              ]
            : [
                { account: { userId: id, type: 'USER_AVAILABLE' }, debit: dto.amount },
                { account: { system: counter }, credit: dto.amount },
              ],
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: adminId,
          action: 'user.balance_adjust',
          entityType: 'user',
          entityId: id,
          after: {
            direction: dto.direction,
            amount: dto.amount,
            counterAccount: counter,
            reason: dto.reason,
          },
        },
        tx,
      );
    });
    if (u.status !== 'DELETED') {
      await this.notifications.notify(id, {
        category: 'WALLET',
        type: 'wallet.adjusted',
        title: credit ? 'Saldo ditambahkan' : 'Saldo dikoreksi',
        body: `${credit ? '+' : '−'}${rupiah(dto.amount)} oleh tim Antarin: ${dto.reason}`,
      });
    }
    return this.detail(id);
  }

  /**
   * "Kirim OTP manual" (A07): admin membuat kode baru (daftar akun, reset sandi, ganti email)
   * untuk user yang emailnya tidak sampai, melihat nilainya, dan memilih apakah ikut dikirim ke
   * email tujuan. Tercatat di audit log.
   */
  async issueOtp(adminId: string, id: string, purpose: OtpPurpose, sendEmail: boolean) {
    const u = await this.target(adminId, id);
    return this.auth.adminIssueOtp(adminId, u, purpose, sendEmail);
  }

  /** Status OTP per tujuan untuk layar "Kirim OTP manual". */
  async otpOverview(adminId: string, id: string) {
    const u = await this.target(adminId, id);
    return this.auth.adminOtpOverview(u);
  }

  private row(u: User, balance?: { available: number; held: number }, avatarUrl?: string) {
    return {
      id: u.id,
      name: u.name,
      avatarUrl: avatarUrl ?? null,
      email: u.email,
      role: u.role,
      status: u.status,
      joinedAt: u.createdAt,
      balance: { available: balance?.available ?? 0, held: balance?.held ?? 0 },
    };
  }

  private async balances(ids: string[]): Promise<Map<string, { available: number; held: number }>> {
    const rows = await this.prisma.ledgerAccount.findMany({
      where: { userId: { in: ids } },
      select: { userId: true, type: true, balance: true },
    });
    const map = new Map<string, { available: number; held: number }>();
    for (const r of rows) {
      const b = map.get(r.userId!) ?? { available: 0, held: 0 };
      if (r.type === 'USER_AVAILABLE') b.available = r.balance;
      if (r.type === 'USER_HELD') b.held = r.balance;
      map.set(r.userId!, b);
    }
    return map;
  }

  private async target(adminId: string, id: string): Promise<User> {
    const u = await this.users.findById(id);
    if (!u) throw new NotFoundException();
    if (u.id === adminId) throw this.notAllowed('Tidak bisa mengubah akun sendiri.');
    if (u.role === 'ADMIN') throw this.notAllowed('Akun admin tidak bisa diubah dari sini.');
    return u;
  }

  private notAllowed(message: string): AppException {
    return new AppException(ErrorCode.USER_ACTION_NOT_ALLOWED, message, HttpStatus.CONFLICT);
  }
}
