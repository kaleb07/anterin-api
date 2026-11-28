import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { randomInt } from 'node:crypto';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { MailService } from '@/infrastructure/mail/mail.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { TopupRequest, UploadedAsset } from '@/infrastructure/prisma/generated/client';
import type { TopupStatus } from '@/infrastructure/prisma/generated/enums';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AuditService } from '@/modules/audit/audit.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { NotificationsService, rupiah } from '@/modules/notifications/notifications.service';
import { UsersService } from '@/modules/users/users.service';
import { nextWalletCode } from '@/modules/wallet/wallet-codes';
import type {
  AdminTopupResponse,
  SubmitTopupProofDto,
  TopupResponse,
} from '@/modules/wallet/dto/wallet.dto';

export const TOPUP_TTL_MS = 24 * 60 * 60 * 1000;
export const OPEN_TOPUP: TopupStatus[] = ['AWAITING_TRANSFER', 'AWAITING_REVIEW'];

type TopupWithProof = TopupRequest & { proof: UploadedAsset | null };

/**
 * Top up manual via transfer bank (11b–11e, 11i, A03):
 * AWAITING_TRANSFER –(bukti)→ AWAITING_REVIEW –(admin)→ APPROVED (+ledger) | REJECTED.
 * AWAITING_TRANSFER kedaluwarsa otomatis setelah 24 jam (job BullMQ) atau dibatalkan pelanggan.
 */
