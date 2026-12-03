import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, User } from '@/infrastructure/prisma/generated/client';
import { UploadsService } from '@/modules/uploads/uploads.service';
import type { UpdateMeDto } from './dto/update-me.dto';
import { UserResponse } from './dto/user.response';
import { UsersRepository } from './users.repository';

/** Lebar foto profil dari CDN (px) – cukup untuk avatar besar di halaman profil (2×). */
const AVATAR_WIDTH = 256;
/** Lebar thumbnail foto profil untuk kartu & daftar (avatar 40–48px pada layar 2–3×). */
const AVATAR_THUMB_WIDTH = 128;

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    private readonly prisma: PrismaService,
    private readonly uploads: UploadsService,
  ) {}

  /** Profil publik + foto profil + status pendaftaran mitra (merchant/kurir) untuk redirect FE. */
  async toResponse(user: User): Promise<UserResponse> {
    const partner = user.role === 'MERCHANT' || user.role === 'COURIER';
    const [app, avatar] = await Promise.all([
      partner
        ? this.prisma.partnerApplication.findUnique({
            where: { userId: user.id },
            select: { status: true },
          })
        : null,
      user.avatarAssetId
        ? this.prisma.uploadedAsset.findUnique({
            where: { id: user.avatarAssetId },
            select: { publicId: true, version: true, format: true },
          })
        : null,
    ]);
    return UserResponse.from(
      user,
      partner ? (app?.status ?? null) : null,
      this.uploads.publicUrl(avatar, AVATAR_WIDTH),
    );
  }

  /**
   * Foto profil (thumbnail CDN) per user untuk ditampilkan ke pihak lain: kurir, warung, pelanggan,
   * admin. User tanpa foto atau akun dihapus tidak ada di map → FE memakai inisial nama.
   */
  async avatarUrls(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    if (!unique.length) return new Map();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: unique }, avatarAssetId: { not: null }, status: { not: 'DELETED' } },
      select: { id: true, avatar: { select: { publicId: true, version: true, format: true } } },
    });
    const map = new Map<string, string>();
    for (const r of rows) {
      const url = this.uploads.publicUrl(r.avatar, AVATAR_THUMB_WIDTH);
      if (url) map.set(r.id, url);
    }
    return map;
  }

  // ── Akses data user untuk modul lain (auth, dsb.) — repository tidak diekspor. ──
  findById(id: string, tx?: Prisma.TransactionClient): Promise<User | null> {
    return this.users.findById(id, tx);
  }

  findByEmail(email: string, tx?: Prisma.TransactionClient): Promise<User | null> {
    return this.users.findByEmail(email, tx);
  }

  emailExists(email: string, tx?: Prisma.TransactionClient): Promise<boolean> {
    return this.users.emailExists(email, tx);
  }

  create(data: Prisma.UserCreateInput, tx?: Prisma.TransactionClient): Promise<User> {
    return this.users.create(data, tx);
  }

  update(id: string, data: Prisma.UserUpdateInput, tx?: Prisma.TransactionClient): Promise<User> {
    return this.users.update(id, data, tx);
  }

  hardDelete(id: string, tx: Prisma.TransactionClient): Promise<void> {
    return this.users.hardDelete(id, tx);
  }

  lockForUpdate(id: string, tx: Prisma.TransactionClient): Promise<void> {
    return this.users.lockForUpdate(id, tx);
  }

  async getActive(id: string): Promise<User> {
    const user = await this.users.findById(id);
    if (!user || user.status === 'DELETED') throw new NotFoundException();
    return user;
  }

  /**
   * Ubah nama/HP/foto profil. Nama pemilik rekening mengikuti nama akun ("otomatis sama dengan
   * nama akun"), jadi rekening ikut diperbarui dalam transaksi yang sama. `avatarPublicId`:
   * string = pasang/ganti (aset AVATAR milik user sendiri, diverifikasi ke Cloudinary), null =
   * hapus; foto lama dilepas (dihapus dari Cloudinary lewat antrean) dalam transaksi yang sama.
   */
  async updateProfile(id: string, dto: UpdateMeDto): Promise<User> {
    const current = await this.getActive(id);
    const replaceAvatar = dto.avatarPublicId !== undefined;
    const image = dto.avatarPublicId
      ? await this.uploads.verify(id, 'AVATAR', dto.avatarPublicId)
      : null;
    return this.prisma.$transaction(async (tx) => {
      const attached = image
        ? await this.uploads.markAttached(image.asset, image.resource, tx)
        : null;
      const user = await this.users.update(
        id,
        {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.phone !== undefined && { phone: dto.phone }),
          ...(replaceAvatar && {
            avatar: attached ? { connect: { id: attached.id } } : { disconnect: true },
          }),
        },
        tx,
      );
      if (replaceAvatar && current.avatarAssetId && current.avatarAssetId !== attached?.id) {
        await this.uploads.release(current.avatarAssetId, tx);
      }
      if (dto.name !== undefined) {
        await tx.bankAccount.updateMany({ where: { userId: id }, data: { holderName: dto.name } });
      }
      return user;
    });
  }
}
