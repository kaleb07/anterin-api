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
import type {
  TopupRejection,
  TopupRequest,
  UploadedAsset,
} from '@/infrastructure/prisma/generated/client';
import type { TopupStatus } from '@/infrastructure/prisma/generated/enums';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AuditService } from '@/modules/audit/audit.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { NotificationsService, rupiah } from '@/modules/notifications/notifications.service';
import { UsersService } from '@/modules/users/users.service';
import { nextWalletCode } from '@/modules/wallet/wallet-codes';
import { type AdminTopupFilter, adminTopupWhere } from './topup-filters';
import type {
  AdminTopupResponse,
  SubmitTopupProofDto,
  TopupResponse,
} from '@/modules/wallet/dto/wallet.dto';

export const TOPUP_TTL_MS = 24 * 60 * 60 * 1000;
/** "Unggah ulang bukti" (11i) hanya dalam 24 jam sejak ditolak (`reviewedAt`). */
export const TOPUP_REUPLOAD_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Setelah ditolak sebanyak ini, unggah ulang ditutup → pelanggan diarahkan ke admin. */
export const TOPUP_MAX_REJECTIONS = 3;
export const OPEN_TOPUP: TopupStatus[] = ['AWAITING_TRANSFER', 'AWAITING_REVIEW'];

const PROOF_CLOSED = 'Top up ini sudah tidak bisa dikirimi bukti.';

type TopupWithProof = TopupRequest & { proof: UploadedAsset | null };
type TopupWithHistory = TopupWithProof & {
  rejections: (TopupRejection & { proof: UploadedAsset | null })[];
};

const WITH_HISTORY = {
  proof: true,
  rejections: { include: { proof: true }, orderBy: { reviewedAt: 'asc' } },
} as const;

/**
 * Batas "Unggah ulang bukti" untuk top up REJECTED, atau null bila tidak bisa lagi
 * (bukan REJECTED, sudah ditolak TOPUP_MAX_REJECTIONS kali, atau lewat 24 jam sejak ditolak).
 */
export function reuploadDeadline(
  t: Pick<TopupRequest, 'status' | 'reviewedAt' | 'rejectionCount'>,
  now = Date.now(),
): Date | null {
  if (t.status !== 'REJECTED' || !t.reviewedAt || t.rejectionCount >= TOPUP_MAX_REJECTIONS) {
    return null;
  }
  const deadline = new Date(t.reviewedAt.getTime() + TOPUP_REUPLOAD_WINDOW_MS);
  return deadline.getTime() > now ? deadline : null;
}

/** Nama peninjau untuk pelanggan: nama depan admin + "Admin" (mis. "Rina Admin"), bukan nama lengkap. */
export function reviewerDisplayName(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0];
  return first && first.toLowerCase() !== 'admin' ? `${first} Admin` : 'Admin';
}

