import { Module } from '@nestjs/common';
import { AccountDeletionRegistry } from './account-deletion.registry';
import { MeController } from './me.controller';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

@Module({
  controllers: [MeController],
  providers: [UsersRepository, UsersService, AccountDeletionRegistry],
  exports: [UsersService, AccountDeletionRegistry],
})
export class UsersModule {}
