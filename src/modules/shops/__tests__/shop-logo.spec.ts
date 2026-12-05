import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { ShopsRepository } from '../shops.repository';
import { ShopsService } from '../shops.service';

function setup(rows: unknown[]) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = { shop: { findMany } };
  const uploads = {
    publicUrl: jest.fn((a: { publicId: string } | null, w?: number) =>
      a ? `https://cdn/${a.publicId}?w=${w ?? ''}` : null,
    ),
  };
  const svc = new ShopsService(
    {} as ShopsRepository,
    prisma as unknown as PrismaService,
    uploads as unknown as UploadsService,
    {} as never,
  );
  return { svc, findMany, uploads };
}

describe('ShopsService.logoUrls – foto profil warung = foto akun pemilik', () => {
  it('memetakan id warung → URL thumbnail foto pemilik', async () => {
    const t = setup([
      { id: 's1', owner: { avatar: { publicId: 'av1', version: 3, format: 'jpg' } } },
    ]);
    const map = await t.svc.logoUrls(['s1', 's2', 's1']);
    expect(map.get('s1')).toBe('https://cdn/av1?w=160');
    expect(map.has('s2')).toBe(false);
    // Id unik; hanya pemilik berfoto & belum dihapus.
    expect(t.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ['s1', 's2'] },
          owner: { avatarAssetId: { not: null }, status: { not: 'DELETED' } },
        },
      }),
    );
  });

  it('tanpa id → tidak query', async () => {
    const t = setup([]);
    await expect(t.svc.logoUrls([])).resolves.toEqual(new Map());
    expect(t.findMany).not.toHaveBeenCalled();
  });
});
