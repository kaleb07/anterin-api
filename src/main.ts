import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));

  const cfg = configureApp(app);
  await app.listen(cfg.port);

  const logger = app.get(Logger);
  logger.log(`Antarin API berjalan di port ${cfg.port} (${cfg.nodeEnv})`, 'Bootstrap');
  if (cfg.swaggerEnabled) logger.log(`Swagger: http://localhost:${cfg.port}/docs`, 'Bootstrap');
}

void bootstrap();
