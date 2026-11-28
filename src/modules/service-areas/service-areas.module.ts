import { Module } from '@nestjs/common';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { AreasAdminService } from './areas-admin.service';
import { AdminAreasController, ServiceAreasController } from './service-areas.controller';
import { ServiceAreasService } from './service-areas.service';

@Module({
  imports: [NotificationsModule],
  controllers: [ServiceAreasController, AdminAreasController],
  providers: [ServiceAreasService, AreasAdminService],
  exports: [ServiceAreasService],
})
export class ServiceAreasModule {}
