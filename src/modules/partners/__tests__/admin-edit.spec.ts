import { NotFoundException } from '@nestjs/common';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { MailService } from '@/infrastructure/mail/mail.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { UsersService } from '@/modules/users/users.service';
import type { VehicleType } from '@/infrastructure/prisma/generated/enums';
import { PartnerApplicationsService } from '../partner-applications.service';
import { PartnerReviewService } from '../partner-review.service';

const VEHICLE = {
  vehicleType: 'MOTOR' as VehicleType,
  brand: 'Honda Vario',
  year: 2022,
  plate: 'D 4321 XY',
  color: 'Hitam',
};

// ─────────────── PartnerApplicationsService (aturan & penyimpanan) ───────────────

function appsSetup(app: Record<string, unknown> | null) {
  const tx = {
    applicationItem: { upsert: jest.fn().mockResolvedValue({}) },
    partnerApplication: { update: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    partnerApplication: { findUnique: jest.fn().mockResolvedValue(app) },
    applicationItem: tx.applicationItem,
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const uploads = {
    createSignatureOnBehalf: jest.fn().mockResolvedValue({ uploadUrl: 'u' }),
    verify: jest.fn().mockResolvedValue({ asset: { id: 'asset-new' }, resource: {} }),
    markAttached: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
  };
  const shops = {
    summaryForOwner: jest.fn().mockResolvedValue({
      name: 'Warung Lama',
      phone: '081234567890',
      description: 'Lama',
      categories: [{ slug: 'nasi', name: 'Nasi' }],
    }),
    updateProfile: jest.fn().mockResolvedValue({}),
  };
  const deps = [prisma, {}, {}, shops, {}, {}, uploads, {}, {}];
  const svc = new (PartnerApplicationsService as new (...a: never[]) => PartnerApplicationsService)(
    ...(deps as never[]),
  );
  return { svc, prisma, tx, uploads, shops };
}

const courierApp = (items: unknown[] = []) => ({
  id: 'a1',
  userId: 'u1',
  type: 'COURIER',
  status: 'REVIEW',
  vehicleType: 'MOTOR',
  vehicleBrand: 'Honda Beat',
  vehicleYear: 2019,
  vehiclePlate: 'D 1234 AB',
  vehicleColor: 'Merah',
  items,
});
const merchantApp = { id: 'a2', userId: 'u2', type: 'MERCHANT', status: 'NEEDS_FIX', items: [] };

describe('PartnerApplicationsService – perubahan oleh admin', () => {
  it('signature dokumen: aset milik pendaftar, laju dihitung per admin', async () => {
    const t = appsSetup(courierApp());
    await t.svc.documentSignatureForAdmin('u1', 'admin1', 'SIM_C');
    expect(t.uploads.createSignatureOnBehalf).toHaveBeenCalledWith(
      'u1',
      'admin1',
      'PARTNER_DOCUMENT',
    );
  });

  it('dokumen yang tidak berlaku untuk jenis pendaftar → 400 tanpa signature', async () => {
    const t = appsSetup(merchantApp);
    await expect(t.svc.documentSignatureForAdmin('u2', 'admin1', 'SIM_C')).rejects.toBeInstanceOf(
      AppException,
    );
    await expect(
      t.svc.documentSignatureForAdmin('u2', 'admin1', 'VEHICLE_DATA'),
    ).rejects.toBeInstanceOf(AppException);
    expect(t.uploads.createSignatureOnBehalf).not.toHaveBeenCalled();
  });

  it('ganti dokumen: verifikasi kepemilikan, item → ACCEPTED, aset lama dilepas', async () => {
    const t = appsSetup(courierApp([{ kind: 'SIM_C', assetId: 'asset-old', status: 'NEEDS_FIX' }]));
    await expect(t.svc.replaceDocumentByAdmin('u1', 'SIM_C', 'pid')).resolves.toEqual({
      hadDocument: true,
      previousStatus: 'NEEDS_FIX',
    });
    expect(t.uploads.verify).toHaveBeenCalledWith('u1', 'PARTNER_DOCUMENT', 'pid');
    const arg = t.tx.applicationItem.upsert.mock.calls[0][0] as {
      update: { status: string; assetId: string; reason: null };
      create: { status: string };
    };
    expect(arg.update).toMatchObject({ status: 'ACCEPTED', assetId: 'asset-new', reason: null });
    expect(arg.create.status).toBe('ACCEPTED');
    expect(t.uploads.release).toHaveBeenCalledWith('asset-old', t.tx);
  });

  it('ganti dokumen yang belum pernah diunggah → dibuat, tanpa melepas aset', async () => {
    const t = appsSetup(courierApp());
    await expect(t.svc.replaceDocumentByAdmin('u1', 'KTP', 'pid')).resolves.toEqual({
      hadDocument: false,
      previousStatus: null,
    });
    expect(t.uploads.release).not.toHaveBeenCalled();
  });

  it('ubah kendaraan: data tersimpan, VEHICLE_DATA → ACCEPTED, kembalikan data lama', async () => {
    const t = appsSetup(courierApp());
    const res = await t.svc.updateVehicleByAdmin('u1', VEHICLE);
    expect(res.before).toEqual({
      vehicleType: 'MOTOR',
      brand: 'Honda Beat',
      year: 2019,
      plate: 'D 1234 AB',
      color: 'Merah',
    });
    expect(t.tx.partnerApplication.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: {
        vehicleType: 'MOTOR',
        vehicleBrand: 'Honda Vario',
        vehicleYear: 2022,
        vehiclePlate: 'D 4321 XY',
        vehicleColor: 'Hitam',
      },
    });
    expect(t.tx.applicationItem.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { applicationId_kind: { applicationId: 'a1', kind: 'VEHICLE_DATA' } },
        update: expect.objectContaining({ status: 'ACCEPTED' }) as unknown,
      }),
    );
  });

  it('ubah kendaraan untuk pendaftar warung → ditolak', async () => {
    const t = appsSetup(merchantApp);
    await expect(t.svc.updateVehicleByAdmin('u2', VEHICLE)).rejects.toBeInstanceOf(AppException);
    expect(t.tx.partnerApplication.update).not.toHaveBeenCalled();
  });

  it('ubah data warung: profil diperbarui, SHOP_DATA → ACCEPTED, kembalikan data lama', async () => {
    const t = appsSetup(merchantApp);
    const dto = { name: 'Warung Baru', categorySlugs: ['ayam'] };
    const res = await t.svc.updateShopDataByAdmin('u2', dto);
    expect(t.shops.updateProfile).toHaveBeenCalledWith('u2', dto);
    expect(res.before).toEqual({
      name: 'Warung Lama',
      phone: '081234567890',
      description: 'Lama',
      categorySlugs: ['nasi'],
    });
    expect(t.prisma.applicationItem.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { applicationId_kind: { applicationId: 'a2', kind: 'SHOP_DATA' } },
      }),
    );
  });

  it('data warung belum diisi → ditolak tanpa perubahan', async () => {
    const t = appsSetup(merchantApp);
    t.shops.summaryForOwner.mockResolvedValue(null);
    await expect(t.svc.updateShopDataByAdmin('u2', { name: 'X Y' })).rejects.toThrow(
      'Pendaftar belum mengisi data warung.',
    );
    expect(t.shops.updateProfile).not.toHaveBeenCalled();
  });
});

