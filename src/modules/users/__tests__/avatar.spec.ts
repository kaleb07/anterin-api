import type { User } from '@/infrastructure/prisma/generated/client';
import { UsersService } from '../users.service';

const user = (over: Partial<User> = {}): User => ({
  id: 'u1',
  role: 'ADMIN',
  status: 'ACTIVE',
  name: 'Rina Admin',
  email: 'rina@contoh.id',
  phone: null,
  passwordHash: 'x',
  emailVerifiedAt: new Date(),
  passwordChangedAt: null,
  deletedAt: null,
  avatarAssetId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

function setup(current: User = user()) {
  const tx = { bankAccount: { updateMany: jest.fn() } };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    partnerApplication: { findUnique: jest.fn() },
    uploadedAsset: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ publicId: 'antarin/users/a1', version: 7, format: 'jpg' }),
    },
  };
  const repo = {
    findById: jest.fn().mockResolvedValue(current),
    update: jest.fn((_id: string, data: object) => Promise.resolve({ ...current, ...data })),
  };
  const uploads = {
    verify: jest.fn().mockResolvedValue({ asset: { id: 'as-new' }, resource: {} }),
    markAttached: jest.fn().mockResolvedValue({ id: 'as-new' }),
    release: jest.fn(),
    publicUrl: jest.fn((a: { publicId: string } | null) =>
      a ? `https://res.cloudinary.com/demo/image/upload/w_256/${a.publicId}` : null,
    ),
  };
  const svc = new UsersService(repo as never, prisma as never, uploads as never);
  return { svc, repo, uploads, prisma, tx };
}

describe('UsersService – foto profil', () => {
  it('pasang foto baru: aset AVATAR milik user diverifikasi, dilampirkan, foto lama dilepas', async () => {
    const t = setup(user({ avatarAssetId: 'as-old' }));
    await t.svc.updateProfile('u1', { avatarPublicId: 'antarin/users/a1' });
    expect(t.uploads.verify).toHaveBeenCalledWith('u1', 'AVATAR', 'antarin/users/a1');
    expect(t.uploads.markAttached).toHaveBeenCalled();
    expect(t.repo.update).toHaveBeenCalledWith(
      'u1',
      { avatar: { connect: { id: 'as-new' } } },
      t.tx,
    );
    expect(t.uploads.release).toHaveBeenCalledWith('as-old', t.tx);
  });

  it('null = hapus foto: tanpa verifikasi, relasi diputus, aset lama dilepas', async () => {
    const t = setup(user({ avatarAssetId: 'as-old' }));
    await t.svc.updateProfile('u1', { avatarPublicId: null });
    expect(t.uploads.verify).not.toHaveBeenCalled();
    expect(t.repo.update).toHaveBeenCalledWith('u1', { avatar: { disconnect: true } }, t.tx);
    expect(t.uploads.release).toHaveBeenCalledWith('as-old', t.tx);
  });

  it('tidak dikirim = foto tetap (ubah nama saja)', async () => {
    const t = setup(user({ avatarAssetId: 'as-old' }));
    await t.svc.updateProfile('u1', { name: 'Rina A.' });
    expect(t.uploads.verify).not.toHaveBeenCalled();
    expect(t.uploads.release).not.toHaveBeenCalled();
    expect(t.repo.update).toHaveBeenCalledWith('u1', { name: 'Rina A.' }, t.tx);
  });

  it('respons berisi avatarUrl dari CDN; tanpa foto → null', async () => {
    const t = setup();
    expect((await t.svc.toResponse(user({ avatarAssetId: 'as-1' }))).avatarUrl).toBe(
      'https://res.cloudinary.com/demo/image/upload/w_256/antarin/users/a1',
    );
    expect((await t.svc.toResponse(user())).avatarUrl).toBeNull();
    expect(t.prisma.partnerApplication.findUnique).not.toHaveBeenCalled();
  });
});
