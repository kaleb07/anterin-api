import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { OtpCode, Prisma } from '@/infrastructure/prisma/generated/client';
import type { OtpPurpose } from '@/infrastructure/prisma/generated/enums';

type Tx = Prisma.TransactionClient;

@Injectable()
export class OtpRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Satu OTP aktif per user+tujuan: kode lama dinonaktifkan sebelum membuat yang baru. */
  async replaceActive(
    data: {
      userId: string;
      purpose: OtpPurpose;
      target: string;
      codeHash: string;
      expiresAt: Date;
    },
    tx: Tx = this.prisma,
  ): Promise<void> {
    await tx.otpCode.updateMany({
      where: { userId: data.userId, purpose: data.purpose, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    await tx.otpCode.create({ data });
  }

  findActive(userId: string, purpose: OtpPurpose): Promise<OtpCode | null> {
    return this.prisma.otpCode.findFirst({ where: { userId, purpose, consumedAt: null } });
  }

  /** Tandai terpakai secara atomik; false bila sudah dipakai paralel. */
  async consume(id: string): Promise<boolean> {
    const r = await this.prisma.otpCode.updateMany({
      where: { id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    return r.count === 1;
  }

  /** Tambah percobaan gagal (atomik, tidak melewati batas). Mengembalikan jumlah percobaan terbaru. */
  async incrementAttempts(id: string, max: number): Promise<number> {
    await this.prisma.otpCode.updateMany({
      where: { id, attempts: { lt: max } },
      data: { attempts: { increment: 1 } },
    });
    const row = await this.prisma.otpCode.findUnique({ where: { id }, select: { attempts: true } });
    return row?.attempts ?? max;
  }
}
