import { Global, Module } from '@nestjs/common';
import { FirebaseService } from './firebase.service';

/** Firebase Admin global (push/FCM). pushConfig di-load di ConfigModule.forRoot (app.module). */
@Global()
@Module({
  providers: [FirebaseService],
  exports: [FirebaseService],
})
export class FirebaseModule {}
