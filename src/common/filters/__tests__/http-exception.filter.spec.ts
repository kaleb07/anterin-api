import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
  RequestTimeoutException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { AppException } from '@/common/exceptions/app.exception';
import { toErrorResponse } from '../http-exception.filter';

function prismaError(code: string) {
  return Object.assign(
    new Error('Invalid `prisma.user.create()` ... constraint "users_email_key"'),
    {
      name: 'PrismaClientKnownRequestError',
      code,
      meta: { target: ['email'] },
    },
  );
}

describe('toErrorResponse', () => {
  it('AppException → kode, pesan & details miliknya', () => {
    const r = toErrorResponse(
      new AppException('EMAIL_UNVERIFIED', 'Email belum diverifikasi.', HttpStatus.FORBIDDEN, {
        email: 's***@contoh.id',
      }),
    );
    expect(r).toEqual({
      status: 403,
      body: {
        code: 'EMAIL_UNVERIFIED',
        message: 'Email belum diverifikasi.',
        details: { email: 's***@contoh.id' },
      },
    });
  });

  it('AppException tanpa details → details null', () => {
    expect(toErrorResponse(new AppException('X', 'y')).body.details).toBeNull();
  });

  it.each([
    [new NotFoundException('Cannot GET /x'), 404, 'NOT_FOUND'],
    [new BadRequestException('internal detail'), 400, 'BAD_REQUEST'],
    [new ThrottlerException(), 429, 'TOO_MANY_REQUESTS'],
    [new RequestTimeoutException(), 408, 'REQUEST_TIMEOUT'],
  ])('HttpException bawaan → kode default per status', (ex, status, code) => {
    const r = toErrorResponse(ex);
    expect(r.status).toBe(status);
    expect(r.body.code).toBe(code);
    expect(r.body.details).toBeNull();
    // Pesan bawaan (bahasa Inggris/internal) tidak diteruskan
    expect(r.body.message).not.toMatch(/Cannot GET|internal detail|ThrottlerException/);
  });

  it.each([
    ['P2002', 409, 'CONFLICT'],
    ['P2025', 404, 'NOT_FOUND'],
    ['P2034', 409, 'CONFLICT'],
  ])('error Prisma %s → %i', (code, status, errCode) => {
    const r = toErrorResponse(prismaError(code));
    expect(r.status).toBe(status);
    expect(r.body.code).toBe(errCode);
    expect(JSON.stringify(r.body)).not.toMatch(/prisma|constraint|users_email_key/i);
  });

  it('error Prisma tak dikenal → 500', () => {
    expect(toErrorResponse(prismaError('P1001')).status).toBe(500);
  });

  it('error express/body-parser yang expose → status-nya', () => {
    const err = Object.assign(new Error('request entity too large'), { status: 413, expose: true });
    expect(toErrorResponse(err)).toEqual({
      status: 413,
      body: { code: 'PAYLOAD_TOO_LARGE', message: expect.any(String), details: null },
    });
  });

  it('error tak terduga → 500 tanpa membocorkan pesan/stack', () => {
    const r = toErrorResponse(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=xyz'));
    expect(r.status).toBe(500);
    expect(r.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(r.body)).not.toMatch(/ECONNREFUSED|password|10\.0\.0\.5/);
  });
});