@Injectable()
export class TopupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly settings: SettingsService,
    private readonly uploads: UploadsService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    @InjectQueue(QueueName.TOPUPS) private readonly queue: Queue<{ topupId: string }>,
  ) {}

  async create(userId: string, amount: number): Promise<TopupResponse> {
    const limits = await this.settings.get('finance.limits');
    if (amount < limits.topupMin || amount > limits.topupMax) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [
          {
            field: 'amount',
            messages: [
              `Nominal top up Rp${limits.topupMin.toLocaleString('id-ID')}–Rp${limits.topupMax.toLocaleString('id-ID')}.`,
            ],
          },
        ],
      );
    }
    const open = await this.prisma.topupRequest.count({
      where: { userId, status: { in: OPEN_TOPUP } },
    });
    if (open >= limits.maxOpenTopups) {
      throw new AppException(
        ErrorCode.TOPUP_LIMIT,
        'Selesaikan atau batalkan top up sebelumnya terlebih dahulu.',
        HttpStatus.CONFLICT,
      );
    }

    // Kode unik 3 digit: total transfer harus unik di antara top up terbuka (dijaga index DB).
    for (let attempt = 0; attempt < 25; attempt++) {
      const uniqueCode = randomInt(1, 1000);
      try {
        const topup = await this.prisma.$transaction(async (tx) =>
          tx.topupRequest.create({
            data: {
              code: await nextWalletCode(tx, 'TU'),
              userId,
              amount,
              uniqueCode,
              totalAmount: amount + uniqueCode,
              expiresAt: new Date(Date.now() + TOPUP_TTL_MS),
            },
            include: { proof: true },
          }),
        );
        await this.queue.add(
          'expire',
          { topupId: topup.id },
          {
            delay: TOPUP_TTL_MS,
            jobId: `topup-expire-${topup.id}`,
            removeOnComplete: true,
            removeOnFail: 100,
          },
        );
        return this.toResponse(topup);
      } catch (err) {
        if (isPrismaKnownError(err) && err.code === 'P2002') continue; // total bentrok → coba kode lain
        throw err;
      }
    }
    throw new AppException(
      ErrorCode.SERVICE_UNAVAILABLE,
      'Sedang banyak top up dengan nominal sama. Coba nominal lain.',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  async listMine(userId: string, statuses?: TopupStatus[]): Promise<TopupResponse[]> {
    const rows = await this.prisma.topupRequest.findMany({
      where: { userId, ...(statuses && { status: { in: statuses } }) },
      include: { proof: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return Promise.all(rows.map((t) => this.toResponse(t)));
  }

  async getMine(userId: string, id: string): Promise<TopupResponse> {
    return this.toResponse(await this.owned(userId, id));
  }

  /** 11d – kirim bukti → menunggu verifikasi admin. */
  async submitProof(userId: string, id: string, dto: SubmitTopupProofDto): Promise<TopupResponse> {
    const topup = await this.owned(userId, id);
    if (topup.status !== 'AWAITING_TRANSFER' || topup.expiresAt.getTime() <= Date.now()) {
      throw this.invalidState('Top up ini sudah tidak bisa dikirimi bukti.');
    }
    const { asset, resource } = await this.uploads.verify(userId, 'TOPUP_PROOF', dto.publicId);
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.topupRequest.updateMany({
        where: { id, status: 'AWAITING_TRANSFER' },
        data: {
          status: 'AWAITING_REVIEW',
          proofAssetId: asset.id,
          proofEtag: resource.etag ?? null,
          senderName: dto.senderName,
          senderBank: dto.senderBank,
          proofSubmittedAt: new Date(),
        },
      });
      if (r.count !== 1) throw this.invalidState('Top up ini sudah tidak bisa dikirimi bukti.');
      await this.uploads.markAttached(asset, resource, tx);
    });
    await this.notifications.notify(userId, {
      category: 'WALLET',
      type: 'wallet.topup_review',
      title: 'Top up sedang diverifikasi',
      body: `Bukti transfer ${rupiah(topup.totalAmount)} diterima. Admin sedang mencocokkan.`,
      data: { topupId: id, code: topup.code },
    });
    return this.getMine(userId, id);
  }

  async cancel(userId: string, id: string): Promise<TopupResponse> {
    await this.owned(userId, id);
    const r = await this.prisma.topupRequest.updateMany({
      where: { id, userId, status: 'AWAITING_TRANSFER' },
      data: { status: 'CANCELLED' },
    });
    if (r.count !== 1)
      throw this.invalidState('Hanya top up yang belum ditransfer yang bisa dibatalkan.');
    return this.getMine(userId, id);
  }

  /** Job 24 jam: kedaluwarsa bila belum ada bukti. Top up yang sudah berbukti tetap ditinjau. */
  async expire(id: string, now = new Date()): Promise<boolean> {
    const r = await this.prisma.topupRequest.updateMany({
      where: { id, status: 'AWAITING_TRANSFER', expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    return r.count === 1;
  }

  /** Jaring pengaman bila job tertunda hilang: kedaluwarsakan semua yang lewat waktu. */
  async expireOverdue(now = new Date()): Promise<number> {
    const r = await this.prisma.topupRequest.updateMany({
      where: { status: 'AWAITING_TRANSFER', expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    return r.count;
  }

  // ───────────── Admin (A03) ─────────────

  async adminList(
    status: TopupStatus,
    page: number,
    limit: number,
  ): Promise<Paginated<AdminTopupResponse>> {
    const where = { status };
    const [rows, total] = await Promise.all([
      this.prisma.topupRequest.findMany({
        where,
        include: { proof: true },
        orderBy: { createdAt: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.topupRequest.count({ where }),
    ]);
    return paginate(await Promise.all(rows.map((r) => this.toAdminResponse(r))), total, {
      page,
      limit,
    });
  }

  async adminGet(id: string): Promise<AdminTopupResponse> {
    const t = await this.prisma.topupRequest.findUnique({
      where: { id },
      include: { proof: true },
    });
    if (!t) throw new NotFoundException();
    return this.toAdminResponse(t);
  }

  /** "Setujui & tambah saldo": status + jurnal (Bank ↑ debit, saldo pengguna ↑ kredit) atomik. */
  async approve(adminId: string, id: string): Promise<AdminTopupResponse> {
    const t = await this.prisma.topupRequest.findUnique({ where: { id } });
    if (!t) throw new NotFoundException();
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.topupRequest.updateMany({
        where: { id, status: 'AWAITING_REVIEW' },
        data: { status: 'APPROVED', reviewedById: adminId, reviewedAt: new Date() },
      });
      if (r.count !== 1) throw this.invalidState('Top up ini tidak sedang menunggu verifikasi.');
      await this.ledger.post(
        {
          type: 'TOPUP_APPROVED',
          idempotencyKey: `topup:approve:${id}`,
          description: 'Top up disetujui admin',
          reference: { type: 'topup', id, code: t.code },
          createdById: adminId,
          lines: [
            { account: { system: 'ADMIN_BANK' }, debit: t.totalAmount },
            { account: { userId: t.userId, type: 'USER_AVAILABLE' }, credit: t.totalAmount },
          ],
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: adminId,
          action: 'topup.approve',
          entityType: 'topup',
          entityId: id,
          before: { status: t.status },
          after: { status: 'APPROVED', amount: t.totalAmount },
        },
        tx,
      );
    });
    await this.notify(t, 'wallet.topup_approved', {});
    return this.adminGet(id);
  }

  /** 11i – tolak dengan alasan (saldo tidak berubah). */
  async reject(adminId: string, id: string, reason: string): Promise<AdminTopupResponse> {
    const t = await this.prisma.topupRequest.findUnique({ where: { id } });
    if (!t) throw new NotFoundException();
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.topupRequest.updateMany({
        where: { id, status: { in: OPEN_TOPUP } },
        data: {
          status: 'REJECTED',
          rejectReason: reason,
          reviewedById: adminId,
          reviewedAt: new Date(),
        },
      });
      if (r.count !== 1) throw this.invalidState('Top up ini sudah diproses.');
      await this.audit.record(
        {
          actorId: adminId,
          action: 'topup.reject',
          entityType: 'topup',
          entityId: id,
          before: { status: t.status },
          after: { status: 'REJECTED', reason },
        },
        tx,
      );
    });
    await this.notify(t, 'wallet.topup_rejected', { reason });
    return this.adminGet(id);
  }

  // ───────────── Bantuan ─────────────

  countAwaitingReview(userId: string): Promise<number> {
    return this.prisma.topupRequest.count({ where: { userId, status: 'AWAITING_REVIEW' } });
  }

  async statusesByIds(ids: string[]): Promise<Map<string, TopupStatus>> {
    const rows = await this.prisma.topupRequest.findMany({
      where: { id: { in: ids } },
      select: { id: true, status: true },
    });
    return new Map(rows.map((r) => [r.id, r.status]));
  }

  private async owned(userId: string, id: string): Promise<TopupWithProof> {
    const t = await this.prisma.topupRequest.findFirst({
      where: { id, userId },
      include: { proof: true },
    });
    if (!t) throw new NotFoundException();
    return t;
  }

  async toResponse(t: TopupRequest): Promise<TopupResponse> {
    const bank = await this.settings.get('finance.adminBank');
    return {
      id: t.id,
      code: t.code,
      amount: t.amount,
      uniqueCode: t.uniqueCode,
      totalAmount: t.totalAmount,
      status: t.status,
      expiresAt: t.expiresAt,
      destination: bank,
      senderName: t.senderName,
      senderBank: t.senderBank,
      proofSubmittedAt: t.proofSubmittedAt,
      rejectReason: t.rejectReason,
      reviewedAt: t.reviewedAt,
      createdAt: t.createdAt,
    };
  }

  private async toAdminResponse(t: TopupWithProof): Promise<AdminTopupResponse> {
    const [user, balances, duplicates] = await Promise.all([
      this.users.findById(t.userId),
      this.ledger.balances(t.userId),
      t.proofEtag
        ? this.prisma.topupRequest.findMany({
            where: { proofEtag: t.proofEtag, id: { not: t.id } },
            select: { code: true },
          })
        : [],
    ]);
    return {
      ...(await this.toResponse(t)),
      user: { id: t.userId, name: user?.name ?? '-', email: user?.email ?? '-' },
      proofUrl: this.uploads.privateUrl(t.proof),
      currentBalance: balances.available,
      balanceAfterApproval: balances.available + (t.status === 'APPROVED' ? 0 : t.totalAmount),
      proofDuplicate: duplicates.length > 0,
      duplicateOf: duplicates.map((d) => d.code),
    };
  }

  private async notify(
    t: TopupRequest,
    template: 'wallet.topup_approved' | 'wallet.topup_rejected',
    extra: { reason?: string },
  ): Promise<void> {
    const user = await this.users.findById(t.userId);
    if (!user) return;
    await this.notifications.notify(t.userId, {
      category: 'WALLET',
      type: template,
      title: template === 'wallet.topup_approved' ? 'Top up berhasil' : 'Top up ditolak',
      body:
        template === 'wallet.topup_approved'
          ? `Saldo bertambah ${rupiah(t.totalAmount)}.`
          : `${t.code} ditolak: ${extra.reason ?? ''}`,
      data: { topupId: t.id, code: t.code },
    });
    await this.mail.enqueue(
      template,
      { email: user.email, name: user.name },
      {
        name: user.name,
        code: t.code,
        amount: `Rp${t.totalAmount.toLocaleString('id-ID')}`,
        reason: extra.reason ?? '',
      },
    );
  }

  private invalidState(message: string): AppException {
    return new AppException(ErrorCode.TOPUP_INVALID_STATE, message, HttpStatus.CONFLICT);
  }
}
