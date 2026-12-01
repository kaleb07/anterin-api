import { adminApplicationWhere } from '@/modules/partners/application-filters';
import { adminTopupWhere } from '@/modules/topups/topup-filters';
import {
  adminWithdrawalWhere,
  isWithdrawalOverdue,
} from '@/modules/withdrawals/withdrawal-filters';
import { phoneQuery, rupiahQuery, wibCreatedRange } from '../search';

describe('search helpers', () => {
  it('wibCreatedRange: tanggal WIB inklusif → [00:00 WIB from, 00:00 WIB to+1)', () => {
    expect(wibCreatedRange()).toBeUndefined();
    expect(wibCreatedRange('2026-12-01', '2026-12-01')).toEqual({
      gte: new Date('2026-11-30T17:00:00Z'),
      lt: new Date('2026-12-01T17:00:00Z'),
    });
    expect(wibCreatedRange(undefined, '2026-12-01')).toEqual({
      lt: new Date('2026-12-01T17:00:00Z'),
    });
  });

  it.each([
    ['100123', 100_123],
    ['100.123', 100_123],
    ['Rp 100.123', 100_123],
    ['rp100,123', 100_123],
    ['TU-123', null],
    ['Sinta', null],
    ['99999999999', null],
    ['3000000000', null],
  ])('rupiahQuery(%s) → %s', (q, n) => {
    expect(rupiahQuery(q)).toBe(n);
  });

  it('phoneQuery: nomor lokal → E.164', () => {
    expect(phoneQuery('0812-3456')).toBe('+628123456');
    expect(phoneQuery('62812345')).toBe('+62812345');
    expect(phoneQuery('Sinta')).toBeNull();
  });
});

describe('adminTopupWhere', () => {
  it('default: hanya status', () => {
    expect(adminTopupWhere({ status: 'AWAITING_REVIEW' })).toEqual({ status: 'AWAITING_REVIEW' });
  });

  it('q angka → cocok nominal persis + kode/nama/email', () => {
    expect(adminTopupWhere({ status: 'AWAITING_REVIEW', q: '100.123' })).toEqual({
      status: 'AWAITING_REVIEW',
      OR: [
        { code: { contains: '100.123', mode: 'insensitive' } },
        { user: { name: { contains: '100.123', mode: 'insensitive' } } },
        { user: { email: { contains: '100.123', mode: 'insensitive' } } },
        { totalAmount: 100_123 },
      ],
    });
  });

  it('q teks → tanpa nominal; rentang tanggal WIB', () => {
    const w = adminTopupWhere({ status: 'APPROVED', q: 'sinta', from: '2026-12-01' });
    expect(w.OR).toHaveLength(3);
    expect(w.createdAt).toEqual({ gte: new Date('2026-11-30T17:00:00Z') });
  });
});

describe('adminWithdrawalWhere', () => {
  it('q, peran, tanggal', () => {
    expect(
      adminWithdrawalWhere({
        status: 'REQUESTED',
        q: 'wd-1',
        role: 'COURIER',
        to: '2026-12-01',
      }),
    ).toEqual({
      status: 'REQUESTED',
      user: { role: 'COURIER' },
      createdAt: { lt: new Date('2026-12-01T17:00:00Z') },
      OR: [
        { code: { contains: 'wd-1', mode: 'insensitive' } },
        { user: { name: { contains: 'wd-1', mode: 'insensitive' } } },
        { holderName: { contains: 'wd-1', mode: 'insensitive' } },
      ],
    });
  });

  it('overdue hanya REQUESTED yang lewat batas', () => {
    const now = new Date('2026-12-02T05:00:00Z');
    const past = new Date(now.getTime() - 1);
    expect(isWithdrawalOverdue({ status: 'REQUESTED', dueAt: past }, now)).toBe(true);
    expect(isWithdrawalOverdue({ status: 'COMPLETED', dueAt: past }, now)).toBe(false);
    expect(
      isWithdrawalOverdue({ status: 'REQUESTED', dueAt: new Date(now.getTime() + 1) }, now),
    ).toBe(false);
  });

  it('filter overdue=true → REQUESTED dengan dueAt < sekarang', () => {
    const now = new Date('2026-12-02T05:00:00Z');
    expect(adminWithdrawalWhere({ status: 'COMPLETED', overdue: true }, now)).toEqual({
      status: 'REQUESTED',
      dueAt: { lt: now },
    });
  });
});

describe('adminApplicationWhere', () => {
  it('default: status (+ tipe)', () => {
    expect(adminApplicationWhere({ status: 'REVIEW', type: 'MERCHANT' })).toEqual({
      status: 'REVIEW',
      type: 'MERCHANT',
    });
  });

  it('q → nama warung, nama/email/telepon pemilik (telepon lokal juga dicocokkan ke +62)', () => {
    const w = adminApplicationWhere({ status: 'REVIEW', q: '0812345' });
    expect(w.OR).toEqual([
      { user: { name: { contains: '0812345', mode: 'insensitive' } } },
      { user: { email: { contains: '0812345', mode: 'insensitive' } } },
      { user: { phone: { contains: '0812345' } } },
      { user: { phone: { contains: '+62812345' } } },
      { user: { shop: { is: { name: { contains: '0812345', mode: 'insensitive' } } } } },
    ]);
    expect(adminApplicationWhere({ status: 'REVIEW', q: 'Bakmi' }).OR).toHaveLength(4);
  });
});
