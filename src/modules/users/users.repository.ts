import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, User } from '@/infrastructure/prisma/generated/client';

type Tx = Prisma.TransactionClient;

@Injectable()
export class UsersRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string, tx: Tx = this.prisma): Promise<User | null> {
    return tx.user.findUnique({ where: { id } });
  }

  findByEmail(email: string, tx: Tx = this.prisma): Promise<User | null> {
    return tx.user.findUnique({ where: { email: email.toLowerCase() } });
  }

  async emailExists(email: string, tx: Tx = this.prisma): Promise<boolean> {
    return (await tx.user.count({ where: { email: email.toLowerCase() } })) > 0;
  }

  create(data: Prisma.UserCreateInput, tx: Tx = this.prisma): Promise<User> {
    return tx.user.create({ data });
  }

  update(id: string, data: Prisma.UserUpdateInput, tx: Tx = this.prisma): Promise<User> {
    return tx.user.update({ where: { id }, data });
  }

  /** Hapus permanen (hanya draft pendaftaran yang ditinggal). Relasi ikut terhapus (cascade). */
  async hardDelete(id: string, tx: Tx): Promise<void> {
    await tx.user.delete({ where: { id } });
  }

  /** Kunci baris user (SELECT … FOR UPDATE) agar operasi "maks N" per user aman dari race. */
  async lockForUpdate(id: string, tx: Tx): Promise<void> {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`;
  }
}