// ─────────────── PartnerReviewService (pembungkus admin + audit) ───────────────

function reviewSetup(app: { type: string } | null) {
  const prisma = {
    partnerApplication: {
      findUnique: jest.fn().mockResolvedValue(app ? { id: 'a1', userId: 'u1', ...app } : null),
    },
  };
  const applications = {
    documentSignatureForAdmin: jest.fn().mockResolvedValue({ uploadUrl: 'u' }),
    replaceDocumentByAdmin: jest
      .fn()
      .mockResolvedValue({ hadDocument: true, previousStatus: 'NEEDS_FIX' }),
    updateShopDataByAdmin: jest.fn().mockResolvedValue({ before: { name: 'Lama' } }),
    updateVehicleByAdmin: jest.fn().mockResolvedValue({ before: { brand: 'Honda Beat' } }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const svc = new PartnerReviewService(
    prisma as unknown as PrismaService,
    applications as unknown as PartnerApplicationsService,
    {} as ShopsService,
    audit as unknown as AuditService,
    {} as MailService,
    {} as UsersService,
  );
  const detail = jest.spyOn(svc, 'detail').mockResolvedValue({ id: 'a1' } as never);
  return { svc, applications, audit, detail };
}

describe('PartnerReviewService – admin mengubah dokumen & data', () => {
  it('signature dokumen memakai userId pendaftar', async () => {
    const t = reviewSetup({ type: 'COURIER' });
    await t.svc.documentSignature('admin1', 'a1', 'KTP');
    expect(t.applications.documentSignatureForAdmin).toHaveBeenCalledWith('u1', 'admin1', 'KTP');
  });

  it('ganti dokumen → audit document_replace + detail terbaru', async () => {
    const t = reviewSetup({ type: 'COURIER' });
    await expect(t.svc.replaceDocument('admin1', 'a1', 'SIM_C', 'pid')).resolves.toEqual({
      id: 'a1',
    });
    expect(t.applications.replaceDocumentByAdmin).toHaveBeenCalledWith('u1', 'SIM_C', 'pid');
    expect(t.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin1',
        action: 'partner_application.document_replace',
        entityId: 'a1',
        before: { kind: 'SIM_C', hadDocument: true, status: 'NEEDS_FIX' },
        after: { kind: 'SIM_C', status: 'ACCEPTED' },
      }),
    );
    expect(t.detail).toHaveBeenCalledWith('a1');
  });

  it('ubah data warung → audit shop_data_update (before/after)', async () => {
    const t = reviewSetup({ type: 'MERCHANT' });
    await t.svc.updateShopData('admin1', 'a1', { name: 'Baru' });
    expect(t.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'partner_application.shop_data_update',
        before: { name: 'Lama' },
        after: { name: 'Baru' },
      }),
    );
  });

  it('ubah data warung untuk kurir → ditolak tanpa audit', async () => {
    const t = reviewSetup({ type: 'COURIER' });
    await expect(t.svc.updateShopData('admin1', 'a1', { name: 'Baru' })).rejects.toBeInstanceOf(
      AppException,
    );
    expect(t.applications.updateShopDataByAdmin).not.toHaveBeenCalled();
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it('ubah kendaraan → audit vehicle_update', async () => {
    const t = reviewSetup({ type: 'COURIER' });
    await t.svc.updateVehicle('admin1', 'a1', VEHICLE);
    expect(t.applications.updateVehicleByAdmin).toHaveBeenCalledWith('u1', VEHICLE);
    expect(t.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'partner_application.vehicle_update',
        before: { brand: 'Honda Beat' },
        after: VEHICLE,
      }),
    );
  });

  it('ubah kendaraan untuk warung → ditolak tanpa audit', async () => {
    const t = reviewSetup({ type: 'MERCHANT' });
    await expect(t.svc.updateVehicle('admin1', 'a1', VEHICLE)).rejects.toBeInstanceOf(AppException);
    expect(t.audit.record).not.toHaveBeenCalled();
  });

  it('pendaftaran tidak ada → 404', async () => {
    const t = reviewSetup(null);
    await expect(t.svc.replaceDocument('admin1', 'x', 'KTP', 'pid')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(t.svc.documentSignature('admin1', 'x', 'KTP')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
