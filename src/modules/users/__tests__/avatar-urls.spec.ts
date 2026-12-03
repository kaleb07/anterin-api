import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import { UsersService } from '../users.service';
import type { UsersRepository } from '../users.repository';

function setup(rows: Array<{ id: string; avatar: { publicId: string; version: number } | null }>) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const publicUrl = jest.fn((a: { publicId: string } | null, w?: number) =>
    a ? `https://cdn/w_${w}/${a.publicId}` : null,
  );
  const svc = new UsersService(
    {} as UsersRepository,
    { user: { findMany } } as unknown as PrismaService,
    { publicUrl } as unknown as UploadsService,
  );
  return { svc, findMany, publicUrl };
}

describe('UsersService.avatarUrls', () => {
  it('satu kueri untuk id unik; hanya user berfoto & tidak dihapus; thumbnail 128px', async () => {
    const { svc, findMany } = setup([
      { id: 'u1', avatar: { publicId: 'avatars/u1', version: 1 } },
      { id: 'u2', avatar: null },
    ]);
    const map = await svc.avatarUrls(['u1', 'u2', 'u1', null, undefined]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1', 'u2'] }, avatarAssetId: { not: null }, status: { not: 'DELETED' } },
      select: { id: true, avatar: { select: { publicId: true, version: true, format: true } } },
    });
    expect(map.get('u1')).toBe('https://cdn/w_128/avatars/u1');
    expect(map.has('u2')).toBe(false);
  });

  it('tanpa id → tanpa kueri', async () => {
    const { svc, findMany } = setup([]);
    expect((await svc.avatarUrls([])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
