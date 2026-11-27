import { Global, Module } from '@nestjs/common';
import { mapsConfig, type MapsConfig } from '@/config/maps.config';
import { GoogleRoutesClient, ROUTES_CLIENT } from './google-routes.client';
import { MapsService } from './maps.service';

@Global()
@Module({
  providers: [
    GoogleRoutesClient,
    {
      // Tanpa server key (dev/test) → null: MapsService memakai estimasi.
      provide: ROUTES_CLIENT,
      inject: [mapsConfig.KEY, GoogleRoutesClient],
      useFactory: (cfg: MapsConfig, client: GoogleRoutesClient) => (cfg.serverKey ? client : null),
    },
    MapsService,
  ],
  exports: [MapsService],
})
export class MapsModule {}
