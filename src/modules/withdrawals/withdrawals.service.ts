import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { maskAccountNumber } from '@/common/utils/mask';
import { MailService } from '@/infrastructure/mail/mail.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadedAsset, Withdrawal } from '@/infrastructure/prisma/generated/client';
import type { WithdrawalStatus } from '@/infrastructure/prisma/generated/enums';
import { AuditService } from '@/modules/audit/audit.service';
import { BANK_LABELS } from '@/modules/bank-accounts/bank-accounts.dto';
import { BankAccountsService } from '@/modules/bank-accounts/bank-accounts.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { NotificationsService, rupiah } from '@/modules/notifications/notifications.service';
import { UsersService } from '@/modules/users/users.service';
import { nextWalletCode } from '@/modules/wallet/wallet-codes';
import type {
  AdminWithdrawalResponse,
  CompleteWithdrawalDto,
  CreateWithdrawalDto,
  WithdrawalResponse,
} from '@/modules/wallet/dto/wallet.dto';
import {
  type AdminWithdrawalFilter,
  adminWithdrawalWhere,
  isWithdrawalOverdue,
} from './withdrawal-filters';

type WithdrawalWithProof = Withdrawal & { proof: UploadedAsset | null };

/**
 * Tarik saldo (11f–11h, 11j, M07, K03, A04):
 * - Ajukan: saldo TERSEDIA → DITAHAN (jurnal), snapshot rekening terenkripsi.
 * - Admin transfer: DITAHAN → keluar dari Bank admin (jurnal) + no. referensi.
 * - Admin tolak: DITAHAN → kembali ke TERSEDIA (jurnal) + alasan.
 */
