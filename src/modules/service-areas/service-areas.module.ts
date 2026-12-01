import { Module } from '@nestjs/common';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { AreaWaitlistController } from './area-waitlist.controller';
import { AreaWaitlistService } from './area-waitlist.service';
import { AreasAdminService } from './areas-admin.service';
import { AdminAreasController, ServiceAreasController } from './service-areas.controller';
import { ServiceAreasService } from './service-areas.service';

@Module({
  imports: [NotificationsModule],
  controllers: [AreaWaitlistController, ServiceAreasController, AdminAreasController],
  providers: [ServiceAreasService, AreasAdminService, AreaWaitlistService],
  exports: [ServiceAreasService],
})
export class ServiceAreasModule {}
