import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { AppException } from '@/common/exceptions/app.exception';
import { DAY_MS, toWibDate, wibDateStart } from '@/common/utils/wib';
import type { JournalType } from '@/infrastructure/prisma/generated/enums';
import { JOURNAL_GROUPS, LedgerQueryService } from '@/modules/ledger/ledger-query.service';
import {
  type AdminLedgerQueryDto,
  LEDGER_GROUPS,
  type LedgerEntryResponse,
  type LedgerGroup,
  type ReconciliationResponse,
} from './dto/admin-ledger.dto';

const SYSTEM_LABEL: Record<string, string> = {
  ADMIN_BANK: 'Bank admin',
  COMMISSION: 'Komisi platform',
  ESCROW: 'Escrow pesanan',
};
const USER_LABEL: Record<string, string> = { USER_AVAILABLE: 'tersedia', USER_HELD: 'ditahan' };

export const CSV_MAX_ROWS = 10_000;
const MAX_RANGE_DAYS = 366;

type EntryRow = Awaited<ReturnType<LedgerQueryService['entries']>>['rows'][number];

/** A08 – Rekonsiliasi & jurnal untuk admin (hanya baca). */
@Injectable()
export class AdminLedgerService {
  constructor(private readonly ledgerQuery: LedgerQueryService) {}

  async reconciliation(): Promise<ReconciliationResponse> {
    const r = await this.ledgerQuery.reconciliation();
    return { ...r, balanced: r.difference === 0 && r.unbalancedEntries === 0 };
  }

  async entries(
    q: AdminLedgerQueryDto,
  ): Promise<Paginated<LedgerEntryResponse> & { counts: Record<LedgerGroup, number> }> {
    const range = this.range(q);
    const [page, ...counts] = await Promise.all([
      this.ledgerQuery.entries({
        ...range,
        types: this.types(q.group),
        q: q.q,
        skip: q.skip,
        take: q.limit,
      }),
      ...LEDGER_GROUPS.map((g) =>
        this.ledgerQuery.count({ ...range, types: JOURNAL_GROUPS[g], q: q.q }),
      ),
    ]);
    return {
      ...paginate(page.rows.map(toEntry), page.total, q),
      counts: Object.fromEntries(LEDGER_GROUPS.map((g, i) => [g, counts[i]])) as Record<
        LedgerGroup,
        number
      >,
    };
  }

  /** "Ekspor CSV": satu baris per baris jurnal, waktu dalam WIB. */
  async csv(q: AdminLedgerQueryDto): Promise<{ filename: string; body: string }> {
    const range = this.range(q);
    const { rows, total } = await this.ledgerQuery.entries({
      ...range,
      types: this.types(q.group),
      q: q.q,
      skip: 0,
      take: CSV_MAX_ROWS,
    });
    if (total > CSV_MAX_ROWS) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        `Terlalu banyak data (${total}). Persempit rentang tanggal.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const header = [
      'waktu_wib',
      'jenis',
      'kode_referensi',
      'keterangan',
      'akun',
      'debit',
      'kredit',
      'entry_id',
    ];
    const lines = [header.join(',')];
    for (const e of rows) {
      const at = new Date(e.createdAt.getTime() + 7 * 60 * 60 * 1000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19);
      for (const l of toEntry(e).lines) {
        lines.push(
          [at, e.type, e.referenceCode ?? '', e.description, l.account, l.debit, l.credit, e.id]
            .map(csvCell)
            .join(','),
        );
      }
    }
    const filename = `jurnal-${toWibDate(range.from)}_${toWibDate(new Date(range.to.getTime() - 1))}.csv`;
    // BOM agar Excel membaca UTF-8 dengan benar.
    return { filename, body: `\uFEFF${lines.join('\r\n')}\r\n` };
  }

  private types(group?: LedgerGroup): JournalType[] | undefined {
    return group ? JOURNAL_GROUPS[group] : undefined;
  }

  /** [from 00:00 WIB, to+1 00:00 WIB). Default 30 hari terakhir. */
  private range(q: AdminLedgerQueryDto): { from: Date; to: Date } {
    const to = new Date(wibDateStart(q.to ?? toWibDate(new Date())).getTime() + DAY_MS);
    const from = q.from ? wibDateStart(q.from) : new Date(to.getTime() - 30 * DAY_MS);
    if (from >= to || to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'from', messages: ['Rentang tanggal tidak valid (maks. 1 tahun).'] }],
      );
    }
    return { from, to };
  }
}

function toEntry(e: EntryRow): LedgerEntryResponse {
  return {
    id: e.id,
    type: e.type,
    description: e.description,
    referenceCode: e.referenceCode,
    amount: e.lines.reduce((s, l) => s + l.debit, 0),
    lines: e.lines.map((l) => ({
      account: l.account.user
        ? `${l.account.user.name} (${l.account.user.role}) – ${USER_LABEL[l.account.type] ?? l.account.type}`
        : (SYSTEM_LABEL[l.account.type] ?? l.account.type),
      accountType: l.account.type,
      userId: l.account.userId,
      debit: l.debit,
      credit: l.credit,
    })),
    createdAt: e.createdAt,
  };
}

/** Escape CSV + cegah formula injection (=, +, -, @) saat dibuka di spreadsheet. */
function csvCell(v: string | number): string {
  if (typeof v === 'number') return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
