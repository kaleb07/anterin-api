import { BullModule } from '@nestjs/bullmq';
import { Module, type OnModuleInit } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AccountDeletionRegistry } from '@/modules/users/account-deletion.registry';
import { UsersModule } from '@/modules/users/users.module';
import { NotificationPreferencesController } from './notification-preferences.controller';
import { NotificationPreferencesService } from './notification-preferences.service';
import { PushController } from './push.controller';
import { PushDevicesService } from './push-devices.service';
import { PushNotificationsListener } from './push-notifications.listener';
import { PushProcessor } from './push.processor';
import { PushService } from './push.service';

/**
 * Push notification (Fase 9b). FirebaseService global (FirebaseModule). PushNotificationsListener
 * mendengar PUSH_REQUEST_EVENT (dipancarkan NotificationsService), memetakan lewat push-templates,
 * lalu mengantre job `push`. Tawaran order rebutan di-push langsung oleh DispatchService.
 */
@Module({
  imports: [UsersModule, BullModule.registerQueue({ name: QueueName.PUSH })],
  controllers: [PushController, NotificationPreferencesController],
  providers: [
    PushService,
    PushDevicesService,
    NotificationPreferencesService,
    PushProcessor,
    PushNotificationsListener,
  ],
  exports: [PushService, PushDevicesService, NotificationPreferencesService],
})
export class PushModule implements OnModuleInit {
  constructor(
    private readonly deletion: AccountDeletionRegistry,
    private readonly devices: PushDevicesService,
  ) {}

  onModuleInit(): void {
    // Akun dihapus → hapus semua perangkat push-nya dalam transaksi penghapusan.
    this.deletion.registerPurge('push', (userId, tx) => this.devices.purge(userId, tx));
  }
}
