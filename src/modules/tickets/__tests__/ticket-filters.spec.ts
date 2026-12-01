import { adminTicketWhere } from '../ticket-filters';

const NOW = new Date('2026-12-02T05:00:00Z');

describe('adminTicketWhere', () => {
  it('tanpa filter → semua tiket', () => {
    expect(adminTicketWhere({}, NOW)).toEqual({});
  });

  it('status, kategori, prioritas, peran pelapor digabung dengan AND', () => {
    expect(
      adminTicketWhere(
        { status: 'OPEN', category: 'ACCIDENT', priority: 'HIGH', reporterRole: 'COURIER' },
        NOW,
      ),
    ).toEqual({
      AND: [
        { status: 'OPEN' },
        { category: 'ACCIDENT' },
        { priority: 'HIGH' },
        { reporterRole: 'COURIER' },
      ],
    });
  });

  it('overdue=true → belum selesai & SLA < sekarang; false → tanpa filter', () => {
    expect(adminTicketWhere({ overdue: true }, NOW)).toEqual({
      AND: [{ status: { not: 'RESOLVED' }, slaDueAt: { lt: NOW } }],
    });
    expect(adminTicketWhere({ overdue: false }, NOW)).toEqual({});
  });

  it('q → kode tiket / kode pesanan (case-insensitive) / pelapor yang namanya cocok', () => {
    expect(adminTicketWhere({ q: '  knd-12 ' }, NOW, ['u1', 'u2'])).toEqual({
      AND: [
        {
          OR: [
            { code: { contains: 'knd-12', mode: 'insensitive' } },
            { subjectCode: { contains: 'knd-12', mode: 'insensitive' } },
            { reporterId: { in: ['u1', 'u2'] } },
          ],
        },
      ],
    });
    // Tanpa pelapor yang cocok → tidak ada klausa `in: []`.
    const where = adminTicketWhere({ q: 'ANT-5' }, NOW);
    expect(JSON.stringify(where)).not.toContain('reporterId');
  });

  it('kata kunci berisi wildcard SQL tetap nilai biasa (parameter Prisma)', () => {
    const where = adminTicketWhere({ q: "%'; DROP TABLE x; --" }, NOW);
    expect(where).toEqual({
      AND: [
        {
          OR: [
            { code: { contains: "%'; DROP TABLE x; --", mode: 'insensitive' } },
            { subjectCode: { contains: "%'; DROP TABLE x; --", mode: 'insensitive' } },
          ],
        },
      ],
    });
  });
});
