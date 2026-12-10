import type { Redis } from 'ioredis';
import { AppException } from '@/common/exceptions/app.exception';
import { createValidationPipe } from '@/common/pipes/validation.pipe';
import type { MailService } from '@/infrastructure/mail/mail.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { User } from '@/infrastructure/prisma/generated/client';
import type { AuditService } from '@/modules/audit/audit.service';
import { UserResponse } from '@/modules/users/dto/user.response';
import type { UsersService } from '@/modules/users/users.service';
import { AuthService } from '../auth.service';
import { RegisterDto } from '../dto/auth.dto';
import type { LoginAttemptsService } from '../login-attempts.service';
import type { OtpService } from '../otp.service';
import type { TokenService } from '../token.service';
import { FakeRedis, testAuthConfig } from './fakes';

const baseUser: User = {
  id: 'cuser000000000000000000001',
  role: 'CUSTOMER',
  status: 'ACTIVE',
  name: 'Sinta',
  email: 'sinta@contoh.id',
  phone: '+6281234567890',
  passwordHash: 'HASH(Rahasia123)',
  emailVerifiedAt: new Date(),
  passwordChangedAt: null,
  deletedAt: null,
  avatarAssetId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

async function err(p: Promise<unknown>): Promise<AppException> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppException) return e;
    throw e;
  }
  throw new Error('seharusnya gagal');
}

function setup(user: User | null) {
  const users = {
    findByEmail: jest.fn().mockResolvedValue(user),
    findById: jest.fn().mockResolvedValue(user),
    emailExists: jest.fn().mockResolvedValue(!!user),
    update: jest
      .fn()
      .mockImplementation((_id: string, d: Partial<User>) => Promise.resolve({ ...user!, ...d })),
    toResponse: jest.fn((u: User) => Promise.resolve(UserResponse.from(u))),
  };
  const passwords = {
    verify: jest.fn((hash: string, pw: string) => Promise.resolve(hash === `HASH(${pw})`)),
    verifyDummy: jest.fn().mockResolvedValue(false),
    hash: jest.fn((pw: string) => Promise.resolve(`HASH(${pw})`)),
  };
  const otp = {
    assertCanSend: jest.fn().mockResolvedValue(undefined),
    issue: jest.fn().mockResolvedValue('123456'),
    verify: jest.fn().mockResolvedValue({ target: user?.email }),
    findActive: jest.fn().mockResolvedValue(null),
  };
  const tokens = {
    createSession: jest.fn().mockResolvedValue({
      accessToken: 'at',
      expiresIn: 900,
      refreshToken: 'rt',
      refreshExpiresAt: new Date(),
      sessionId: 'sid',
    }),
    revokeAllSessions: jest.fn().mockResolvedValue(undefined),
  };
  const loginAttempts = {
    assertAllowed: jest.fn().mockResolvedValue(undefined),
    failed: jest.fn().mockRejectedValue(new AppException('INVALID_CREDENTIALS', 'x', 401)),
    succeeded: jest.fn().mockResolvedValue(undefined),
    unlock: jest.fn().mockResolvedValue(undefined),
  };
  const mail = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const redis = new FakeRedis();
  const svc = new AuthService(
    users as unknown as UsersService,
    passwords,
    otp as unknown as OtpService,
    tokens as unknown as TokenService,
    loginAttempts as unknown as LoginAttemptsService,
    mail as unknown as MailService,
    {} as PrismaService,
    audit as unknown as AuditService,
    redis as unknown as Redis,
    testAuthConfig,
  );
  return { svc, users, passwords, otp, tokens, loginAttempts, mail, audit, redis };
}

const meta = { ip: '1.1.1.1', device: 'jest' };

