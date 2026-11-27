import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { BankAccount, Prisma } from '@/infrastructure/prisma/generated/client';
import type { BankCode } from '@/infrastructure/prisma/generated/enums';

type Tx = Prisma.TransactionClient;

/** Semua query di-scope `userId` (anti-IDOR). */
@Injectable()
export class BankAccountsRepository {
  constructor(private readonly prisma: PrismaService) {}

  list(userId: string): Promise<BankAccount[]> {
    return this.prisma.bankAccount.findMany({
      where: { userId },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
    });
  }

  findOne(userId: string, id: string, tx: Tx = this.prisma): Promise<BankAccount | null> {
    return tx.bankAccount.findFirst({ where: { id, userId } });
  }

  count(userId: string, tx: Tx): Promise<number> {
    return tx.bankAccount.count({ where: { userId } });
  }

  create(
    data: {
      userId: string;
      bank: BankCode;
      accountNumberEnc: string;
      accountNumberHash: string;
      accountNumberLast4: string;
      holderName: string;
      isPrimary: boolean;
    },
    tx: Tx,
  ): Promise<BankAccount> {
    return tx.bankAccount.create({ data });
  }

  async setPrimary(userId: string, id: string, tx: Tx): Promise<void> {
    await tx.bankAccount.updateMany({
      where: { userId, isPrimary: true },
      data: { isPrimary: false },
    });
    await tx.bankAccount.updateMany({ where: { id, userId }, data: { isPrimary: true } });
  }

  async unsetPrimary(userId: string, tx: Tx): Promise<void> {
    await tx.bankAccount.updateMany({
      where: { userId, isPrimary: true },
      data: { isPrimary: false },
    });
  }

  async delete(userId: string, id: string, tx: Tx): Promise<void> {
    await tx.bankAccount.deleteMany({ where: { id, userId } });
  }

  async promoteLatest(userId: string, tx: Tx): Promise<void> {
    const latest = await tx.bankAccount.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (latest) await this.setPrimary(userId, latest.id, tx);
  }

  async deleteAllForUser(userId: string, tx: Tx): Promise<void> {
    await tx.bankAccount.deleteMany({ where: { userId } });
  }
}
