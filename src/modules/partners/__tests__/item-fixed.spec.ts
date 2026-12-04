import { PartnerApplicationsService } from '../partner-applications.service';

type Item = { status: string; reviewedAt: Date | null; updatedAt: Date };
type App = { status: string; reviewedAt: Date | null };

const svc = new (PartnerApplicationsService as new (...a: never[]) => PartnerApplicationsService)(
  ...([{}, {}, {}, {}, {}, {}, {}, {}, {}] as never[]),
);
const isFixed = (app: App, item?: Item) =>
  (svc as unknown as { isFixed: (a: App, i?: Item) => boolean }).isFixed(app, item);

const reviewedAt = new Date('2026-12-01T10:00:00Z');
const before = new Date('2026-12-01T09:00:00Z');
const after = new Date('2026-12-02T08:00:00Z');
const fixApp: App = { status: 'NEEDS_FIX', reviewedAt };

describe('PartnerApplicationsService – penanda item "sudah diperbaiki"', () => {
  it('ditandai lalu diunggah ulang (PENDING, tanpa reviewedAt, diubah setelah ditinjau) → fixed', () => {
    expect(isFixed(fixApp, { status: 'PENDING', reviewedAt: null, updatedAt: after })).toBe(true);
  });

  it('masih NEEDS_FIX atau sudah ACCEPTED → bukan fixed', () => {
    expect(isFixed(fixApp, { status: 'NEEDS_FIX', reviewedAt, updatedAt: reviewedAt })).toBe(false);
    expect(isFixed(fixApp, { status: 'ACCEPTED', reviewedAt, updatedAt: after })).toBe(false);
  });

  it('PENDING yang tidak diputuskan admin (tidak diubah setelah ditinjau) → bukan fixed', () => {
    expect(isFixed(fixApp, { status: 'PENDING', reviewedAt: null, updatedAt: before })).toBe(false);
  });

  it('di luar NEEDS_FIX atau item belum ada → bukan fixed', () => {
    const item = { status: 'PENDING', reviewedAt: null, updatedAt: after };
    expect(isFixed({ status: 'REVIEW', reviewedAt }, item)).toBe(false);
    expect(isFixed({ status: 'NEEDS_FIX', reviewedAt: null }, item)).toBe(false);
    expect(isFixed(fixApp, undefined)).toBe(false);
  });
});
