import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from './redis.constants';

@Injectable()
export class RedisService implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) readonly client: Redis) {}

  async ping(): Promise<void> {
    const pong = await this.client.ping();
    if (pong !== 'PONG') throw new Error('Redis ping gagal');
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.client.status !== 'end')
      await this.client.quit().catch(() => this.client.disconnect());
  }
}
