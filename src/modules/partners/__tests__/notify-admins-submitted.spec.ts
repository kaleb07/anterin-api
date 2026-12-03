import { PartnerApplicationsService } from '../partner-applications.service';

function setup(findById: jest.Mock) {
  const app = { id: 'app1', userId: 'u1', type: 'MERCHANT', status: 'NEEDS_FIX', items: [] };
  const prisma = {
    partnerApplication: {
      findUnique: jest.fn().mockResolvedValue(app),
      update: jest.fn().mockResolvedValue({ ...app, status: 'REVIEW' }),
    },
  };
  const notifications = { notifyAdmins: jest.fn().mockResolvedValue(undefined) };
  const deps = [prisma, { findById }, {}, {}, {}, {}, {}, {}, notifications] as never[];
  const svc = new (PartnerApplicationsService as new (...a: never[]) => PartnerApplicationsService)(
    ...deps,
  );
  jest.spyOn(svc, 'get').mockResolvedValue({ status: 'REVIEW' } as never);
  // Kelengkapan dokumen bukan fokus test ini.
  jest
    .spyOn(svc as unknown as { assertComplete: () => Promise<void> }, 'assertComplete')
    .mockResolvedValue(undefined);
  return { svc, prisma, notifications };
}

describe('PartnerApplicationsService – notifikasi admin saat dikirim ulang', () => {
  it('nama mitra tersedia → disebut di notifikasi', async () => {
    const t = setup(jest.fn().mockResolvedValue({ name: 'Bu Sari' }));
    await t.svc.resubmit('u1');
    expect(t.notifications.notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'admin.verification_submitted',
        title: 'Pendaftaran dikirim ulang',
        body: 'Merchant Bu Sari menunggu verifikasi setelah perbaikan.',
        data: { applicationId: 'app1', partnerType: 'MERCHANT' },
      }),
    );
  });

  it('gagal mengambil nama → tidak 500 (status sudah REVIEW), notifikasi tetap tanpa nama', async () => {
    const t = setup(jest.fn().mockRejectedValue(new Error('db down')));
    await expect(t.svc.resubmit('u1')).resolves.toEqual({ status: 'REVIEW' });
    expect(t.prisma.partnerApplication.update).toHaveBeenCalled();
    expect(t.notifications.notifyAdmins).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Merchant menunggu verifikasi setelah perbaikan.' }),
    );
  });
});
