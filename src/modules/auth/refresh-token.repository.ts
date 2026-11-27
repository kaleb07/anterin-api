import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, RefreshToken, User } from '@/infrastructure/prisma/generated/client';

type Tx = Prisma.TransactionClient;

@Injectable()
export class RefreshTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(
    data: {
      userId: string;
      sessionId: string;
      tokenHash: string;
      device?: string;
      ip?: string;
      expiresAt: Date;
    },
    tx: Tx = this.prisma,
  ): Promise<RefreshToken> {
    return tx.refreshToken.create({ data });
  }

  findByHash(tokenHash: string): Promise<(RefreshToken & { user: User }) | null> {
    return this.prisma.refreshToken.findUnique({ where: { tokenHash }, include: { user: true } });
  }

  /** Rotasi atomik: hanya berhasil bila token lama masih aktif (cegah dua refresh paralel). */
  async markRotated(id: string, replacedById: string, tx: Tx): Promise<boolean> {
    const r = await tx.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(), replacedById },
    });
    return r.count === 1;
  }

  /** Session (perangkat) yang masih punya token aktif. */
  async activeSessionIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { sessionId: true },
      distinct: ['sessionId'],
    });
    return rows.map((r) => r.sessionId);
  }

  async revokeSessions(sessionIds: string[], tx: Tx = this.prisma): Promise<void> {
    if (!sessionIds.length) return;
    await tx.refreshToken.updateMany({
      where: { sessionId: { in: sessionIds }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
