import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import type { JournalType } from '@/infrastructure/prisma/generated/enums';

export interface UserLedgerRow {
  lineId: string;
  entryId: string;
  type: JournalType;
  description: string;
  referenceType: string | null;
  referenceId: string | null;
  referenceCode: string | null;
  /** + masuk, − keluar (dari sudut pandang saldo tersedia pengguna). */
  amount: number;
  createdAt: Date;
}

export interface Reconciliation {
  adminBank: number;
  userBalances: { total: number; available: number; held: number; byRole: Record<string, number> };
  commission: number;
  escrow: number;
  /** Bank − saldo pengguna − komisi − escrow; harus 0. */
  difference: number;
  /** Jurnal yang tidak seimbang (harus 0; dijaga constraint DB). */
  unbalancedEntries: number;
  entryCount: number;
  computedAt: Date;
}

export const JOURNAL_GROUPS: Record<
  'TOPUP' | 'WITHDRAWAL' | 'ORDER' | 'ADJUSTMENT',
  JournalType[]
> = {
  TOPUP: ['TOPUP_APPROVED'],
  WITHDRAWAL: ['WITHDRAWAL_REQUESTED', 'WITHDRAWAL_COMPLETED', 'WITHDRAWAL_REJECTED'],
  ORDER: [
    'ORDER_HOLD',
    'ORDER_REFUND',
    'ORDER_SETTLED',
    'PARCEL_HOLD',
    'PARCEL_REFUND',
    'PARCEL_SETTLED',
  ],
  ADJUSTMENT: ['ADJUSTMENT'],
};

export interface EntryFilter {
  types?: JournalType[];
  from: Date;
  to: Date;
  q?: string;
}

function entryWhere(f: EntryFilter): Prisma.JournalEntryWhereInput {
  return {
    createdAt: { gte: f.from, lt: f.to },
    ...(f.types && { type: { in: f.types } }),
    ...(f.q && { referenceCode: { contains: f.q, mode: 'insensitive' } }),
  };
}

/** Jurnal yang memindahkan saldo tersedia → ditahan (statusnya mengikuti penarikan/pesanan). */
export const HOLD_TYPES: JournalType[] = ['WITHDRAWAL_REQUESTED', 'ORDER_HOLD', 'PARCEL_HOLD'];

/** Bacaan ledger (riwayat saldo, rekonsiliasi A08, daftar jurnal). Tidak pernah menulis. */
@Injectable()
export class LedgerQueryService {
  constructor(private readonly prisma: PrismaService) {}

  /** Mutasi saldo TERSEDIA milik pengguna (riwayat 11/M07/K03), terbaru dulu. */
  async userAvailableHistory(
    userId: string,
    opts: {
      direction?: 'IN' | 'OUT';
      since?: Date;
      /** Entri penahanan (tarik saldo/pesanan) yang masih DITAHAN: hanya itu ('only') atau selain itu ('exclude'). */
      held?: { referenceIds: string[]; mode: 'only' | 'exclude' };
      skip: number;
      take: number;
    },
  ): Promise<{ rows: UserLedgerRow[]; total: number }> {
    const where: Prisma.JournalLineWhereInput = {
      account: { userId, type: 'USER_AVAILABLE' },
      ...(opts.direction === 'IN' && { credit: { gt: 0 } }),
      ...(opts.direction === 'OUT' && { debit: { gt: 0 } }),
      ...(opts.since && { createdAt: { gte: opts.since } }),
      ...(opts.held?.mode === 'only' && {
        entry: { type: { in: HOLD_TYPES }, referenceId: { in: opts.held.referenceIds } },
      }),
      ...(opts.held?.mode === 'exclude' && {
        entry: {
          OR: [{ type: { notIn: HOLD_TYPES } }, { referenceId: { notIn: opts.held.referenceIds } }],
        },
      }),
    };
    const [lines, total] = await Promise.all([
      this.prisma.journalLine.findMany({
        where,
        include: { entry: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: opts.skip,
        take: opts.take,
      }),
      this.prisma.journalLine.count({ where }),
    ]);
    return {
      total,
      rows: lines.map((l) => ({
        lineId: l.id,
        entryId: l.entryId,
        type: l.entry.type,
        description: l.entry.description,
        referenceType: l.entry.referenceType,
        referenceId: l.entry.referenceId,
        referenceCode: l.entry.referenceCode,
        amount: l.credit - l.debit,
        createdAt: l.createdAt,
      })),
    };
  }

  /** A08 – Selisih = bank − saldo pengguna − komisi − escrow (harus Rp0). */
  async reconciliation(): Promise<Reconciliation> {
    const [accounts, byRole, unbalanced, entryCount] = await Promise.all([
      this.prisma.ledgerAccount.groupBy({ by: ['type'], _sum: { balance: true } }),
      this.prisma.$queryRaw<{ role: string; total: bigint }[]>`
        SELECT u.role, COALESCE(SUM(a.balance), 0) AS total
        FROM ledger_accounts a JOIN users u ON u.id = a.user_id
        GROUP BY u.role`,
      this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM (
          SELECT entry_id FROM journal_lines GROUP BY entry_id HAVING SUM(debit) <> SUM(credit)
        ) x`,
      this.prisma.journalEntry.count(),
    ]);
    const sum = (t: string) => accounts.find((a) => a.type === t)?._sum.balance ?? 0;
    const available = sum('USER_AVAILABLE');
    const held = sum('USER_HELD');
    const adminBank = sum('ADMIN_BANK');
    const commission = sum('COMMISSION');
    const escrow = sum('ESCROW');
    return {
      adminBank,
      userBalances: {
        total: available + held,
        available,
        held,
        byRole: Object.fromEntries(byRole.map((r) => [r.role, Number(r.total)])),
      },
      commission,
      escrow,
      difference: adminBank - (available + held) - commission - escrow,
      unbalancedEntries: Number(unbalanced[0]?.n ?? 0),
      entryCount,
      computedAt: new Date(),
    };
  }

  /** Daftar jurnal (A08) dengan baris & label akun. */
  async entries(filter: EntryFilter & { skip: number; take: number }) {
    const where = entryWhere(filter);
    const [rows, total] = await Promise.all([
      this.prisma.journalEntry.findMany({
        where,
        include: {
          lines: {
            include: { account: { include: { user: { select: { name: true, role: true } } } } },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: filter.skip,
        take: filter.take,
      }),
      this.prisma.journalEntry.count({ where }),
    ]);
    return { rows, total };
  }

  count(filter: EntryFilter): Promise<number> {
    return this.prisma.journalEntry.count({ where: entryWhere(filter) });
  }
}
