import { createServer } from 'node:http';
import { Writable } from 'node:stream';
import pino from 'pino';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { REDACTED, buildPinoHttpOptions, maskUrl } from '../logger.config';

function captureStream() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { stream, output: () => lines.join('') };
}

const opts = buildPinoHttpOptions({ logLevel: 'info', nodeEnv: 'test' });

describe('logger – redaksi data sensitif', () => {
  const SECRETS = {
    password: 'Rahasia123!',
    otp: '482913',
    pin: '7741',
    refreshToken: 'rt_9f8e7d6c5b4a',
    accessToken: 'eyJhbGciOi.access.sig',
    authorization: 'Bearer eyJhbGciOi.header.sig',
    accountNumber: '1234567890123',
    tokenHash: 'hash_abcdef',
    brevoKey: 'xkeysib-brevo-secret',
    cldSignature: 'cld_sig_0123456789abcdef',
    cldSecret: 'cld_api_secret_value',
  };

  it('menyensor field sensitif di root dan bertingkat (sampai 4 level)', () => {
    const { stream, output } = captureStream();
    const logger = pino({ level: 'info', redact: opts.redact }, stream);

    logger.info(
      {
        password: SECRETS.password,
        user: { email: 'sinta@contoh.id', otp: SECRETS.otp, refreshToken: SECRETS.refreshToken },
        body: { bank: { accountNumber: SECRETS.accountNumber } },
        parcel: { receiver: { secure: { pin: SECRETS.pin } } },
        headers: { authorization: SECRETS.authorization },
        session: { accessToken: SECRETS.accessToken, tokenHash: SECRETS.tokenHash },
        brevo: { headers: { 'api-key': SECRETS.brevoKey } },
        upload: { signature: SECRETS.cldSignature, api_secret: SECRETS.cldSecret },
      },
      'tes redaksi',
    );

    const out = output();
    for (const value of Object.values(SECRETS)) expect(out).not.toContain(value);
    expect(out).toContain(REDACTED);
    // Field non-sensitif tetap tercatat
    expect(out).toContain('sinta@contoh.id');
  });

  it('log request HTTP tidak memuat Authorization, Cookie, maupun token di query', async () => {
    const { stream, output } = captureStream();
    const httpLogger = pinoHttp(opts, stream);
    const server = createServer((req, res) => {
      httpLogger(req, res);
      res.setHeader('Set-Cookie', 'refresh_token=rt_set_cookie_value; HttpOnly');
      res.end('ok');
    });

    await request(server)
      .get('/api/v1/track/abc?token=trk_SECRET_123&lang=id')
      .set('Authorization', SECRETS.authorization)
      .set('Cookie', `refresh_token=${SECRETS.refreshToken}`)
      .expect(200);
    await new Promise((r) => setImmediate(r));

    const out = output();
    expect(out).not.toContain(SECRETS.authorization);
    expect(out).not.toContain(SECRETS.refreshToken);
    expect(out).not.toContain('trk_SECRET_123');
    expect(out).not.toContain('rt_set_cookie_value');
    // URL tetap berguna untuk debugging
    expect(out).toContain(`/api/v1/track/abc?token=${REDACTED}&lang=id`);
    const line = JSON.parse(out.trim().split('\n').pop()!);
    expect(line.req.headers).toBeUndefined();
    expect(line.req.id).toEqual(expect.any(String));
  });
});

describe('maskUrl', () => {
  it.each([
    ['/a?token=x', `/a?token=${REDACTED}`],
    ['/a?x=1&otp=123456', `/a?x=1&otp=${REDACTED}`],
    ['/a?PIN=1234#f', `/a?PIN=${REDACTED}#f`],
    ['/a?page=2', '/a?page=2'],
  ])('%s → %s', (input, expected) => {
    expect(maskUrl(input)).toBe(expected);
  });
});
