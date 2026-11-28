import { Module } from '@nestjs/common';
import { UsersModule } from '@/modules/users/users.module';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

/** Inti notifikasi (tanpa ketergantungan ke modul domain → bisa dipakai siapa saja). */
@Module({
  imports: [UsersModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
