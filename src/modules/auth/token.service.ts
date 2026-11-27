import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import type { AccessTokenVerifier } from '@/common/guards/access-token-verifier';
import type { AuthUser } from '@/common/types/auth-user';
import { hmacSha256, randomToken } from '@/common/utils/crypto';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { User } from '@/infrastructure/prisma/generated/client';
import type { UserRole } from '@/infrastructure/prisma/generated/enums';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { RefreshTokenRepository } from './refresh-token.repository';

export const JWT_ISSUER = 'antarin-api';
export const JWT_AUDIENCE = 'antarin-app';

export interface SessionMeta {
  device?: string;
  ip?: string;
}

export interface IssuedTokens {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  sessionId: string;
}

interface AccessClaims {
  sub: string;
  role: UserRole;
  sid: string;
}

/**
 * - Access token: JWT HS256 15 menit, klaim { sub, role, sid }.
 * - Refresh token: string acak 256-bit, hanya HMAC-nya di DB, dirotasi setiap dipakai.
 * - Pemakaian ulang refresh token lama (reuse) → SEMUA sesi user dicabut.
 * - Sesi yang dicabut juga mematikan access token-nya seketika (daftar `sid` di Redis
 *   selama umur access token), tanpa menunggu 15 menit.
 */
@Injectable()
export class TokenService implements AccessTokenVerifier {
  constructor(
    private readonly jwt: JwtService,
    private readonly repo: RefreshTokenRepository,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(authConfig.KEY) private readonly cfg: AuthConfig,
  ) {}

  /** Login baru = session baru. */
  async createSession(user: Pick<User, 'id' | 'role'>, meta: SessionMeta): Promise<IssuedTokens> {
    const sessionId = randomUUID();
    const refresh = await this.newRefreshToken(user.id, sessionId, meta);
    return { ...(await this.signAccess(user, sessionId)), ...refresh, sessionId };
  }

  /** `POST /auth/refresh`: tukar refresh token dengan pasangan baru (session sama). */
  async rotate(refreshToken: string, meta: SessionMeta): Promise<IssuedTokens & { user: User }> {
    const row = await this.repo.findByHash(this.hashRefresh(refreshToken));
    if (!row) throw this.invalidRefresh();

    if (row.revokedAt) {
      if (row.replacedById) await this.reuseDetected(row.userId);
      throw this.invalidRefresh();
    }
    if (row.expiresAt.getTime() <= Date.now()) throw this.invalidRefresh();
    if (row.user.status !== 'ACTIVE') {
      await this.revokeSessions([row.sessionId]);
      throw this.invalidRefresh();
    }

    const newToken = randomToken();
    const expiresAt = this.refreshExpiry();
    const rotated = await this.prisma
      .$transaction(async (tx) => {
        const created = await this.repo.create(
          {
            userId: row.userId,
            sessionId: row.sessionId,
            tokenHash: this.hashRefresh(newToken),
            device: meta.device,
            ip: meta.ip,
            expiresAt,
          },
          tx,
        );
        // Dua refresh paralel dengan token yang sama: yang kalah dianggap reuse.
        if (!(await this.repo.markRotated(row.id, created.id, tx))) throw new ReuseRace();
        return true;
      })
      .catch(async (err: unknown) => {
        if (err instanceof ReuseRace) {
          await this.reuseDetected(row.userId);
          return false;
        }
        throw err;
      });
    if (!rotated) throw this.invalidRefresh();

    return {
      ...(await this.signAccess(row.user, row.sessionId)),
      refreshToken: newToken,
      refreshExpiresAt: expiresAt,
      sessionId: row.sessionId,
      user: row.user,
    };
  }

  /** Logout satu perangkat berdasarkan refresh token (cookie). Diam bila token tidak dikenal. */
  async revokeByRefreshToken(refreshToken: string): Promise<void> {
    const row = await this.repo.findByHash(this.hashRefresh(refreshToken));
    if (row) await this.revokeSessions([row.sessionId]);
  }

  /** Cabut semua sesi user, kecuali `exceptSessionId` (perangkat yang sedang dipakai). */
  async revokeAllSessions(userId: string, exceptSessionId?: string): Promise<void> {
    const ids = (await this.repo.activeSessionIds(userId)).filter((id) => id !== exceptSessionId);
    await this.revokeSessions(ids);
  }

  async revokeSessions(sessionIds: string[]): Promise<void> {
    if (!sessionIds.length) return;
    await this.repo.revokeSessions(sessionIds);
    const ttl = this.cfg.accessTtlSec + 60;
    const pipeline = this.redis.pipeline();
    for (const sid of sessionIds) pipeline.set(this.revokedKey(sid), '1', 'EX', ttl);
    await pipeline.exec();
  }

  /** AccessTokenVerifier untuk JwtAuthGuard. */
  async verify(token: string): Promise<AuthUser | null> {
    let claims: AccessClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessClaims>(token, {
        secret: this.cfg.accessSecret,
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
    } catch {
      return null;
    }
    if (!claims.sub || !claims.sid || !claims.role) return null;
    if (await this.redis.exists(this.revokedKey(claims.sid))) return null;
    return { id: claims.sub, role: claims.role, sessionId: claims.sid };
  }

  refreshTtlMs(): number {
    return this.cfg.refreshTtlDays * 24 * 60 * 60 * 1000;
  }

  private async signAccess(
    user: Pick<User, 'id' | 'role'>,
    sessionId: string,
  ): Promise<{ accessToken: string; expiresIn: number }> {
    const claims: AccessClaims = { sub: user.id, role: user.role, sid: sessionId };
    const accessToken = await this.jwt.signAsync(claims, {
      secret: this.cfg.accessSecret,
      algorithm: 'HS256',
      expiresIn: this.cfg.accessTtlSec,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    return { accessToken, expiresIn: this.cfg.accessTtlSec };
  }

  private async newRefreshToken(
    userId: string,
    sessionId: string,
    meta: SessionMeta,
  ): Promise<{ refreshToken: string; refreshExpiresAt: Date }> {
    const refreshToken = randomToken();
    const refreshExpiresAt = this.refreshExpiry();
    await this.repo.create({
      userId,
      sessionId,
      tokenHash: this.hashRefresh(refreshToken),
      device: meta.device,
      ip: meta.ip,
      expiresAt: refreshExpiresAt,
    });
    return { refreshToken, refreshExpiresAt };
  }

  private async reuseDetected(userId: string): Promise<void> {
    await this.revokeAllSessions(userId);
    throw new AppException(
      ErrorCode.REFRESH_REUSED,
      'Sesi tidak valid. Demi keamanan, semua perangkat dikeluarkan. Silakan masuk kembali.',
      HttpStatus.UNAUTHORIZED,
    );
  }

  private invalidRefresh(): AppException {
    return new AppException(
      ErrorCode.REFRESH_INVALID,
      'Sesi berakhir, silakan masuk kembali.',
      HttpStatus.UNAUTHORIZED,
    );
  }

  private refreshExpiry(): Date {
    return new Date(Date.now() + this.refreshTtlMs());
  }

  private hashRefresh(token: string): string {
    return hmacSha256(this.cfg.refreshSecret, token);
  }

  private revokedKey(sessionId: string): string {
    return `auth:session-revoked:${sessionId}`;
  }
}

class ReuseRace extends Error {}
