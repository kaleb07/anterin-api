import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import type { Options as PinoHttpOptions } from 'pino-http';
import { resolveRequestId } from '@/common/utils/request-id';
import type { AppConfig } from './app.config';

export const REDACTED = '[REDACTED]';

/**
 * Nama field yang tidak boleh pernah muncul di log, di level mana pun (sampai kedalaman 4).
 * Termasuk: sandi, OTP/PIN, token, header auth/cookie, nomor rekening.
 */
export const SENSITIVE_KEYS = [
  'password',
  'newPassword',
  'oldPassword',
  'currentPassword',
  'passwordHash',
  'otp',
  'otpCode',
  'otpHash',
  'pin',
  'pinHash',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'tokenHash',
  'authorization',
  'cookie',
  'set-cookie',
  'secret',
  'apiKey',
  'api_key',
  'api-key', // header Brevo
  'apiSecret',
  'api_secret',
  'signature', // signature upload Cloudinary
  'webhookSecret',
  'accountNumber',
  'bankAccountNumber',
] as const;

/** Query param yang di-mask dari URL yang dicatat (mis. link lacak bertoken). */
const SENSITIVE_QUERY = /([?&](?:token|otp|pin|code|key|signature|x-amz-signature)=)[^&#]*/gi;

export function maskUrl(url: string | undefined): string | undefined {
  return url?.replace(SENSITIVE_QUERY, `$1${REDACTED}`);
}

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** Path fast-redact: `key`, `*.key`, `*.*.key`, `*.*.*.key` untuk tiap key sensitif. */
export function buildRedactPaths(): string[] {
  const paths = new Set<string>([
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
  ]);
  for (const key of SENSITIVE_KEYS) {
    const isIdent = IDENT.test(key);
    const seg = isIdent ? `.${key}` : `["${key}"]`;
    if (isIdent) paths.add(key);
    paths.add(`*${seg}`);
    paths.add(`*.*${seg}`);
    paths.add(`*.*.*${seg}`);
  }
  return [...paths];
}

type ReqWithId = IncomingMessage & { id?: string | number; originalUrl?: string };

export function buildPinoHttpOptions(
  cfg: Pick<AppConfig, 'logLevel' | 'nodeEnv'>,
): PinoHttpOptions {
  // pino-pretty hanya devDependency: di image produksi (atau dev tanpa paket itu) jatuh ke JSON.
  const pretty = cfg.nodeEnv === 'development' && hasPinoPretty();
  return {
    level: cfg.logLevel,
    genReqId: (req: IncomingMessage, res: ServerResponse) => resolveRequestId(req, res),
    redact: { paths: buildRedactPaths(), censor: REDACTED },
    // Hanya field yang dibutuhkan; header & body tidak pernah dicatat apa adanya.
    serializers: {
      req: (req: ReqWithId) => ({
        id: req.id,
        method: req.method,
        url: maskUrl(req.originalUrl ?? req.url),
        userAgent: req.headers?.['user-agent'],
      }),
      res: (res: ServerResponse) => ({ statusCode: res.statusCode }),
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    autoLogging: { ignore: (req) => (req.url ?? '').startsWith('/health') },
    quietReqLogger: true,
    ...(pretty
      ? {
          transport: {
            target: 'pino-pretty',
            options: { singleLine: true, translateTime: 'SYS:HH:MM:ss.l' },
          },
        }
      : {}),
  };
}

function hasPinoPretty(): boolean {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

export function buildLoggerParams(cfg: AppConfig): Params {
  return { pinoHttp: buildPinoHttpOptions(cfg) };
}
