import { Global, Module } from '@nestjs/common';
import { Redis } from 'ioredis';
import { appConfig, type AppConfig } from '@/config/app.config';
import { REDIS_CLIENT } from './redis.constants';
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
  ],
  exports: [REDIS_CLIENT, RedisService],
})
export class RedisModule {}
