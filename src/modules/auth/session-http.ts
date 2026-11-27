import type { Request, Response } from 'express';
import { REFRESH_COOKIE, REFRESH_COOKIE_PATH } from './auth.constants';
import type { AuthTokensResponse } from './dto/auth.response';
import type { SessionResult } from './auth.service';
import type { SessionMeta } from './token.service';

/** Info perangkat untuk daftar sesi (dipotong, tanpa data sensitif). */
export function sessionMeta(req: Request): SessionMeta & { ip: string } {
  return {
    device: req.headers['user-agent']?.slice(0, 200),
    ip: req.ip ?? 'unknown',
  };
}

export function readRefreshCookie(req: Request): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Cookie httpOnly + Secure + SameSite=Lax, hanya dikirim ke /api/v1/auth. */
export function setRefreshCookie(res: Response, session: SessionResult): void {
  res.cookie(REFRESH_COOKIE, session.refreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    expires: session.refreshExpiresAt,
  });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
  });
}

/** Body respons: access token + profil. Refresh token TIDAK pernah di body. */
export function toTokensResponse(session: SessionResult): AuthTokensResponse {
  return {
    accessToken: session.accessToken,
    tokenType: 'Bearer',
    expiresIn: session.expiresIn,
    user: session.user,
  };
}
