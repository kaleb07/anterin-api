import { randomBytes } from 'node:crypto';
import type { Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import type { MailCapture } from './mail-capture';

export const TEST_PASSWORD = 'Rahasia123';

export function uniqueEmail(prefix: string): string {
  return `e2e-${prefix}-${randomBytes(4).toString('hex')}@test.antarin.dev`;
}

/** Ambil nilai cookie refresh_token dari Set-Cookie (cookie Secure tidak dikirim ulang supertest via http). */
export function cookieFrom(res: Response): string {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  const raw = header?.find((c) => c.startsWith('refresh_token='));
  if (!raw) throw new Error('Set-Cookie refresh_token tidak ada');
  return raw.split(';')[0].slice('refresh_token='.length);
}

let phoneSeq = 0;

/** Daftar + verifikasi pelanggan baru; mengembalikan respons login (access token + cookie). */
export async function registerAndVerify(
  http: () => TestAgent,
  mail: MailCapture,
  prefix: string,
): Promise<{ email: string; login: Response }> {
  const email = uniqueEmail(prefix);
  phoneSeq += 1;
  await http()
    .post('/api/v1/auth/register')
    .send({
      name: 'Pengguna Uji',
      email,
      phone: `0812${String(30000000 + phoneSeq)}`,
      password: TEST_PASSWORD,
      acceptTerms: true,
    })
    .expect(201);
  const code = await mail.otpFor(email, 'auth.verify_email');
  const login = await http().post('/api/v1/auth/otp/verify').send({ email, code }).expect(200);
  return { email, login };
}
