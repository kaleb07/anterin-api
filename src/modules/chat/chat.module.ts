import { Module } from '@nestjs/common';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { UsersModule } from '@/modules/users/users.module';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [OrdersModule, ParcelsModule, ShopsModule, UsersModule],
  controllers: [ChatController],
  providers: [ChatService],
  exports: [ChatService],
})
export class ChatModule {}
