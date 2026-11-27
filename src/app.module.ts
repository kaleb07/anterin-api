import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule, seconds } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import type { Redis } from 'ioredis';
import { LoggerModule } from 'nestjs-pino';
import { AllExceptionsFilter } from '@/common/filters/http-exception.filter';
import { TimeoutInterceptor } from '@/common/interceptors/timeout.interceptor';
import { createValidationPipe } from '@/common/pipes/validation.pipe';
import {
  appConfig,
  type AppConfig,
  authConfig,
  brevoConfig,
  cloudinaryConfig,
  buildLoggerParams,
  mapsConfig,
  validateRawEnv,
} from '@/config';
import { PrismaModule } from '@/infrastructure/prisma/prisma.module';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { RedisModule } from '@/infrastructure/redis/redis.module';
import { HealthModule } from '@/health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Di test, env disuntik oleh setup test — jangan baca .env developer.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validate: validateRawEnv,
      load: [appConfig, authConfig, mapsConfig, cloudinaryConfig, brevoConfig],
    }),
    LoggerModule.forRootAsync({
      inject: [appConfig.KEY],
      useFactory: (cfg: AppConfig) => buildLoggerParams(cfg),
    }),
    PrismaModule,
    RedisModule,
    ThrottlerModule.forRootAsync({
      inject: [REDIS_CLIENT],
      useFactory: (redis: Redis) => ({
        // Default endpoint publik: 60/menit/IP. Endpoint sensitif (login, OTP) memakai @Throttle sendiri.
        throttlers: [{ name: 'default', ttl: seconds(60), limit: 60 }],
        storage: new ThrottlerStorageRedisService(redis),
      }),
    }),
    HealthModule,
  ],
  providers: [
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useFactory: () => new TimeoutInterceptor() },
  ],
})
export class AppModule {}
