import { Global, Module } from '@nestjs/common';
import { CLOUDINARY_CLIENT, CloudinaryHttpClient } from './cloudinary.client';

@Global()
@Module({
  providers: [{ provide: CLOUDINARY_CLIENT, useClass: CloudinaryHttpClient }],
  exports: [CLOUDINARY_CLIENT],
})
export class CloudinaryModule {}
