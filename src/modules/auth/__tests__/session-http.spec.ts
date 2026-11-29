import type { Response } from 'express';
import { REFRESH_COOKIE, REFRESH_COOKIE_PATH } from '../auth.constants';
import type { SessionResult } from '../auth.service';
import { clearRefreshCookie, refreshCookieOptions, setRefreshCookie } from '../session-http';

function fakeResponse() {
  return { cookie: jest.fn(), clearCookie: jest.fn() } as unknown as Response & {
    cookie: jest.Mock;
    clearCookie: jest.Mock;
  };
}

describe('cookie refresh token', () => {
  it('lax (default): httpOnly, Secure, path /api/v1/auth, tanpa Partitioned', () => {
    expect(refreshCookieOptions('lax')).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: REFRESH_COOKIE_PATH,
    });
  });

  it('none (FE beda situs): SameSite=None + Partitioned, tetap httpOnly & Secure', () => {
    expect(refreshCookieOptions('none')).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: REFRESH_COOKIE_PATH,
      partitioned: true,
    });
  });

  it('set & clear memakai atribut yang sama (agar browser benar-benar menghapus cookie)', () => {
    const res = fakeResponse();
    const expires = new Date('2026-12-31T00:00:00Z');
    setRefreshCookie(
      res,
      { refreshToken: 'tok', refreshExpiresAt: expires } as SessionResult,
      'none',
    );
    clearRefreshCookie(res, 'none');

    expect(res.cookie).toHaveBeenCalledWith(REFRESH_COOKIE, 'tok', {
      ...refreshCookieOptions('none'),
      expires,
    });
    expect(res.clearCookie).toHaveBeenCalledWith(REFRESH_COOKIE, refreshCookieOptions('none'));
  });
});