describe('AuthService.login', () => {
  it('sukses → sesi baru, tanpa passwordHash di respons', async () => {
    const { svc, loginAttempts } = setup(baseUser);
    const r = await svc.login(
      { email: baseUser.email, password: 'Rahasia123', role: 'CUSTOMER' },
      meta,
    );
    expect(r.accessToken).toBe('at');
    expect(JSON.stringify(r.user)).not.toContain('HASH');
    expect(loginAttempts.succeeded).toHaveBeenCalled();
  });

  it('email tak terdaftar → tetap verifikasi dummy (timing) & error sama dengan sandi salah', async () => {
    const { svc, passwords, loginAttempts } = setup(null);
    const e = await err(svc.login({ email: 'x@y.id', password: 'Apa123', role: 'CUSTOMER' }, meta));
    expect(e.code).toBe('INVALID_CREDENTIALS');
    expect(passwords.verifyDummy).toHaveBeenCalled();
    expect(loginAttempts.failed).toHaveBeenCalledWith('x@y.id');
  });

  it('akun DELETED diperlakukan seperti tidak terdaftar', async () => {
    const { svc, passwords } = setup({ ...baseUser, status: 'DELETED' });
    expect(
      (
        await err(
          svc.login({ email: baseUser.email, password: 'Rahasia123', role: 'CUSTOMER' }, meta),
        )
      ).code,
    ).toBe('INVALID_CREDENTIALS');
    expect(passwords.verify).not.toHaveBeenCalled();
  });

  it.each([
    [{ role: 'MERCHANT' as const }, 'CUSTOMER', 'ROLE_MISMATCH', 403],
    [{ status: 'UNVERIFIED' as const }, 'CUSTOMER', 'EMAIL_UNVERIFIED', 403],
    [{ status: 'SUSPENDED' as const }, 'CUSTOMER', 'ACCOUNT_SUSPENDED', 403],
  ])('%o login sebagai %s → %s', async (patch, role, code, status) => {
    const { svc, tokens } = setup({ ...baseUser, ...patch });
    const e = await err(
      svc.login({ email: baseUser.email, password: 'Rahasia123', role: role as 'CUSTOMER' }, meta),
    );
    expect(e.code).toBe(code);
    expect(e.getStatus()).toBe(status);
    expect(tokens.createSession).not.toHaveBeenCalled();
  });

  it('EMAIL_UNVERIFIED menyertakan email tersamar untuk layar 00a', async () => {
    const { svc } = setup({ ...baseUser, status: 'UNVERIFIED' });
    const e = await err(
      svc.login({ email: baseUser.email, password: 'Rahasia123', role: 'CUSTOMER' }, meta),
    );
    expect(e.details).toEqual({ email: 's•••a@contoh.id' });
  });
});

describe('AuthService – anti-enumerasi OTP', () => {
  it('forgot untuk email tak terdaftar → respons sama, tanpa email terkirim', async () => {
    const { svc, mail, otp } = setup(null);
    await expect(svc.forgotPassword({ email: 'tidak@ada.id' })).resolves.toEqual({
      email: 't•••k@ada.id',
      expiresInSec: 600,
      resendAfterSec: 45,
    });
    expect(otp.assertCanSend).toHaveBeenCalled(); // cooldown tetap berlaku
    expect(mail.enqueue).not.toHaveBeenCalled();
  });

  it('resend VERIFY_EMAIL untuk akun yang sudah aktif → tidak mengirim apa pun', async () => {
    const { svc, mail } = setup(baseUser);
    await svc.resendOtp({ email: baseUser.email, purpose: 'VERIFY_EMAIL' });
    expect(mail.enqueue).not.toHaveBeenCalled();
  });

  it('OTP dikirim prioritas tinggi; kode tidak ada di nilai kembalian', async () => {
    const { svc, mail } = setup({ ...baseUser, status: 'UNVERIFIED' });
    const r = await svc.resendOtp({ email: baseUser.email, purpose: 'VERIFY_EMAIL' });
    expect(JSON.stringify(r)).not.toContain('123456');
    expect(mail.enqueue).toHaveBeenCalledWith(
      'auth.verify_email',
      { email: baseUser.email, name: 'Sinta' },
      expect.objectContaining({ code: '123456' }),
      { priority: 'high' },
    );
  });
});

