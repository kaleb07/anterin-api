import type { ExecutionContext } from '@nestjs/common';
import { AppException } from '@/common/exceptions/app.exception';
import type { AppConfig } from '@/config/app.config';
import { TrustedOriginGuard } from '../trusted-origin.guard';

function contextWithOrigin(origin?: string): ExecutionContext {
  const req = { headers: origin === undefined ? {} : { origin } };
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

describe('TrustedOriginGuard', () => {
  const guard = new TrustedOriginGuard({
    corsOrigins: ['http://localhost:5173', 'https://app.antarin.id'],
  } as AppConfig);

  it('mengizinkan origin yang ada di CORS_ORIGINS', () => {
    expect(guard.canActivate(contextWithOrigin('http://localhost:5173'))).toBe(true);
    expect(guard.canActivate(contextWithOrigin('https://app.antarin.id'))).toBe(true);
  });

  it('mengizinkan request tanpa Origin (mobile, server-to-server)', () => {
    expect(guard.canActivate(contextWithOrigin())).toBe(true);
  });

  it('menolak origin lain dengan 403 FORBIDDEN (cegah CSRF saat SameSite=None)', () => {
    let err: unknown;
    try {
      guard.canActivate(contextWithOrigin('https://situs-jahat.example'));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).getStatus()).toBe(403);
    expect((err as AppException).getResponse()).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('pencocokan persis: subdomain / port lain tidak ikut diizinkan', () => {
    expect(() => guard.canActivate(contextWithOrigin('http://localhost:4000'))).toThrow(
      AppException,
    );
    expect(() => guard.canActivate(contextWithOrigin('https://evil.app.antarin.id'))).toThrow(
      AppException,
    );
  });
});
