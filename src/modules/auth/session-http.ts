import type { CookieOptions, Request, Response } from 'express';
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

export type RefreshCookieSameSite = 'lax' | 'none';

/**
 * Atribut cookie refresh: httpOnly + Secure, hanya dikirim ke /api/v1/auth.
 * - `lax` (default): FE & API satu situs.
 * - `none`: FE di situs lain (mis. FE localhost → API Render). Ditambah `Partitioned` (CHIPS) agar
 *   tetap diterima browser yang memblokir cookie pihak ketiga tanpa partisi.
 */
export function refreshCookieOptions(sameSite: RefreshCookieSameSite): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite,
    path: REFRESH_COOKIE_PATH,
    ...(sameSite === 'none' ? { partitioned: true } : {}),
  };
}

export function setRefreshCookie(
  res: Response,
  session: SessionResult,
  sameSite: RefreshCookieSameSite,
): void {
  res.cookie(REFRESH_COOKIE, session.refreshToken, {
    ...refreshCookieOptions(sameSite),
    expires: session.refreshExpiresAt,
  });
}

export function clearRefreshCookie(res: Response, sameSite: RefreshCookieSameSite): void {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions(sameSite));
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
