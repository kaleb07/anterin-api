import { Module } from '@nestjs/common';
import { ServiceAreasModule } from '@/modules/service-areas/service-areas.module';
import { WorkAreasController } from './work-areas.controller';
import { WorkAreasService } from './work-areas.service';

@Module({
  imports: [ServiceAreasModule],
  controllers: [WorkAreasController],
  providers: [WorkAreasService],
  exports: [WorkAreasService],
})
export class CouriersModule {}
