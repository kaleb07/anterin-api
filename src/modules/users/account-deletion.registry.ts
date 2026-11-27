import { Injectable } from '@nestjs/common';
import type { Prisma } from '@/infrastructure/prisma/generated/client';

/**
 * Titik temu `DELETE /me` dengan modul lain, tanpa modul users/auth bergantung ke mereka:
 * - **check**: alasan penolakan (mis. wallet "saldo > 0", orders "ada pesanan berjalan"), null = aman.
 * - **purge**: hapus data milik modul itu (mis. alamat, rekening) dalam transaksi penghapusan akun.
 * Modul mendaftar saat `onModuleInit`.
 */
export type AccountDeletionCheck = (userId: string) => Promise<string | null>;
export type AccountPurge = (userId: string, tx: Prisma.TransactionClient) => Promise<void>;

@Injectable()
export class AccountDeletionRegistry {
  private readonly checks = new Map<string, AccountDeletionCheck>();
  private readonly purges = new Map<string, AccountPurge>();

  registerCheck(name: string, check: AccountDeletionCheck): void {
    this.checks.set(name, check);
  }

  registerPurge(name: string, purge: AccountPurge): void {
    this.purges.set(name, purge);
  }

  async blockingReasons(userId: string): Promise<string[]> {
    const results = await Promise.all([...this.checks.values()].map((c) => c(userId)));
    return results.filter((r): r is string => r !== null);
  }

  async purge(userId: string, tx: Prisma.TransactionClient): Promise<void> {
    for (const purge of this.purges.values()) await purge(userId, tx);
  }
}