/**
 * Top up manual via transfer bank (11b–11e, 11i, A03):
 * AWAITING_TRANSFER –(bukti)→ AWAITING_REVIEW –(admin)→ APPROVED (+ledger) | REJECTED.
 * REJECTED –(unggah ulang bukti ≤24 jam sejak ditolak, maks. 3 penolakan)→ AWAITING_REVIEW.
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
    const names = await this.reviewerNames(rows.map((t) => t.reviewedById));
    return Promise.all(rows.map((t) => this.toResponse(t, names)));
  }

  async getMine(userId: string, id: string): Promise<TopupResponse> {
    return this.toResponse(await this.owned(userId, id));
  }

  /**
   * 11d – kirim bukti → menunggu verifikasi admin. Juga 11i "Unggah ulang bukti": top up REJECTED
   * dibuka lagi (AWAITING_REVIEW) dengan bukti & pengirim baru. Unggah ulang TIDAK dibatasi
   * `maxOpenTopups` (top up-nya sudah ada & uangnya sudah ditransfer), tetapi tetap tunduk pada
   * indeks unik nominal transfer di antara top up terbuka.
   */
  async submitProof(userId: string, id: string, dto: SubmitTopupProofDto): Promise<TopupResponse> {
    const topup = await this.owned(userId, id);
    const resubmit = topup.status === 'REJECTED';
    if (resubmit) {
      this.assertCanReupload(topup);
      await this.assertTotalFree(topup);
    } else if (topup.status !== 'AWAITING_TRANSFER' || topup.expiresAt.getTime() <= Date.now()) {
      throw this.invalidState(PROOF_CLOSED);
    }
    const { asset, resource } = await this.uploads.verify(userId, 'TOPUP_PROOF', dto.publicId);
    const now = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        const r = await tx.topupRequest.updateMany({
          where: resubmit
            ? {
                id,
                status: 'REJECTED',
                rejectionCount: { lt: TOPUP_MAX_REJECTIONS },
                reviewedAt: { gt: new Date(now.getTime() - TOPUP_REUPLOAD_WINDOW_MS) },
              }
            : { id, status: 'AWAITING_TRANSFER' },
          data: {
            status: 'AWAITING_REVIEW',
            // Bukti lama tidak dihapus: tetap tersimpan di riwayat penolakan (topup_rejections).
            proofAssetId: asset.id,
            proofEtag: resource.etag ?? null,
            senderName: dto.senderName,
            senderBank: dto.senderBank,
            proofSubmittedAt: now,
            // Keputusan lama tidak berlaku lagi; riwayatnya ada di topup_rejections.
            ...(resubmit && { reviewedById: null, reviewedAt: null, rejectReason: null }),
          },
        });
        if (r.count !== 1) throw this.invalidState(PROOF_CLOSED);
        await this.uploads.markAttached(asset, resource, tx);
      });
    } catch (err) {
      // Balapan dengan top up lain yang baru dibuat: indeks unik parsial nominal transfer → 409.
      if (resubmit && isPrismaKnownError(err) && err.code === 'P2002') {
        await this.assertTotalFree(topup);
      }
      throw err;
    }
    await this.notifications.notify(userId, {
      category: 'WALLET',
      type: 'wallet.topup_review',
      title: 'Top up sedang diverifikasi',
      body: resubmit
        ? `Bukti transfer baru ${rupiah(topup.totalAmount)} diterima. Admin akan mencocokkan ulang.`
        : `Bukti transfer ${rupiah(topup.totalAmount)} diterima. Admin sedang mencocokkan.`,
      data: { topupId: id, code: topup.code },
    });
    await this.notifications.notifyAdmins({
      category: 'WALLET',
      type: 'admin.topup_review',
      title: resubmit ? 'Bukti top up dikirim ulang' : 'Top up perlu dicek',
      body: `${topup.code} · ${rupiah(topup.totalAmount)} menunggu dicocokkan dengan mutasi.`,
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

  /**
   * Job 24 jam: kedaluwarsa bila belum ada bukti. Top up yang sudah berbukti tetap ditinjau;
   * AWAITING_REVIEW & REJECTED (bisa diunggah ulang) tidak pernah dikedaluwarsakan.
   */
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
    q: AdminTopupFilter & { page: number; limit: number },
  ): Promise<Paginated<AdminTopupResponse>> {
    const { page, limit } = q;
    const where = adminTopupWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.topupRequest.findMany({
        where,
        include: WITH_HISTORY,
        orderBy: { createdAt: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.topupRequest.count({ where }),
    ]);
    const names = await this.reviewerNames(
      rows.flatMap((r) => [r.reviewedById, ...r.rejections.map((x) => x.reviewedById)]),
    );
    return paginate(await Promise.all(rows.map((r) => this.toAdminResponse(r, names))), total, {
      page,
      limit,
    });
  }

  async adminGet(id: string): Promise<AdminTopupResponse> {
    const t = await this.prisma.topupRequest.findUnique({ where: { id }, include: WITH_HISTORY });
    if (!t) throw new NotFoundException();
    const names = await this.reviewerNames([
      t.reviewedById,
      ...t.rejections.map((x) => x.reviewedById),
    ]);
    return this.toAdminResponse(t, names);
  }

  /**
   * "Setujui & tambah saldo": status + jurnal (Bank ↑ debit, saldo pengguna ↑ kredit) atomik.
   * Hanya dari AWAITING_REVIEW (juga setelah unggah ulang); APPROVED final + kunci idempotensi
   * jurnal per top up → saldo dikreditkan tepat sekali.
   */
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

  /** 11i – tolak dengan alasan (saldo tidak berubah). Dicatat di riwayat penolakan. */
  async reject(adminId: string, id: string, reason: string): Promise<AdminTopupResponse> {
    const t = await this.prisma.topupRequest.findUnique({ where: { id } });
    if (!t) throw new NotFoundException();
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.topupRequest.updateMany({
        where: { id, status: { in: OPEN_TOPUP } },
        data: {
          status: 'REJECTED',
          rejectReason: reason,
          reviewedById: adminId,
          reviewedAt: now,
          rejectionCount: { increment: 1 },
        },
      });
      if (r.count !== 1) throw this.invalidState('Top up ini sudah diproses.');
      // Baris sudah terkunci oleh UPDATE di atas → cuplikan bukti/pengirim konsisten.
      const cur = await tx.topupRequest.findUnique({ where: { id } });
      await tx.topupRejection.create({
        data: {
          topupId: id,
          reason,
          reviewedById: adminId,
          reviewedAt: now,
          proofAssetId: cur?.proofAssetId ?? null,
          proofEtag: cur?.proofEtag ?? null,
          senderName: cur?.senderName ?? null,
          senderBank: cur?.senderBank ?? null,
          proofSubmittedAt: cur?.proofSubmittedAt ?? null,
        },
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'topup.reject',
          entityType: 'topup',
          entityId: id,
          before: { status: t.status },
          after: { status: 'REJECTED', reason, rejectionCount: cur?.rejectionCount ?? null },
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

  /** `names` = hasil `reviewerNames` (batch); bila kosong, dicari untuk top up ini saja. */
  async toResponse(t: TopupWithProof, names?: Map<string, string>): Promise<TopupResponse> {
    const [bank, reviewers] = await Promise.all([
      this.settings.get('finance.adminBank'),
      names ?? this.reviewerNames([t.reviewedById]),
    ]);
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
      reviewerName: t.reviewedById ? (reviewers.get(t.reviewedById) ?? 'Admin') : null,
      // Pemanggil sudah memastikan akses (pemilik via `owned`/userId, atau admin).
      proofUrl: this.uploads.privateUrl(t.proof),
      rejectionCount: t.rejectionCount,
      reuploadDeadline: reuploadDeadline(t),
      createdAt: t.createdAt,
    };
  }

  private async toAdminResponse(
    t: TopupWithHistory,
    names: Map<string, string>,
  ): Promise<AdminTopupResponse> {
    const [user, balances, duplicates, replacedDuplicates] = await Promise.all([
      this.users.findById(t.userId),
      this.ledger.balances(t.userId),
      t.proofEtag
        ? this.prisma.topupRequest.findMany({
            where: { proofEtag: t.proofEtag, id: { not: t.id } },
            select: { code: true },
          })
        : [],
      // Bukti yang sudah diganti lewat unggah ulang tetap ikut dicek (riwayat penolakan).
      t.proofEtag
        ? this.prisma.topupRejection.findMany({
            where: { proofEtag: t.proofEtag, topupId: { not: t.id } },
            select: { topup: { select: { code: true } } },
          })
        : [],
    ]);
    const duplicateOf = [
      ...new Set([
        ...duplicates.map((d) => d.code),
        ...replacedDuplicates.map((d) => d.topup.code),
      ]),
    ];
    return {
      ...(await this.toResponse(t, names)),
      user: { id: t.userId, name: user?.name ?? '-', email: user?.email ?? '-' },
      rejections: t.rejections.map((x) => ({
        reason: x.reason,
        reviewedAt: x.reviewedAt,
        reviewerName: names.get(x.reviewedById) ?? 'Admin',
        senderName: x.senderName,
        senderBank: x.senderBank,
        proofSubmittedAt: x.proofSubmittedAt,
        proofUrl: this.uploads.privateUrl(x.proof),
      })),
      currentBalance: balances.available,
      balanceAfterApproval: balances.available + (t.status === 'APPROVED' ? 0 : t.totalAmount),
      proofDuplicate: duplicateOf.length > 0,
      duplicateOf,
    };
  }

  /** id admin → nama tampilan peninjau (lihat `reviewerDisplayName`). */
  private async reviewerNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(users.map((u) => [u.id, reviewerDisplayName(u.name)]));
  }

  /** 11i – aturan unggah ulang: maks. penolakan dulu, lalu jendela 24 jam sejak ditolak. */
  private assertCanReupload(t: TopupRequest): void {
    if (t.rejectionCount >= TOPUP_MAX_REJECTIONS) {
      throw this.invalidState(
        `Top up ini sudah ditolak ${TOPUP_MAX_REJECTIONS} kali. Hubungi admin untuk bantuan.`,
        'REUPLOAD_LIMIT',
      );
    }
    if (!reuploadDeadline(t)) {
      throw this.invalidState(
        'Batas unggah ulang sudah lewat. Buat top up baru atau hubungi admin.',
        'REUPLOAD_WINDOW_PASSED',
      );
    }
  }

  /**
   * Top up REJECTED hanya dibuka lagi bila nominal transfernya tidak sedang dipakai top up terbuka
   * lain (indeks unik parsial `topup_requests_open_total_unique`) → 409, bukan 500.
   */
  private async assertTotalFree(t: TopupRequest): Promise<void> {
    const clash = await this.prisma.topupRequest.findFirst({
      where: { totalAmount: t.totalAmount, status: { in: OPEN_TOPUP }, id: { not: t.id } },
      select: { id: true },
    });
    if (clash) {
      throw this.invalidState(
        'Nominal transfer top up ini sedang dipakai top up lain yang masih berjalan. Hubungi admin untuk bantuan.',
        'TOTAL_AMOUNT_IN_USE',
      );
    }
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

  /** `reason` (opsional) dikirim di `details.reason` agar FE bisa membedakan penyebab 409. */
  private invalidState(message: string, reason?: string): AppException {
    return new AppException(
      ErrorCode.TOPUP_INVALID_STATE,
      message,
      HttpStatus.CONFLICT,
      reason ? { reason } : null,
    );
  }
}
