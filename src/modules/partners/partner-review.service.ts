import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { MailService } from '@/infrastructure/mail/mail.service';
import { UsersService } from '@/modules/users/users.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { ShopsService } from '@/modules/shops/shops.service';
import type {
  AdminApplicationDetailResponse,
  ApplicationListItemResponse,
  ListApplicationsQueryDto,
  ReviewApplicationDto,
} from './dto/partner.dto';
import { adminApplicationWhere } from './application-filters';
import { PartnerApplicationsService } from './partner-applications.service';
import { ITEM_LABELS, allowedKinds } from './partner-items';

/** Verifikasi mitra oleh admin (A02): nilai per item → setujui & aktifkan / minta perbaikan. */
@Injectable()
export class PartnerReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly applications: PartnerApplicationsService,
    private readonly shops: ShopsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly users: UsersService,
  ) {}

  async list(q: ListApplicationsQueryDto): Promise<Paginated<ApplicationListItemResponse>> {
    const where = adminApplicationWhere(q);
    const [rows, total] = await Promise.all([
      this.prisma.partnerApplication.findMany({
        where,
        include: { user: true, items: true },
        orderBy: { submittedAt: 'asc' }, // antrean: yang paling lama menunggu lebih dulu
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
      this.prisma.partnerApplication.count({ where }),
    ]);
    const [shopNames, avatars] = await Promise.all([
      this.shops.namesByOwners(rows.map((r) => r.userId)),
      this.users.avatarUrls(rows.map((r) => r.userId)),
    ]);
    return paginate(
      rows.map((r) => {
        const total = allowedKinds(r.type).filter((k) => r.items.some((i) => i.kind === k)).length;
        const reviewed = r.items.filter((i) => i.status !== 'PENDING').length;
        return {
          id: r.id,
          type: r.type,
          status: r.status,
          displayName:
            r.type === 'MERCHANT' ? (shopNames.get(r.userId) ?? r.user.name) : r.user.name,
          ownerName: r.user.name,
          avatarUrl: avatars.get(r.userId) ?? null,
          submittedAt: r.submittedAt,
          emailVerified: r.user.emailVerifiedAt !== null,
          reviewProgress: `${reviewed}/${total}`,
        };
      }),
      total,
      q,
    );
  }

  /** Detail + URL dokumen privat (≤10 menit) — hanya untuk admin. */
  async detail(id: string): Promise<AdminApplicationDetailResponse> {
    const app = await this.prisma.partnerApplication.findUnique({
      where: { id },
      include: { user: true },
    });
    if (!app) throw new NotFoundException();
    const [full, avatars] = await Promise.all([
      this.applications.load(app.userId),
      this.users.avatarUrls([app.userId]),
    ]);
    return {
      ...(await this.applications.toResponse(full, { includeDocumentUrls: true })),
      owner: {
        id: app.user.id,
        name: app.user.name,
        email: app.user.email,
        phone: app.user.phone,
        avatarUrl: avatars.get(app.userId) ?? null,
      },
    };
  }

  async review(
    adminId: string,
    id: string,
    dto: ReviewApplicationDto,
  ): Promise<AdminApplicationDetailResponse> {
    const app = await this.prisma.partnerApplication.findUnique({
      where: { id },
      include: { items: true, user: true },
    });
    if (!app) throw new NotFoundException();
    if (app.status !== 'REVIEW') {
      throw this.invalid('Pendaftaran ini tidak sedang menunggu ditinjau.');
    }

    // Validasi keputusan
    for (const d of dto.decisions) {
      if (!app.items.some((i) => i.kind === d.kind))
        throw this.invalid(`Item ${d.kind} tidak ada di pendaftaran ini.`);
      if (d.status === 'NEEDS_FIX' && !d.reason)
        throw this.invalid(`Alasan wajib untuk ${ITEM_LABELS[d.kind]}.`);
    }
    const finalStatus = new Map(app.items.map((i) => [i.kind, i.status as string]));
    for (const d of dto.decisions) finalStatus.set(d.kind, d.status);
    const statuses = [...finalStatus.values()];

    if (dto.action === 'APPROVE') {
      if (statuses.some((s) => s !== 'ACCEPTED')) {
        throw this.invalid('Semua item harus "Sesuai" sebelum disetujui.');
      }
      if (!app.user.emailVerifiedAt) throw this.invalid('Email pendaftar belum diverifikasi.');
    } else if (!statuses.includes('NEEDS_FIX')) {
      throw this.invalid('Tandai minimal satu item "Tidak sesuai" untuk meminta perbaikan.');
    }

    const now = new Date();
    const newStatus = dto.action === 'APPROVE' ? 'ACTIVE' : 'NEEDS_FIX';
    await this.prisma.$transaction(async (tx) => {
      for (const d of dto.decisions) {
        await tx.applicationItem.update({
          where: { applicationId_kind: { applicationId: id, kind: d.kind } },
          data: {
            status: d.status,
            reason: d.status === 'NEEDS_FIX' ? d.reason : null,
            reviewedAt: now,
          },
        });
      }
      await tx.partnerApplication.update({
        where: { id },
        data: { status: newStatus, reviewedAt: now, reviewedById: adminId },
      });
      if (newStatus === 'ACTIVE' && app.type === 'MERCHANT')
        await this.shops.activate(app.userId, tx);
      await this.audit.record(
        {
          actorId: adminId,
          action:
            dto.action === 'APPROVE'
              ? 'partner_application.approve'
              : 'partner_application.request_fix',
          entityType: 'partner_application',
          entityId: id,
          before: {
            status: app.status,
            items: app.items.map((i) => ({ kind: i.kind, status: i.status })),
          },
          after: { status: newStatus, decisions: dto.decisions.map((d) => ({ ...d })) },
        },
        tx,
      );
    });

    const partnerLabel = app.type === 'MERCHANT' ? 'warung' : 'akun kurir';
    if (newStatus === 'ACTIVE') {
      await this.mail.enqueue(
        'partner.approved',
        { email: app.user.email, name: app.user.name },
        {
          name: app.user.name,
          partnerLabel,
        },
      );
    } else {
      const fixes = dto.decisions
        .filter((d) => d.status === 'NEEDS_FIX')
        .map((d) => `• ${ITEM_LABELS[d.kind]}: ${d.reason}`)
        .join('\n');
      await this.mail.enqueue(
        'partner.needs_fix',
        { email: app.user.email, name: app.user.name },
        {
          name: app.user.name,
          partnerLabel,
          fixes,
        },
      );
    }
    return this.detail(id);
  }

  private invalid(message: string): AppException {
    return new AppException(ErrorCode.REVIEW_INVALID, message, HttpStatus.CONFLICT);
  }
}
