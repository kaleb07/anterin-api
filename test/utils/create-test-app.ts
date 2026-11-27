import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { CLOUDINARY_CLIENT } from '@/infrastructure/cloudinary/cloudinary.client';
import { MAIL_TRANSPORT } from '@/infrastructure/mail/mail.types';
import { FakeCloudinary } from './fake-cloudinary';
import { MailCapture } from './mail-capture';

export interface TestApp {
  app: NestExpressApplication;
  mail: MailCapture;
  cloudinary: FakeCloudinary;
}

/**
 * App e2e dengan konfigurasi HTTP yang sama persis dengan `main.ts`.
 * Email tidak pernah dikirim ke Brevo (ditangkap `MailCapture`) dan Cloudinary diganti
 * `FakeCloudinary` — tidak ada panggilan ke layanan eksternal.
 */
export async function createTestApp(
  customize: (b: TestingModuleBuilder) => TestingModuleBuilder = (b) => b,
): Promise<TestApp> {
  const mail = new MailCapture();
  const cloudinary = new FakeCloudinary();
  const moduleRef = await customize(
    Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MAIL_TRANSPORT)
      .useValue(mail)
      .overrideProvider(CLOUDINARY_CLIENT)
      .useValue(cloudinary),
  ).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app);
  try {
    await app.init();
  } catch (e) {
    // Tutup koneksi (Redis/DB) yang sudah terbuka agar Jest tidak menggantung.
    await app.close().catch(() => undefined);
    throw e;
  }
  return { app, mail, cloudinary };
}