describe('AuthService – reset sandi', () => {
  it('verify-otp → resetToken sekali pakai → sandi baru, semua sesi dicabut, kunci login dibuka', async () => {
    const { svc, users, tokens, loginAttempts, redis } = setup(baseUser);
    const { resetToken } = await svc.verifyResetOtp({ email: baseUser.email, code: '123456' });
    expect([...redis.data.keys()][0]).not.toContain(resetToken); // token di-hash di key Redis

    await svc.resetPassword({ resetToken, newPassword: 'SandiBaru99' });
    expect(users.update).toHaveBeenCalledWith(
      baseUser.id,
      expect.objectContaining({ passwordHash: 'HASH(SandiBaru99)' }),
    );
    expect(tokens.revokeAllSessions).toHaveBeenCalledWith(baseUser.id);
    expect(loginAttempts.unlock).toHaveBeenCalledWith(baseUser.email);

    expect((await err(svc.resetPassword({ resetToken, newPassword: 'SandiLain99' }))).code).toBe(
      'RESET_TOKEN_INVALID',
    );
  });

  it('sandi baru sama dengan sandi lama ditolak (layar 00d)', async () => {
    const { svc } = setup(baseUser);
    const { resetToken } = await svc.verifyResetOtp({ email: baseUser.email, code: '123456' });
    expect((await err(svc.resetPassword({ resetToken, newPassword: 'Rahasia123' }))).code).toBe(
      'PASSWORD_REUSED',
    );
  });

  it('reset juga memverifikasi akun UNVERIFIED (kepemilikan email terbukti)', async () => {
    const { svc, users } = setup({ ...baseUser, status: 'UNVERIFIED', emailVerifiedAt: null });
    const { resetToken } = await svc.verifyResetOtp({ email: baseUser.email, code: '123456' });
    await svc.resetPassword({ resetToken, newPassword: 'SandiBaru99' });
    expect(users.update).toHaveBeenCalledWith(
      baseUser.id,
      expect.objectContaining({ status: 'ACTIVE' }),
    );
  });
});

