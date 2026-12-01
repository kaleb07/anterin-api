import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { REQUEST_ID_HEADER } from '@/common/utils/request-id';
import { appConfig, type AppConfig } from '@/config/app.config';
import { RedisIoAdapter } from '@/infrastructure/realtime/redis-io.adapter';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import type { Redis } from 'ioredis';

export const API_PREFIX = 'api/v1';

/**
 * Konfigurasi HTTP yang dipakai bersama oleh `main.ts` dan test e2e,
 * sehingga e2e menguji setup yang sama persis dengan produksi.
 */
export function configureApp(app: NestExpressApplication): AppConfig {
  const cfg = app.get<AppConfig>(appConfig.KEY);

  app.set('trust proxy', cfg.trustProxy);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '100kb' });
  app.useBodyParser('urlencoded', { limit: '100kb', extended: false });

  app.enableCors({
    origin: (origin, cb) => {
      // Tanpa Origin (curl, server-to-server, health check) → izinkan; selain itu harus di whitelist.
      cb(null, !origin || cfg.corsOrigins.includes(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', REQUEST_ID_HEADER],
    // Content-Disposition: nama file unduhan CSV ledger admin bisa dibaca FE.
    exposedHeaders: [REQUEST_ID_HEADER, 'Content-Disposition'],
    maxAge: 600,
  });

  app.setGlobalPrefix(API_PREFIX, { exclude: ['health'] });
  // Socket.IO `/tracking` lewat Redis adapter (multi-instance), CORS sama dengan HTTP.
  app.useWebSocketAdapter(new RedisIoAdapter(app, app.get<Redis>(REDIS_CLIENT), cfg.corsOrigins));
  app.enableShutdownHooks();

  if (cfg.swaggerEnabled) setupSwagger(app);
  return cfg;
}

export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Antarin API')
    .setDescription(
      'API pesan antar makanan & kirim barang. Semua error berformat `{ code, message, details }`. ' +
        'Uang dalam integer rupiah.',
    )
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'access-token')
    .addCookieAuth('refresh_token', { type: 'apiKey', in: 'cookie' }, 'refresh-token')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs/json',
    swaggerOptions: { persistAuthorization: true },
  });
}