@Injectable()
export class WithdrawalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly settings: SettingsService,
    private readonly bankAccounts: BankAccountsService,
    private readonly users: UsersService,
    private readonly notifications: NotificationsService,
    private readonly uploads: UploadsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  async create(userId: string, dto: CreateWithdrawalDto): Promise<WithdrawalResponse> {
    const [limits, timeouts, user] = await Promise.all([
      this.settings.get('finance.limits'),
      this.settings.get('operations.timeouts'),
      this.users.findById(userId),
    ]);
    // A09: min. tarik per peran.
    const min =
      user?.role === 'COURIER'
        ? limits.withdrawMinCourier
        : user?.role === 'MERCHANT'
          ? limits.withdrawMinMerchant
          : limits.withdrawMin;
    if (dto.amount < min || dto.amount > limits.withdrawMax) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [
          {
            field: 'amount',
            messages: [`Minimal penarikan Rp${min.toLocaleString('id-ID')}.`],
          },
        ],
      );
    }
    const account = await this.bankAccounts.forWithdrawal(userId, dto.bankAccountId);
    const now = new Date();
    const w = await this.prisma.$transaction(async (tx) => {
      const created = await tx.withdrawal.create({
        data: {
          code: await nextWalletCode(tx, 'WD', now),
          userId,
          amount: dto.amount,
          fee: 0,
          bankAccountId: account.id,
          bank: account.bank,
          accountNumberEnc: account.accountNumberEnc,
          accountNumberLast4: account.accountNumberLast4,
          holderName: account.holderName,
          dueAt: new Date(now.getTime() + timeouts.withdrawalSlaHours * 3_600_000),
        },
        include: { proof: true },
      });
      // Saldo kurang → INSUFFICIENT_BALANCE, seluruh transaksi batal.
      await this.ledger.post(
        {
          type: 'WITHDRAWAL_REQUESTED',
          idempotencyKey: `withdrawal:request:${created.id}`,
          description: `Tarik saldo ke ${BANK_LABELS[account.bank]} ${maskAccountNumber(account.accountNumberLast4)}`,
          reference: { type: 'withdrawal', id: created.id, code: created.code },
          createdById: userId,
          lines: [
            { account: { userId, type: 'USER_AVAILABLE' }, debit: dto.amount },
            { account: { userId, type: 'USER_HELD' }, credit: dto.amount },
          ],
        },
        tx,
      );
      return created;
    });
    await this.notifications.notifyAdmins({
      category: 'WALLET',
      type: 'admin.withdrawal_requested',
      title: 'Penarikan saldo baru',
      body: `${w.code} · ${rupiah(w.amount)} ke ${BANK_LABELS[w.bank]} menunggu diproses.`,
      data: { withdrawalId: w.id, code: w.code },
    });
    return this.toResponse(w);
  }

  async listMine(userId: string, statuses?: WithdrawalStatus[]): Promise<WithdrawalResponse[]> {
    const rows = await this.prisma.withdrawal.findMany({
      where: { userId, ...(statuses && { status: { in: statuses } }) },
      include: { proof: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((w) => this.toResponse(w));
  }

  async getMine(userId: string, id: string): Promise<WithdrawalResponse> {
    const w = await this.prisma.withdrawal.findFirst({
      where: { id, userId },
      include: { proof: true },
    });
    if (!w) throw new NotFoundException();
    return this.toResponse(w);
  }

  // ───────────── Admin (A04) ─────────────

  async adminList(
    q: AdminWithdrawalFilter & { page: number; limit: number },
  ): Promise<Paginated<AdminWithdrawalResponse>> {
    const { page, limit } = q;
    const where = adminWithdrawalWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.withdrawal.findMany({
        where,
        include: { proof: true },
        orderBy: { dueAt: 'asc' }, // batas 1×24 jam paling dekat dulu
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.withdrawal.count({ where }),
    ]);
    return paginate(await Promise.all(rows.map((r) => this.toAdminResponse(r))), total, {
      page,
      limit,
    });
  }

  async adminGet(id: string): Promise<AdminWithdrawalResponse> {
    const w = await this.prisma.withdrawal.findUnique({ where: { id }, include: { proof: true } });
    if (!w) throw new NotFoundException();
    return this.toAdminResponse(w);
  }

  /** "Tandai sudah ditransfer": dana ditahan keluar dari rekening bank admin. */
  async complete(
    adminId: string,
    id: string,
    dto: CompleteWithdrawalDto,
  ): Promise<AdminWithdrawalResponse> {
    const w = await this.prisma.withdrawal.findUnique({ where: { id } });
    if (!w) throw new NotFoundException();
    const proof = dto.proofPublicId
      ? await this.uploads.verify(adminId, 'TRANSFER_PROOF', dto.proofPublicId)
      : null;
    await this.prisma.$transaction(async (tx) => {
      const attached = proof
        ? await this.uploads.markAttached(proof.asset, proof.resource, tx)
        : null;
      const r = await tx.withdrawal.updateMany({
        where: { id, status: 'REQUESTED' },
        data: {
          status: 'COMPLETED',
          referenceNumber: dto.referenceNumber,
          proofAssetId: attached?.id ?? null,
          processedById: adminId,
          processedAt: new Date(),
        },
      });
      if (r.count !== 1) throw this.invalidState();
      await this.ledger.post(
        {
          type: 'WITHDRAWAL_COMPLETED',
          idempotencyKey: `withdrawal:complete:${id}`,
          description: 'Penarikan selesai',
          reference: { type: 'withdrawal', id, code: w.code },
          createdById: adminId,
          lines: [
            { account: { userId: w.userId, type: 'USER_HELD' }, debit: w.amount },
            { account: { system: 'ADMIN_BANK' }, credit: w.amount - w.fee },
            ...(w.fee > 0 ? [{ account: { system: 'COMMISSION' as const }, credit: w.fee }] : []),
          ],
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: adminId,
          action: 'withdrawal.complete',
          entityType: 'withdrawal',
          entityId: id,
          before: { status: w.status },
          after: { status: 'COMPLETED', referenceNumber: dto.referenceNumber },
        },
        tx,
      );
    });
    await this.notify(w, 'wallet.withdrawal_completed', { referenceNumber: dto.referenceNumber });
    return this.adminGet(id);
  }

  /** 11j – tolak: dana ditahan kembali ke saldo tersedia. */
  async reject(adminId: string, id: string, reason: string): Promise<AdminWithdrawalResponse> {
    const w = await this.prisma.withdrawal.findUnique({ where: { id } });
    if (!w) throw new NotFoundException();
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.withdrawal.updateMany({
        where: { id, status: 'REQUESTED' },
        data: {
          status: 'REJECTED',
          rejectReason: reason,
          processedById: adminId,
          processedAt: new Date(),
        },
      });
      if (r.count !== 1) throw this.invalidState();
      await this.ledger.post(
        {
          type: 'WITHDRAWAL_REJECTED',
          idempotencyKey: `withdrawal:reject:${id}`,
          description: 'Penarikan ditolak, saldo dikembalikan',
          reference: { type: 'withdrawal', id, code: w.code },
          createdById: adminId,
          lines: [
            { account: { userId: w.userId, type: 'USER_HELD' }, debit: w.amount },
            { account: { userId: w.userId, type: 'USER_AVAILABLE' }, credit: w.amount },
          ],
        },
        tx,
      );
      await this.audit.record(
        {
          actorId: adminId,
          action: 'withdrawal.reject',
          entityType: 'withdrawal',
          entityId: id,
          before: { status: w.status },
          after: { status: 'REJECTED', reason },
        },
        tx,
      );
    });
    await this.notify(w, 'wallet.withdrawal_rejected', { reason });
    return this.adminGet(id);
  }

  /** Penarikan yang saldonya masih ditahan. */
  async requestedIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.withdrawal.findMany({
      where: { userId, status: 'REQUESTED' },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async statusesByIds(ids: string[]): Promise<Map<string, WithdrawalStatus>> {
    const rows = await this.prisma.withdrawal.findMany({
      where: { id: { in: ids } },
      select: { id: true, status: true },
    });
    return new Map(rows.map((r) => [r.id, r.status]));
  }

  toResponse(w: WithdrawalWithProof): WithdrawalResponse {
    return {
      id: w.id,
      code: w.code,
      amount: w.amount,
      fee: w.fee,
      receiveAmount: w.amount - w.fee,
      bank: BANK_LABELS[w.bank],
      accountNumberMasked: maskAccountNumber(w.accountNumberLast4),
      holderName: w.holderName,
      status: w.status,
      dueAt: w.dueAt,
      referenceNumber: w.referenceNumber,
      rejectReason: w.rejectReason,
      proofUrl: this.uploads.privateUrl(w.proof),
      processedAt: w.processedAt,
      createdAt: w.createdAt,
    };
  }

  private async toAdminResponse(w: WithdrawalWithProof): Promise<AdminWithdrawalResponse> {
    const [user, balances, last] = await Promise.all([
      this.users.findById(w.userId),
      this.ledger.balances(w.userId),
      this.prisma.withdrawal.findFirst({
        where: { userId: w.userId, status: 'COMPLETED', id: { not: w.id } },
        orderBy: { processedAt: 'desc' },
        select: { processedAt: true },
      }),
    ]);
    return {
      ...this.toResponse(w),
      user: { id: w.userId, name: user?.name ?? '-', role: user?.role ?? '-' },
      accountNumber: this.bankAccounts.decryptAccountNumber(w.accountNumberEnc),
      nameMatches: !!user && user.name.trim().toLowerCase() === w.holderName.trim().toLowerCase(),
      currentAvailable: balances.available,
      currentHeld: balances.held,
      lastCompletedAt: last?.processedAt ?? null,
      overdue: isWithdrawalOverdue(w),
    };
  }

  private async notify(
    w: Withdrawal,
    template: 'wallet.withdrawal_completed' | 'wallet.withdrawal_rejected',
    extra: { referenceNumber?: string; reason?: string },
  ): Promise<void> {
    const user = await this.users.findById(w.userId);
    if (!user) return;
    const done = template === 'wallet.withdrawal_completed';
    await this.notifications.notify(w.userId, {
      category: 'WALLET',
      type: template,
      title: done ? 'Penarikan selesai' : 'Penarikan ditolak',
      body: done
        ? `${rupiah(w.amount - w.fee)} sudah ditransfer. No. referensi ${extra.referenceNumber ?? ''}.`
        : `Saldo ${rupiah(w.amount)} dikembalikan: ${extra.reason ?? ''}`,
      data: { withdrawalId: w.id, code: w.code },
    });
    await this.mail.enqueue(
      template,
      { email: user.email, name: user.name },
      {
        name: user.name,
        code: w.code,
        amount: `Rp${w.amount.toLocaleString('id-ID')}`,
        bank: `${BANK_LABELS[w.bank]} ${maskAccountNumber(w.accountNumberLast4)}`,
        referenceNumber: extra.referenceNumber ?? '',
        reason: extra.reason ?? '',
      },
    );
  }

  private invalidState(): AppException {
    return new AppException(
      ErrorCode.WITHDRAWAL_INVALID_STATE,
      'Penarikan ini sudah diproses.',
      HttpStatus.CONFLICT,
    );
  }
}
