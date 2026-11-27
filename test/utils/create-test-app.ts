import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';

/** App e2e dengan konfigurasi HTTP yang sama persis dengan `main.ts`. */
export async function createTestApp(): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  try {
    await app.init();
  } catch (e) {
    // Tutup koneksi (Redis/DB) yang sudah terbuka agar Jest tidak menggantung.
    await app.close().catch(() => undefined);
    throw e;
  }
  return app;
}
