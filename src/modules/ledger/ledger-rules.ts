/**
 * Aturan double-entry — fungsi murni (tanpa I/O). Database menegakkan aturan yang sama
 * lewat CHECK & trigger (lihat migrasi wallet_ledger); di sini untuk error lebih awal & test.
 */

export type LedgerAccountType =
  'USER_AVAILABLE' | 'USER_HELD' | 'ADMIN_BANK' | 'COMMISSION' | 'ESCROW';
export type SystemAccount = 'ADMIN_BANK' | 'COMMISSION' | 'ESCROW';

export type AccountRef =
  { system: SystemAccount } | { userId: string; type: 'USER_AVAILABLE' | 'USER_HELD' };

export interface LineInput {
  account: AccountRef;
  debit?: number;
  credit?: number;
}

/** Akun aset bertambah saat debit; sisanya (kewajiban/pendapatan) bertambah saat kredit. */
export function balanceDelta(type: LedgerAccountType, debit: number, credit: number): number {
  return type === 'ADMIN_BANK' ? debit - credit : credit - debit;
}

/** Akun yang saldonya tidak boleh negatif. */
export function mustStayNonNegative(type: LedgerAccountType): boolean {
  return type !== 'ADMIN_BANK' && type !== 'COMMISSION';
}

export class UnbalancedEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnbalancedEntryError';
  }
}

/** Validasi baris jurnal: ≥2 baris, tiap baris tepat satu sisi integer > 0, Σdebit = Σkredit. */
export function validateLines(lines: LineInput[]): { total: number } {
  if (lines.length < 2) throw new UnbalancedEntryError('Jurnal minimal 2 baris');
  let debit = 0;
  let credit = 0;
  for (const l of lines) {
    const d = l.debit ?? 0;
    const c = l.credit ?? 0;
    for (const v of [d, c]) {
      if (!Number.isSafeInteger(v) || v < 0)
        throw new UnbalancedEntryError('Nominal harus integer rupiah ≥ 0');
    }
    if (d > 0 === c > 0)
      throw new UnbalancedEntryError('Setiap baris harus tepat satu sisi (debit atau kredit)');
    debit += d;
    credit += c;
  }
  if (debit !== credit)
    throw new UnbalancedEntryError(`Jurnal tidak seimbang (debit ${debit}, kredit ${credit})`);
  return { total: debit };
}

export function accountKey(ref: AccountRef): string {
  return 'system' in ref ? `system:${ref.system}` : `user:${ref.userId}:${ref.type}`;
}

export function accountType(ref: AccountRef): LedgerAccountType {
  return 'system' in ref ? ref.system : ref.type;
}
