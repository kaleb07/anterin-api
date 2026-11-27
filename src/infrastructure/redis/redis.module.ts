import { Global, Module } from '@nestjs/common';
import { Redis } from 'ioredis';
import { appConfig, type AppConfig } from '@/config/app.config';
import { REDIS_CLIENT } from './redis.constants';
import { RateLimiterService } from './rate-limiter.service';
import { RedisService } from './redis.service';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [appConfig.KEY],
      useFactory: (cfg: AppConfig) =>
        new Redis(cfg.redisUrl, {
          maxRetriesPerRequest: 3,
          enableReadyCheck: true,
          connectionName: 'anterin-api',
        }),
    },
    RedisService,
    RateLimiterService,
  ],
  exports: [REDIS_CLIENT, RedisService, RateLimiterService],
})
export class RedisModule {}
