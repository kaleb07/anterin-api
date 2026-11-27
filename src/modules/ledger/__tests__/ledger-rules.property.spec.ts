import fc from 'fast-check';
import {
  type AccountRef,
  type LedgerAccountType,
  type LineInput,
  UnbalancedEntryError,
  accountKey,
  accountType,
  balanceDelta,
  validateLines,
} from '../ledger-rules';

/**
 * AC Fase 5 (property test): total debit = total kredit untuk SETIAP jurnal, dan dengan
 * double-entry, persamaan neraca selalu terjaga: aset (bank) = kewajiban (saldo pengguna)
 * + komisi + escrow — berapa pun & bagaimana pun urutan transaksinya.
 */

const users = ['u1', 'u2', 'u3'];
const accountArb: fc.Arbitrary<AccountRef> = fc.oneof(
  fc.constantFrom<AccountRef>(
    { system: 'ADMIN_BANK' },
    { system: 'COMMISSION' },
    { system: 'ESCROW' },
  ),
  fc.record({
    userId: fc.constantFrom(...users),
    type: fc.constantFrom<'USER_AVAILABLE' | 'USER_HELD'>('USER_AVAILABLE', 'USER_HELD'),
  }),
);
const amountArb = fc.integer({ min: 1, max: 5_000_000 });

/** Jurnal seimbang acak: beberapa debit dipecah ke beberapa kredit dengan total sama. */
const balancedEntryArb: fc.Arbitrary<LineInput[]> = fc
  .tuple(
    fc.array(fc.tuple(accountArb, amountArb), { minLength: 1, maxLength: 4 }),
    fc.array(accountArb, { minLength: 1, maxLength: 4 }),
  )
  .map(([debits, creditAccounts]) => {
    const total = debits.reduce((s, [, a]) => s + a, 0);
    const lines: LineInput[] = debits.map(([account, debit]) => ({ account, debit }));
    // Pecah total ke akun kredit (sisa ke akun terakhir), tanpa baris nol.
    let remaining = total;
    creditAccounts.forEach((account, i) => {
      const last = i === creditAccounts.length - 1;
      const part = last
        ? remaining
        : Math.max(1, Math.floor(remaining / (creditAccounts.length - i)));
      if (part > 0 && remaining > 0) {
        lines.push({ account, credit: Math.min(part, remaining) });
        remaining -= Math.min(part, remaining);
      }
    });
    return lines;
  });

/** Simulasi buku besar murni memakai aturan yang sama dengan trigger DB. */
function applyAll(
  entries: LineInput[][],
): Map<string, { type: LedgerAccountType; balance: number }> {
  const book = new Map<string, { type: LedgerAccountType; balance: number }>();
  for (const lines of entries) {
    validateLines(lines);
    for (const l of lines) {
      const key = accountKey(l.account);
      const acc = book.get(key) ?? { type: accountType(l.account), balance: 0 };
      acc.balance += balanceDelta(acc.type, l.debit ?? 0, l.credit ?? 0);
      book.set(key, acc);
    }
  }
  return book;
}

describe('ledger – property tests', () => {
  it('setiap jurnal seimbang: Σdebit = Σkredit (diterima validateLines)', () => {
    fc.assert(
      fc.property(balancedEntryArb, (lines) => {
        const debit = lines.reduce((s, l) => s + (l.debit ?? 0), 0);
        const credit = lines.reduce((s, l) => s + (l.credit ?? 0), 0);
        expect(debit).toBe(credit);
        expect(validateLines(lines).total).toBe(debit);
      }),
      { numRuns: 500 },
    );
  });

  it('jurnal tidak seimbang SELALU ditolak', () => {
    fc.assert(
      fc.property(balancedEntryArb, fc.integer({ min: 1, max: 1_000 }), (lines, skew) => {
        const broken = lines.map((l, i) =>
          i === 0 && l.debit ? { ...l, debit: l.debit + skew } : l,
        );
        if (broken[0].debit === lines[0].debit) return; // baris pertama bukan debit
        expect(() => validateLines(broken)).toThrow(UnbalancedEntryError);
      }),
      { numRuns: 300 },
    );
  });

  it('persamaan neraca selalu terjaga: bank = saldo pengguna + komisi + escrow', () => {
    fc.assert(
      fc.property(fc.array(balancedEntryArb, { minLength: 1, maxLength: 40 }), (entries) => {
        const book = applyAll(entries);
        let bank = 0;
        let others = 0;
        for (const acc of book.values()) {
          if (acc.type === 'ADMIN_BANK') bank += acc.balance;
          else others += acc.balance;
        }
        // Rekonsiliasi A08: selisih harus Rp0.
        expect(bank - others).toBe(0);
      }),
      { numRuns: 300 },
    );
  });

  it('jurnal pembalik (debit↔kredit) mengembalikan semua saldo ke awal', () => {
    fc.assert(
      fc.property(balancedEntryArb, (lines) => {
        const reversal = lines.map((l) => ({
          account: l.account,
          debit: l.credit,
          credit: l.debit,
        }));
        for (const acc of applyAll([lines, reversal]).values()) expect(acc.balance).toBe(0);
      }),
      { numRuns: 300 },
    );
  });

  it.each([
    ['satu baris', [{ account: { system: 'ADMIN_BANK' }, debit: 100 }]],
    [
      'debit & kredit di baris sama',
      [
        { account: { system: 'ADMIN_BANK' }, debit: 100, credit: 100 },
        { account: { system: 'COMMISSION' }, credit: 0 },
      ],
    ],
    [
      'nominal pecahan',
      [
        { account: { system: 'ADMIN_BANK' }, debit: 10.5 },
        { account: { system: 'COMMISSION' }, credit: 10.5 },
      ],
    ],
    [
      'nominal negatif',
      [
        { account: { system: 'ADMIN_BANK' }, debit: -5 },
        { account: { system: 'COMMISSION' }, credit: -5 },
      ],
    ],
    [
      'baris nol',
      [
        { account: { system: 'ADMIN_BANK' }, debit: 0 },
        { account: { system: 'COMMISSION' }, credit: 0 },
      ],
    ],
  ] as [string, LineInput[]][])('menolak %s', (_n, lines) => {
    expect(() => validateLines(lines)).toThrow(UnbalancedEntryError);
  });

  it('arah saldo: bank bertambah saat debit, saldo pengguna bertambah saat kredit', () => {
    expect(balanceDelta('ADMIN_BANK', 100, 0)).toBe(100);
    expect(balanceDelta('USER_AVAILABLE', 0, 100)).toBe(100);
    expect(balanceDelta('USER_AVAILABLE', 100, 0)).toBe(-100);
    expect(balanceDelta('COMMISSION', 0, 100)).toBe(100);
  });
});
