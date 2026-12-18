import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerModule, seconds } from '@nestjs/throttler';
import { HttpThrottlerGuard } from '@/common/guards/http-throttler.guard';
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
  pushConfig,
  validateRawEnv,
} from '@/config';
import { PrismaModule } from '@/infrastructure/prisma/prisma.module';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { CloudinaryModule } from '@/infrastructure/cloudinary/cloudinary.module';
import { FirebaseModule } from '@/infrastructure/firebase/firebase.module';
import { MailModule } from '@/infrastructure/mail/mail.module';
import { MapsModule } from '@/infrastructure/maps/maps.module';
import { QueueModule } from '@/infrastructure/queue/queue.module';
import { RealtimeModule } from '@/infrastructure/realtime/realtime.module';
import { RedisModule } from '@/infrastructure/redis/redis.module';
import { AddressesModule } from '@/modules/addresses/addresses.module';
import { AuditModule } from '@/modules/audit/audit.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { BankAccountsModule } from '@/modules/bank-accounts/bank-accounts.module';
import { CouriersModule } from '@/modules/couriers/couriers.module';
import { AdminModule } from '@/modules/admin/admin.module';
import { ChatModule } from '@/modules/chat/chat.module';
import { TemplatesModule } from '@/modules/templates/templates.module';
import { CourierJobsModule } from '@/modules/courier-jobs/courier-jobs.module';
import { DispatchModule } from '@/modules/dispatch/dispatch.module';
import { JobNotificationsModule } from '@/modules/notifications/job-notifications.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { PushModule } from '@/modules/push/push.module';
import { ReportsModule } from '@/modules/reports/reports.module';
import { ReviewsModule } from '@/modules/reviews/reviews.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { TrackingModule } from '@/modules/tracking/tracking.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { PartnerAccessModule } from '@/modules/partners/access/partner-access.module';
import { PartnersModule } from '@/modules/partners/partners.module';
import { PricingModule } from '@/modules/pricing/pricing.module';
import { PromosModule } from '@/modules/promos/promos.module';
import { LedgerModule } from '@/modules/ledger/ledger.module';
import { TopupsModule } from '@/modules/topups/topups.module';
import { WalletModule } from '@/modules/wallet/wallet.module';
import { WithdrawalsModule } from '@/modules/withdrawals/withdrawals.module';
import { SettingsModule } from '@/modules/settings/settings.module';
import { ServiceAreasModule } from '@/modules/service-areas/service-areas.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { TicketsModule } from '@/modules/tickets/tickets.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { UsersModule } from '@/modules/users/users.module';
import { HealthModule } from '@/health/health.module';
import { BackgroundTasksDrain } from '@/common/background/background-tasks';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Di test, env disuntik oleh setup test — jangan baca .env developer.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validate: validateRawEnv,
      load: [appConfig, authConfig, mapsConfig, cloudinaryConfig, brevoConfig, pushConfig],
    }),
    LoggerModule.forRootAsync({
      inject: [appConfig.KEY],
      useFactory: (cfg: AppConfig) => buildLoggerParams(cfg),
    }),
    EventEmitterModule.forRoot(),
    PrismaModule,
    RedisModule,
    RealtimeModule,
    ThrottlerModule.forRootAsync({
      inject: [REDIS_CLIENT, appConfig.KEY],
      useFactory: (redis: Redis, cfg: AppConfig) => ({
        // Global per IP (task: 60/menit). Batas login & OTP per email ada di modul auth (RateLimiterService).
        throttlers: [{ name: 'default', ttl: seconds(60), limit: cfg.throttlePublicLimit }],
        storage: new ThrottlerStorageRedisService(redis),
      }),
    }),
    QueueModule,
    MailModule,
    FirebaseModule,
    CloudinaryModule,
    MapsModule,
    SettingsModule,
    AuditModule,
    HealthModule,
    UsersModule,
    AuthModule,
    AddressesModule,
    BankAccountsModule,
    UploadsModule,
    ServiceAreasModule,
    ShopsModule,
    CouriersModule,
    PartnerAccessModule,
    PartnersModule,
    PromosModule,
    PricingModule,
    LedgerModule,
    TopupsModule,
    WithdrawalsModule,
    WalletModule,
    OrdersModule,
    ParcelsModule,
    TicketsModule,
    TrackingModule,
    DispatchModule,
    CourierJobsModule,
    NotificationsModule,
    JobNotificationsModule,
    PushModule,
    ChatModule,
    ReviewsModule,
    ReportsModule,
    TemplatesModule,
    AdminModule,
  ],
  providers: [
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Didaftarkan sebelum AuthModule → dieksekusi sebelum JwtAuthGuard & RolesGuard.
    { provide: APP_GUARD, useClass: HttpThrottlerGuard },
    { provide: APP_INTERCEPTOR, useFactory: () => new TimeoutInterceptor() },
    // Shutdown menunggu pekerjaan latar belakang (event status pekerjaan, notifikasi area).
    BackgroundTasksDrain,
  ],
})
export class AppModule {}
