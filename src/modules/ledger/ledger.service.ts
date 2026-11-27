import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { newId } from '@/common/utils/id';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { JournalEntry, JournalType, Prisma } from '@/infrastructure/prisma/generated/client';
import {
  type AccountRef,
  type LineInput,
  accountKey,
  accountType,
  balanceDelta,
  mustStayNonNegative,
  validateLines,
} from './ledger-rules';

type Tx = Prisma.TransactionClient;

export interface PostEntryInput {
  type: JournalType;
  /** Unik per operasi, mis. `topup:approve:<id>` — post ulang dengan key sama tidak menggandakan. */
  idempotencyKey: string;
  description: string;
  reference?: { type: string; id: string; code?: string };
  createdById?: string;
  lines: LineInput[];
}

export interface UserBalances {
  available: number;
  held: number;
}

/**
 * SATU-SATUNYA jalur perubahan saldo (task.md: "mutasi saldo hanya lewat LedgerService").
 * - Baris jurnal seimbang (dicek di sini & oleh constraint trigger deferred di DB).
 * - Akun yang terlibat dikunci `SELECT … FOR UPDATE` (urut id → bebas deadlock) lalu saldo
 *   dicek agar tidak negatif; saldo sendiri diperbarui trigger DB dari baris jurnal.
 * - Idempoten lewat `idempotencyKey` unik.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Catat jurnal. Bila `tx` diberikan, ikut transaksi pemanggil (mis. ubah status top up +
   * jurnal secara atomik); bila tidak, membuka transaksi sendiri.
   */
  async post(input: PostEntryInput, tx?: Tx): Promise<JournalEntry> {
    validateLines(input.lines);
    if (tx) return this.postInTx(input, tx);
    try {
      return await this.prisma.$transaction((t) => this.postInTx(input, t));
    } catch (err) {
      // Dua proses dengan key sama berbarengan: yang kalah mengembalikan jurnal yang sudah ada.
      if (isPrismaKnownError(err) && err.code === 'P2002') {
        const existing = await this.prisma.journalEntry.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existing) return existing;
      }
      throw err;
    }
  }

  async balances(userId: string, tx: Tx = this.prisma): Promise<UserBalances> {
    const rows = await tx.ledgerAccount.findMany({
      where: { userId },
      select: { type: true, balance: true },
    });
    return {
      available: rows.find((r) => r.type === 'USER_AVAILABLE')?.balance ?? 0,
      held: rows.find((r) => r.type === 'USER_HELD')?.balance ?? 0,
    };
  }

  private async postInTx(input: PostEntryInput, tx: Tx): Promise<JournalEntry> {
    const existing = await tx.journalEntry.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return existing;

    // Resolusi & penguncian akun.
    const refs = new Map<string, AccountRef>();
    for (const l of input.lines) refs.set(accountKey(l.account), l.account);
    const ids = new Map<string, string>();
    for (const [key, ref] of refs) ids.set(key, await this.accountId(ref, tx));
    const sortedIds = [...new Set(ids.values())].sort();
    const locked = await tx.$queryRaw<{ id: string; balance: number }[]>`
      SELECT id, balance FROM ledger_accounts WHERE id = ANY(${sortedIds}) ORDER BY id FOR UPDATE`;
    const balanceById = new Map(locked.map((r) => [r.id, Number(r.balance)]));

    // Cek saldo cukup (lebih ramah daripada pelanggaran CHECK constraint).
    const delta = new Map<string, number>();
    for (const l of input.lines) {
      const id = ids.get(accountKey(l.account))!;
      delta.set(
        id,
        (delta.get(id) ?? 0) + balanceDelta(accountType(l.account), l.debit ?? 0, l.credit ?? 0),
      );
    }
    for (const [key, ref] of refs) {
      const id = ids.get(key)!;
      if (
        mustStayNonNegative(accountType(ref)) &&
        (balanceById.get(id) ?? 0) + (delta.get(id) ?? 0) < 0
      ) {
        throw new AppException(
          ErrorCode.INSUFFICIENT_BALANCE,
          'Saldo tidak cukup.',
          HttpStatus.CONFLICT,
        );
      }
    }

    // Pelanggaran unik idempotencyKey (race) ditangani di post().
    return tx.journalEntry.create({
      data: {
        type: input.type,
        idempotencyKey: input.idempotencyKey,
        description: input.description,
        referenceType: input.reference?.type,
        referenceId: input.reference?.id,
        referenceCode: input.reference?.code,
        createdById: input.createdById,
        lines: {
          create: input.lines.map((l) => ({
            accountId: ids.get(accountKey(l.account))!,
            debit: l.debit ?? 0,
            credit: l.credit ?? 0,
          })),
        },
      },
    });
  }

  /** Id akun; akun pengguna dibuat saat pertama dipakai (saldo awal 0). */
  private async accountId(ref: AccountRef, tx: Tx): Promise<string> {
    if ('system' in ref) {
      const acc = await tx.ledgerAccount.findFirst({
        where: { type: ref.system, userId: null },
        select: { id: true },
      });
      if (!acc) throw new Error(`Akun sistem ${ref.system} tidak ada (cek migrasi)`);
      return acc.id;
    }
    // ON CONFLICT DO NOTHING: dua transaksi bersamaan yang sama-sama membuat akun tidak saling
    // menggagalkan (yang kedua menunggu lalu memakai baris yang sudah ada).
    await tx.$executeRaw`
      INSERT INTO ledger_accounts (id, type, user_id)
      VALUES (${newId()}, ${ref.type}::"LedgerAccountType", ${ref.userId})
      ON CONFLICT (user_id, type) DO NOTHING`;
    const acc = await tx.ledgerAccount.findUniqueOrThrow({
      where: { userId_type: { userId: ref.userId, type: ref.type } },
      select: { id: true },
    });
    return acc.id;
  }
}
