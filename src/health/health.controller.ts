import { Controller, Get, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  type HealthCheckResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { ErrorCode } from '@/common/constants/error-codes';
import { Public } from '@/common/decorators';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { RedisService } from '@/infrastructure/redis/redis.service';

@ApiTags('health')
@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicator: HealthIndicatorService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness: status database (Neon), PostGIS & redis' })
  async check(): Promise<HealthCheckResult> {
    try {
      return await this.health.check([
        () => this.probe('database', () => this.prisma.ping()),
        () =>
          this.probe('postgis', async () => {
            await this.prisma.postgisVersion();
          }),
        () => this.probe('redis', () => this.redis.ping()),
      ]);
    } catch (e) {
      if (e instanceof ServiceUnavailableException) {
        // Tetap format `{ code, message, details }`; details hanya status up/down per dependency.
        const r = e.getResponse() as HealthCheckResult;
        throw new AppException(
          ErrorCode.SERVICE_UNAVAILABLE,
          'Layanan sedang tidak tersedia.',
          HttpStatus.SERVICE_UNAVAILABLE,
          { status: r.status, info: r.info, error: r.error },
        );
      }
      throw e;
    }
  }

  /** Detail error dependency tidak diekspos — cukup up/down. */
  private async probe<K extends string>(key: K, fn: () => Promise<void>) {
    const session = this.indicator.check(key);
    try {
      await fn();
      return session.up();
    } catch {
      return session.down();
    }
  }
}
