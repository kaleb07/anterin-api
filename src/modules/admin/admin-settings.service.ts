import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ZodError } from 'zod';
import { ErrorCode } from '@/common/constants/error-codes';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma } from '@/infrastructure/prisma/generated/client';
import { AuditService } from '@/modules/audit/audit.service';
import {
  SETTING_SCHEMAS,
  type SettingKey,
  SettingsService,
} from '@/modules/settings/settings.service';
import { UsersService } from '@/modules/users/users.service';

/** A09 Pengaturan + audit log (A01 "Aktivitas terbaru" & penelusuran). */
@Injectable()
export class AdminSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly users: UsersService,
  ) {}

  async all() {
    const items = await this.settings.all();
    const names = await this.names(items.map((i) => i.updatedById));
    return {
      items: items.map((i) => ({
        key: i.key,
        value: i.value,
        updatedAt: i.updatedAt,
        updatedBy: i.updatedById
          ? { id: i.updatedById, name: names.get(i.updatedById) ?? '' }
          : null,
      })),
    };
  }

  /** Simpan satu kelompok pengaturan — berlaku untuk pesanan baru; sebelum/sesudah tercatat di audit. */
  async update(adminId: string, key: string, value: unknown) {
    if (!(key in SETTING_SCHEMAS)) throw new NotFoundException();
    const k = key as SettingKey;
    let parsed: unknown;
    try {
      parsed = this.settings.validate(k, value);
    } catch (err) {
      if (err instanceof ZodError) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Data yang dikirim tidak valid.',
          HttpStatus.BAD_REQUEST,
          err.issues.map((i) => ({
            field: ['value', ...i.path.map(String)].join('.'),
            messages: [i.message],
          })),
        );
      }
      throw err;
    }
    const before = await this.settings.get(k);
    await this.prisma.$transaction(async (tx) => {
      await this.settings.set(k, parsed as never, adminId, tx);
      await this.audit.record(
        {
          actorId: adminId,
          action: 'settings.update',
          entityType: 'setting',
          entityId: k,
          before: before,
          after: parsed as Prisma.InputJsonValue,
        },
        tx,
      );
    });
    // Pasca-commit: buang cache yang mungkin terisi ulang nilai lama oleh pembaca paralel di
    // tengah transaksi, agar pesanan berikutnya langsung memakai nilai baru.
    this.settings.invalidate(k);
    return (await this.all()).items.find((i) => i.key === k)!;
  }

  async auditLogs(q: {
    actorId?: string;
    entityType?: string;
    entityId?: string;
    action?: string;
    page: number;
    limit: number;
    skip: number;
  }): Promise<Paginated<Record<string, unknown>>> {
    const where: Prisma.AuditLogWhereInput = {
      ...(q.actorId && { actorId: q.actorId }),
      ...(q.entityType && { entityType: q.entityType }),
      ...(q.entityId && { entityId: q.entityId }),
      ...(q.action && { action: { startsWith: q.action } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    const names = await this.names(rows.map((r) => r.actorId));
    return paginate(
      rows.map((r) => ({ ...r, actorName: names.get(r.actorId) ?? null })),
      total,
      q,
    );
  }

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = await Promise.all(unique.map((id) => this.users.findById(id).catch(() => null)));
    return new Map(unique.map((id, i) => [id, users[i]?.name ?? '']));
  }
}
