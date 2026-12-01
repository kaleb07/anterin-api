import {
  type ActionJob,
  canEscalate,
  canReassignCourier,
  isTicketOverdue,
  ticketActions,
  ticketImpact,
} from '../ticket-rules';

const food = (status: string, courierId: string | null = 'k1'): ActionJob => ({
  kind: 'FOOD',
  status,
  courierId,
  active: !['DELIVERED', 'REJECTED', 'CANCELLED_BY_ADMIN'].includes(status),
});
const parcel = (status: string, courierId: string | null = 'k1'): ActionJob => ({
  kind: 'PARCEL',
  status,
  courierId,
  active: !['DELIVERED', 'NO_COURIER', 'CANCELLED_BY_ADMIN'].includes(status),
});

describe('ticketActions – REASSIGN_COURIER', () => {
  it.each(['ACCEPTED', 'COOKING', 'READY'])(
    'makanan %s + kurir ditugaskan → bisa ganti kurir',
    (status) => {
      expect(ticketActions(food(status), 0)).toEqual([
        'REASSIGN_COURIER',
        'CANCEL_JOB',
        'NO_ACTION',
      ]);
    },
  );

  it('kiriman ASSIGNED + kurir → bisa ganti kurir', () => {
    expect(ticketActions(parcel('ASSIGNED'), 0)).toEqual([
      'REASSIGN_COURIER',
      'CANCEL_JOB',
      'NO_ACTION',
    ]);
  });

  it.each([
    ['makanan COOKING tanpa kurir', food('COOKING', null)],
    ['makanan PENDING_MERCHANT', food('PENDING_MERCHANT', null)],
    ['makanan sudah diambil (PICKED_UP)', food('PICKED_UP')],
    ['makanan selesai', food('DELIVERED')],
    ['kiriman mencari kurir', parcel('SEARCHING_COURIER', null)],
    ['kiriman sudah diambil (PICKED_UP)', parcel('PICKED_UP')],
    ['kiriman dalam perjalanan', parcel('IN_TRANSIT')],
  ])('%s → tidak ada REASSIGN_COURIER', (_label, job) => {
    expect(canReassignCourier(job)).toBe(false);
    expect(ticketActions(job, 10_000)).not.toContain('REASSIGN_COURIER');
  });

  it('aksi lama tidak berubah (urutan tombol)', () => {
    expect(ticketActions(food('DELIVERED'), 16_000)).toEqual(['REFUND', 'NO_ACTION']);
    expect(ticketActions(food('DELIVERED'), 0)).toEqual(['NO_ACTION']);
    expect(ticketActions(food('PICKED_UP'), 0)).toEqual([
      'COMPLETE_JOB',
      'CANCEL_JOB',
      'NO_ACTION',
    ]);
    expect(ticketActions(parcel('IN_TRANSIT'), 0)).toEqual([
      'COMPLETE_JOB',
      'CANCEL_JOB',
      'NO_ACTION',
    ]);
  });
});

describe('ticketImpact', () => {
  const job = {
    kind: 'FOOD' as const,
    total: 38_000,
    merchantEarning: 28_800,
    courierEarning: 7_200,
    platformEarning: 2_000,
  };

  it('hanya untuk aksi yang tersedia', () => {
    expect(ticketImpact(['REASSIGN_COURIER', 'CANCEL_JOB', 'NO_ACTION'], job, 0)).toEqual({
      REASSIGN_COURIER: {},
      CANCEL_JOB: { refundToCustomer: 38_000 },
    });
    expect(ticketImpact(['COMPLETE_JOB', 'CANCEL_JOB', 'NO_ACTION'], job, 0)).toEqual({
      COMPLETE_JOB: { merchant: 28_800, courier: 7_200, commission: 2_000 },
      CANCEL_JOB: { refundToCustomer: 38_000 },
    });
    expect(ticketImpact(['REFUND', 'NO_ACTION'], job, 16_000)).toEqual({ REFUND: { max: 16_000 } });
    expect(ticketImpact([], job, 16_000)).toEqual({});
  });

  it('kiriman: bagian warung 0', () => {
    expect(
      ticketImpact(['COMPLETE_JOB'], { ...job, kind: 'PARCEL', merchantEarning: 99 }, 0)
        .COMPLETE_JOB,
    ).toEqual({ merchant: 0, courier: 7_200, commission: 2_000 });
  });
});

describe('eskalasi & SLA', () => {
  it('eskalasi hanya dari OPEN / IN_PROGRESS', () => {
    expect(canEscalate('OPEN')).toBe(true);
    expect(canEscalate('IN_PROGRESS')).toBe(true);
    expect(canEscalate('RESOLVED')).toBe(false);
  });

  it('overdue: belum selesai & SLA lewat', () => {
    const now = new Date('2026-12-02T05:00:00Z');
    const past = new Date(now.getTime() - 1);
    const future = new Date(now.getTime() + 60_000);
    expect(isTicketOverdue({ status: 'OPEN', slaDueAt: past }, now)).toBe(true);
    expect(isTicketOverdue({ status: 'IN_PROGRESS', slaDueAt: past }, now)).toBe(true);
    expect(isTicketOverdue({ status: 'RESOLVED', slaDueAt: past }, now)).toBe(false);
    expect(isTicketOverdue({ status: 'OPEN', slaDueAt: future }, now)).toBe(false);
  });
});
