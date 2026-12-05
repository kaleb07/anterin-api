import { NotFoundException } from '@nestjs/common';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { MailService } from '@/infrastructure/mail/mail.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { UsersService } from '@/modules/users/users.service';
import type { PartnerApplicationsService } from '../partner-applications.service';
import { PartnerReviewService } from '../partner-review.service';

const INPUT = {
  address: 'Jl. Dipatiukur No. 35, Coblong, Bandung',
  location: { lat: -6.8912, lng: 107.6172 },
};
const BEFORE = { address: 'Jl. Lama No. 1', location: { lat: -6.9, lng: 107.6 } };

function setup(app: { type: string } | null, shopBefore: typeof BEFORE | null = BEFORE) {
  const prisma = {
    partnerApplication: {
      findUnique: jest.fn().mockResolvedValue(app ? { id: 'a1', userId: 'u1', ...app } : null),
    },
  };
  const shops = {
    updateLocationByAdmin: jest.fn().mockResolvedValue(shopBefore ? { before: shopBefore } : null),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const svc = new PartnerReviewService(
    prisma as unknown as PrismaService,
    {} as PartnerApplicationsService,
    shops as unknown as ShopsService,
    audit as unknown as AuditService,
    {} as MailService,
    {} as UsersService,
  );
  const detail = jest.spyOn(svc, 'detail').mockResolvedValue({ id: 'a1' } as never);
  return { svc, shops, audit, detail };
}

describe('PartnerReviewService.updateShopLocation – admin ubah lokasi warung', () => {
  it('warung → alamat & titik diperbarui, audit before/after, kembalikan detail terbaru', async () => {
    const t = setup({ type: 'MERCHANT' });
    await expect(t.svc.updateShopLocation('admin1', 'a1', INPUT)).resolves.toEqual({ id: 'a1' });
    expect(t.shops.updateLocationByAdmin).toHaveBeenCalledWith('u1', INPUT);
    expect(t.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin1',
        action: 'shop.location_update',
        entityId: 'a1',
        before: BEFORE,
        after: INPUT,
      }),
    );
    expect(t.detail).toHaveBeenCalledWith('a1');
  });

  it('pendaftaran tidak ada → 404', async () => {
    const t = setup(null);
    await expect(t.svc.updateShopLocation('admin1', 'x', INPUT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('pendaftar kurir → ditolak, tidak mengubah apa pun', async () => {
    const t = setup({ type: 'COURIER' });
    await expect(t.svc.updateShopLocation('admin1', 'a1', INPUT)).rejects.toBeInstanceOf(
      AppException,
    );
    expect(t.shops.updateLocationByAdmin).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it('warung belum mengisi data warung → ditolak tanpa audit', async () => {
    const t = setup({ type: 'MERCHANT' }, null);
    await expect(t.svc.updateShopLocation('admin1', 'a1', INPUT)).rejects.toThrow(
      'Pendaftar belum mengisi data warung.',
    );
    expect(t.audit.record).not.toHaveBeenCalled();
  });
});
