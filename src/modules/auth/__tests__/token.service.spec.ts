import { JwtService } from '@nestjs/jwt';
import type { Redis } from 'ioredis';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { RefreshToken, User } from '@/infrastructure/prisma/generated/client';
import type { RefreshTokenRepository } from '../refresh-token.repository';
import { TokenService } from '../token.service';
import { FakeRedis, testAuthConfig } from './fakes';

const user: User = {
  id: 'cuser000000000000000000001',
  role: 'CUSTOMER',
  status: 'ACTIVE',
  name: 'Sinta',
  email: 'sinta@contoh.id',
  phone: null,
  passwordHash: 'x',
  emailVerifiedAt: new Date(),
  passwordChangedAt: null,
  deletedAt: null,
  avatarAssetId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

class FakeRefreshRepo {
  rows: RefreshToken[] = [];
  users = new Map([[user.id, user]]);

  create(
    d: Omit<RefreshToken, 'id' | 'createdAt' | 'revokedAt' | 'replacedById' | 'device' | 'ip'> & {
      device?: string;
      ip?: string;
    },
  ) {
    const row: RefreshToken = {
      id: `rt${this.rows.length}`,
      createdAt: new Date(),
      revokedAt: null,
      replacedById: null,
      device: d.device ?? null,
      ip: d.ip ?? null,
      userId: d.userId,
      sessionId: d.sessionId,
      tokenHash: d.tokenHash,
      expiresAt: d.expiresAt,
    };
    this.rows.push(row);
    return Promise.resolve(row);
  }

  findByHash(h: string) {
    const r = this.rows.find((x) => x.tokenHash === h);
    return Promise.resolve(r ? { ...r, user: this.users.get(r.userId)! } : null);
  }

  markRotated(id: string, replacedById: string) {
    const r = this.rows.find((x) => x.id === id && !x.revokedAt);
    if (r) Object.assign(r, { revokedAt: new Date(), replacedById });
    return Promise.resolve(!!r);
  }

  activeSessionIds(userId: string) {
    return Promise.resolve([
      ...new Set(
        this.rows.filter((r) => r.userId === userId && !r.revokedAt).map((r) => r.sessionId),
      ),
    ]);
  }

  revokeSessions(ids: string[]) {
    for (const r of this.rows)
      if (ids.includes(r.sessionId) && !r.revokedAt) r.revokedAt = new Date();
    return Promise.resolve();
  }
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppException) return e.code;
    throw e;
  }
  throw new Error('seharusnya gagal');
}

describe('TokenService', () => {
  let repo: FakeRefreshRepo;
  let redis: FakeRedis;
  let tokens: TokenService;

  beforeEach(() => {
    repo = new FakeRefreshRepo();
    redis = new FakeRedis();
    const prisma = { $transaction: (fn: (tx: unknown) => unknown) => Promise.resolve(fn({})) };
    tokens = new TokenService(
      new JwtService({}),
      repo as unknown as RefreshTokenRepository,
      prisma as unknown as PrismaService,
      redis as unknown as Redis,
      testAuthConfig,
    );
  });

  it('access token valid berisi id, role, sessionId; refresh token hanya disimpan sebagai hash', async () => {
    const s = await tokens.createSession(user, { device: 'jest' });
    await expect(tokens.verify(s.accessToken)).resolves.toEqual({
      id: user.id,
      role: 'CUSTOMER',
      sessionId: s.sessionId,
    });
    expect(repo.rows[0].tokenHash).not.toBe(s.refreshToken);
    expect(s.expiresIn).toBe(900);
  });

  it('menolak token dengan secret lain / rusak', async () => {
    const forged = await new JwtService({}).signAsync(
      { sub: user.id, role: 'ADMIN', sid: 'x' },
      {
        secret: 'secret-penyerang-yang-berbeda-sekali',
        issuer: 'antarin-api',
        audience: 'antarin-app',
      },
    );
    await expect(tokens.verify(forged)).resolves.toBeNull();
    await expect(tokens.verify('bukan.jwt.valid')).resolves.toBeNull();
  });

  it('rotasi: refresh token baru, sesi sama, token lama tidak berlaku', async () => {
    const s = await tokens.createSession(user, {});
    const r = await tokens.rotate(s.refreshToken, {});
    expect(r.refreshToken).not.toBe(s.refreshToken);
    expect(r.sessionId).toBe(s.sessionId);
    expect(r.user.id).toBe(user.id);
  });

  it('reuse token lama → REFRESH_REUSED dan SEMUA sesi dicabut (access token ikut mati)', async () => {
    const a = await tokens.createSession(user, {});
    const b = await tokens.createSession(user, {}); // perangkat lain
    const rotated = await tokens.rotate(a.refreshToken, {});

    expect(await codeOf(tokens.rotate(a.refreshToken, {}))).toBe('REFRESH_REUSED');
    // Token hasil rotasi & sesi perangkat lain ikut dicabut.
    expect(await codeOf(tokens.rotate(rotated.refreshToken, {}))).toBe('REFRESH_INVALID');
    expect(await codeOf(tokens.rotate(b.refreshToken, {}))).toBe('REFRESH_INVALID');
    await expect(tokens.verify(b.accessToken)).resolves.toBeNull();
    await expect(tokens.verify(rotated.accessToken)).resolves.toBeNull();
  });

  it('refresh token kedaluwarsa / tidak dikenal ditolak', async () => {
    const s = await tokens.createSession(user, {});
    repo.rows[0].expiresAt = new Date(Date.now() - 1000);
    expect(await codeOf(tokens.rotate(s.refreshToken, {}))).toBe('REFRESH_INVALID');
    expect(await codeOf(tokens.rotate('acak-tidak-dikenal', {}))).toBe('REFRESH_INVALID');
  });

  it('user ditangguhkan → refresh ditolak dan sesinya dicabut', async () => {
    const s = await tokens.createSession(user, {});
    repo.users.set(user.id, { ...user, status: 'SUSPENDED' });
    expect(await codeOf(tokens.rotate(s.refreshToken, {}))).toBe('REFRESH_INVALID');
    await expect(tokens.verify(s.accessToken)).resolves.toBeNull();
  });

  it('revokeAllSessions(except) — perangkat ini tetap masuk (layar 12)', async () => {
    const here = await tokens.createSession(user, {});
    const other = await tokens.createSession(user, {});
    await tokens.revokeAllSessions(user.id, here.sessionId);
    await expect(tokens.verify(here.accessToken)).resolves.not.toBeNull();
    await expect(tokens.verify(other.accessToken)).resolves.toBeNull();
    await expect(tokens.rotate(here.refreshToken, {})).resolves.toBeDefined();
  });

  it('logout dengan refresh token mencabut sesi tersebut saja', async () => {
    const a = await tokens.createSession(user, {});
    const b = await tokens.createSession(user, {});
    await tokens.revokeByRefreshToken(a.refreshToken);
    await expect(tokens.verify(a.accessToken)).resolves.toBeNull();
    await expect(tokens.verify(b.accessToken)).resolves.not.toBeNull();
  });
});