describe('AuthService.adminIssueOtp – bypass OTP admin', () => {
  it('RESET_PASSWORD: buat kode baru, kembalikan ke admin, tanpa kirim email, tercatat audit', async () => {
    const { svc, otp, mail, audit } = setup(baseUser);
    const r = await svc.adminIssueOtp('admin1', baseUser, 'RESET_PASSWORD', false);
    expect(r).toMatchObject({ code: '123456', email: baseUser.email, sent: false });
    expect(otp.issue).toHaveBeenCalledWith(baseUser.id, 'RESET_PASSWORD', baseUser.email);
    expect(mail.enqueue).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin1',
        action: 'user.otp_issue',
        entityId: baseUser.id,
      }),
    );
    // Kode tidak boleh bocor ke audit log.
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('123456');
  });

  it('sendEmail true → kode juga dikirim ke email user (prioritas tinggi)', async () => {
    const { svc, mail } = setup({ ...baseUser, status: 'UNVERIFIED' });
    const r = await svc.adminIssueOtp(
      'admin1',
      { ...baseUser, status: 'UNVERIFIED' },
      'VERIFY_EMAIL',
      true,
    );
    expect(r.sent).toBe(true);
    expect(mail.enqueue).toHaveBeenCalledWith(
      'auth.verify_email',
      { email: baseUser.email, name: 'Sinta' },
      expect.objectContaining({ code: '123456' }),
      { priority: 'high' },
    );
  });

  it('VERIFY_EMAIL untuk akun yang sudah aktif → 409, kode tidak dibuat', async () => {
    const { svc, otp } = setup(baseUser);
    const e = await err(svc.adminIssueOtp('admin1', baseUser, 'VERIFY_EMAIL', false));
    expect(e.code).toBe('ALREADY_VERIFIED');
    expect(otp.issue).not.toHaveBeenCalled();
  });

  it('RESET_PASSWORD untuk akun SUSPENDED → 409, kode tidak dibuat', async () => {
    const suspended = { ...baseUser, status: 'SUSPENDED' as const };
    const { svc, otp } = setup(suspended);
    const e = await err(svc.adminIssueOtp('admin1', suspended, 'RESET_PASSWORD', false));
    expect(e.code).toBe('USER_ACTION_NOT_ALLOWED');
    expect(otp.issue).not.toHaveBeenCalled();
  });

  const pendingChange = {
    id: 'otp1',
    userId: baseUser.id,
    purpose: 'CHANGE_EMAIL' as const,
    target: 'baru@contoh.id',
    codeHash: 'h',
    attempts: 2,
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    createdAt: new Date(),
  };

  it('CHANGE_EMAIL: kode untuk email BARU dari permintaan user, email dikirim ke email baru', async () => {
    const { svc, otp, mail, users, audit } = setup(baseUser);
    otp.findActive.mockResolvedValue(pendingChange);
    users.emailExists.mockResolvedValue(false);
    const r = await svc.adminIssueOtp('admin1', baseUser, 'CHANGE_EMAIL', true);
    expect(r).toMatchObject({ code: '123456', email: 'baru@contoh.id', sent: true });
    expect(otp.issue).toHaveBeenCalledWith(baseUser.id, 'CHANGE_EMAIL', 'baru@contoh.id');
    expect(mail.enqueue).toHaveBeenCalledWith(
      'auth.change_email',
      { email: 'baru@contoh.id', name: 'Sinta' },
      expect.objectContaining({ code: '123456' }),
      { priority: 'high' },
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('123456');
  });

  it('CHANGE_EMAIL tanpa permintaan ganti email → 409 OTP_NOT_REQUESTED', async () => {
    const { svc, otp } = setup(baseUser);
    const e = await err(svc.adminIssueOtp('admin1', baseUser, 'CHANGE_EMAIL', false));
    expect(e.code).toBe('OTP_NOT_REQUESTED');
    expect(otp.issue).not.toHaveBeenCalled();
  });

  it('CHANGE_EMAIL ke email yang kini dipakai akun lain → 409 EMAIL_TAKEN', async () => {
    const { svc, otp, users } = setup(baseUser);
    otp.findActive.mockResolvedValue(pendingChange);
    users.emailExists.mockResolvedValue(true);
    const e = await err(svc.adminIssueOtp('admin1', baseUser, 'CHANGE_EMAIL', false));
    expect(e.code).toBe('EMAIL_TAKEN');
    expect(otp.issue).not.toHaveBeenCalled();
  });

  it('ringkasan: tiap tujuan + alasan diblokir + kode yang ditunggu (tanpa nilai kode)', async () => {
    const { svc, otp } = setup(baseUser);
    otp.findActive.mockImplementation((_id: string, p: string) =>
      Promise.resolve(p === 'CHANGE_EMAIL' ? pendingChange : null),
    );
    const r = await svc.adminOtpOverview(baseUser);
    expect(r.maxAttempts).toBe(5);
    expect(r.items.map((i) => [i.purpose, i.allowed, i.blockedCode])).toEqual([
      ['VERIFY_EMAIL', false, 'ALREADY_VERIFIED'],
      ['RESET_PASSWORD', true, null],
      ['CHANGE_EMAIL', true, null],
    ]);
    expect(r.items[2]).toMatchObject({
      target: 'baru@contoh.id',
      pending: { attempts: 2, expired: false, locked: false },
    });
    expect(JSON.stringify(r)).not.toContain('codeHash');
  });
});

describe('RegisterDto (validasi)', () => {
  const pipe = createValidationPipe();
  const meta = { type: 'body' as const, metatype: RegisterDto };
  const valid = {
    name: '  Sinta  ',
    email: ' Sinta@Contoh.ID ',
    phone: '0812-3456-7890',
    password: 'Rahasia123',
    acceptTerms: true,
  };

  it('normalisasi email, nama, nomor HP', async () => {
    const dto = (await pipe.transform(valid, meta)) as RegisterDto;
    expect(dto).toMatchObject({ name: 'Sinta', email: 'sinta@contoh.id', phone: '+6281234567890' });
  });

  it.each([
    ['password', 'pendek1', 'password'],
    ['password', 'hanyahuruf', 'password'],
    ['password', '12345678', 'password'],
    ['phone', '022 420 1234', 'phone'],
    ['acceptTerms', false, 'acceptTerms'],
    ['role', 'ADMIN', 'role'],
  ])('menolak %s=%p', async (key, value, field) => {
    try {
      await pipe.transform({ ...valid, [key]: value }, meta);
      throw new Error('seharusnya gagal');
    } catch (e) {
      expect(e).toBeInstanceOf(AppException);
      expect((e as AppException).details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field })]),
      );
    }
  });
});
