import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, User } from '@/infrastructure/prisma/generated/client';
import type { UpdateMeDto } from './dto/update-me.dto';
import { UserResponse } from './dto/user.response';
import { UsersRepository } from './users.repository';

@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    private readonly prisma: PrismaService,
  ) {}

  /** Profil publik + status pendaftaran mitra (merchant/kurir) untuk redirect FE. */
  async toResponse(user: User): Promise<UserResponse> {
    if (user.role !== 'MERCHANT' && user.role !== 'COURIER') return UserResponse.from(user);
    const app = await this.prisma.partnerApplication.findUnique({
      where: { userId: user.id },
      select: { status: true },
    });
    return UserResponse.from(user, app?.status ?? null);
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
   * Ubah nama/HP. Nama pemilik rekening mengikuti nama akun ("otomatis sama dengan nama akun"),
   * jadi rekening ikut diperbarui dalam transaksi yang sama.
   */
  async updateProfile(id: string, dto: UpdateMeDto): Promise<User> {
    await this.getActive(id);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.users.update(
        id,
        {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.phone !== undefined && { phone: dto.phone }),
        },
        tx,
      );
      if (dto.name !== undefined) {
        await tx.bankAccount.updateMany({ where: { userId: id }, data: { holderName: dto.name } });
      }
      return user;
    });
  }
}
