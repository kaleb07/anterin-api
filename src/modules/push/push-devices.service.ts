import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, PushDevice, PushPlatform } from '@/infrastructure/prisma/generated/client';
import { MAX_DEVICES_PER_USER } from './push.types';

export interface DeviceResponse {
  id: string;
  /** Token tersamar — token penuh tidak pernah dikembalikan. */
  token: string;
  platform: PushPlatform;
  userAgent: string | null;
  lastSeenAt: Date;
  createdAt: Date;
}

/** Perangkat penerima push milik satu user (token FCM). */
@Injectable()
export class PushDevicesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Daftarkan/segarkan token. Token yang sama berpindah ke user yang login (upsert by token),
   * lalu perangkat aktif tertua di luar batas dicabut.
   */
  async register(
    userId: string,
    input: { token: string; platform?: PushPlatform; userAgent?: string | null },
    now: Date = new Date(),
  ): Promise<DeviceResponse> {
    const platform = input.platform ?? 'WEB';
    const userAgent = input.userAgent?.slice(0, 300) ?? null;
    const device = await this.prisma.pushDevice.upsert({
      where: { token: input.token },
      update: { userId, platform, userAgent, revokedAt: null, lastSeenAt: now },
      create: { userId, token: input.token, platform, userAgent, lastSeenAt: now },
    });
    await this.enforceLimit(userId, now);
    return toResponse(device);
  }

  /** Perangkat aktif tertua di luar MAX_DEVICES_PER_USER dicabut (yang terlama). */
  private async enforceLimit(userId: string, now: Date): Promise<void> {
    const active = await this.prisma.pushDevice.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true },
    });
    if (active.length <= MAX_DEVICES_PER_USER) return;
    const excess = active.slice(MAX_DEVICES_PER_USER).map((d) => d.id);
    await this.prisma.pushDevice.updateMany({
      where: { id: { in: excess } },
      data: { revokedAt: now },
    });
  }

  async list(userId: string): Promise<DeviceResponse[]> {
    const rows = await this.prisma.pushDevice.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
    });
    return rows.map(toResponse);
  }

  /** Cabut satu token milik user (saat keluar dari perangkat ini). Idempoten. */
  async remove(userId: string, token: string, now: Date = new Date()): Promise<void> {
    await this.prisma.pushDevice.updateMany({
      where: { userId, token, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  /** Cabut perangkat milik user berdasarkan id (daftar perangkat hanya memuat token tersamar). */
  async removeById(userId: string, id: string, now: Date = new Date()): Promise<void> {
    await this.prisma.pushDevice.updateMany({
      where: { id, userId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  /** Cabut semua perangkat user (keluar dari semua perangkat). */
  async revokeAllForUser(userId: string, now: Date = new Date()): Promise<void> {
    await this.prisma.pushDevice.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  /** Token aktif untuk kumpulan user (dipakai PushService saat kirim). */
  async activeTokens(userIds: string[]): Promise<string[]> {
    if (!userIds.length) return [];
    const rows = await this.prisma.pushDevice.findMany({
      where: { userId: { in: userIds }, revokedAt: null },
      select: { token: true },
    });
    return rows.map((r) => r.token);
  }

  /** Cabut token yang ditolak FCM (UNREGISTERED/INVALID_ARGUMENT). */
  async revokeTokens(tokens: string[], now: Date = new Date()): Promise<void> {
    if (!tokens.length) return;
    await this.prisma.pushDevice.updateMany({
      where: { token: { in: tokens }, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  /** Hapus permanen semua perangkat user (dipakai saat akun dihapus — registry purge). */
  async purge(userId: string, tx: Prisma.TransactionClient): Promise<void> {
    await tx.pushDevice.deleteMany({ where: { userId } });
  }
}

function toResponse(d: PushDevice): DeviceResponse {
  return {
    id: d.id,
    token: maskToken(d.token),
    platform: d.platform,
    userAgent: d.userAgent,
    lastSeenAt: d.lastSeenAt,
    createdAt: d.createdAt,
  };
}

/** Token hanya ditampilkan 6 karakter terakhir. */
export function maskToken(token: string): string {
  return token.length <= 6 ? '••••••' : `••••${token.slice(-6)}`;
}
