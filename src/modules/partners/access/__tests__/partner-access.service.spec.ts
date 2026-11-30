import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { PartnerAccessService } from '../partner-access.service';

function serviceWith(status: string | null) {
  const findUnique = jest.fn().mockResolvedValue(status === null ? null : { status });
  const prisma = { partnerApplication: { findUnique } } as unknown as PrismaService;
  return { svc: new PartnerAccessService(prisma), findUnique };
}

async function errorOf(p: Promise<unknown>): Promise<AppException> {
  try {
    await p;
  } catch (e) {
    return e as AppException;
  }
  throw new Error('seharusnya ditolak');
}

describe('PartnerAccessService.assertActive', () => {
  it('pelanggan & admin tidak dicek sama sekali', async () => {
    const { svc, findUnique } = serviceWith(null);
    await svc.assertActive({ id: 'u1', role: 'CUSTOMER' });
    await svc.assertActive({ id: 'u2', role: 'ADMIN' });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('merchant/kurir ACTIVE → lolos', async () => {
    const { svc } = serviceWith('ACTIVE');
    await expect(svc.assertActive({ id: 'm1', role: 'MERCHANT' })).resolves.toBeUndefined();
    await expect(svc.assertActive({ id: 'k1', role: 'COURIER' })).resolves.toBeUndefined();
  });

  it.each(['DRAFT', 'REVIEW', 'NEEDS_FIX'])(
    '%s → 403 PARTNER_NOT_APPROVED dengan applicationStatus',
    async (status) => {
      const { svc } = serviceWith(status);
      const err = await errorOf(svc.assertActive({ id: 'k1', role: 'COURIER' }));
      expect(err).toBeInstanceOf(AppException);
      expect(err.getStatus()).toBe(403);
      expect(err.getResponse()).toMatchObject({
        code: 'PARTNER_NOT_APPROVED',
        details: { applicationStatus: status },
      });
    },
  );

  it('mitra tanpa data pendaftaran → 403 (applicationStatus null)', async () => {
    const { svc } = serviceWith(null);
    const err = await errorOf(svc.assertActive({ id: 'm1', role: 'MERCHANT' }));
    expect(err.getResponse()).toMatchObject({
      code: 'PARTNER_NOT_APPROVED',
      details: { applicationStatus: null },
    });
  });
});
