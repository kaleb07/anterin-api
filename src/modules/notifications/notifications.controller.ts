import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString } from 'class-validator';
import { CurrentUser } from '@/common/decorators';
import { type Paginated, PaginationQueryDto } from '@/common/dto/pagination.dto';
import type { AuthUser } from '@/common/types/auth-user';
import { NotificationCategory } from '@/infrastructure/prisma/generated/enums';
import { type NotificationResponse, NotificationsService } from './notifications.service';

export class NotificationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: NotificationCategory,
    description: 'Semua / Pesanan / Saldo / Promo',
  })
  @IsOptional()
  @IsIn(Object.values(NotificationCategory))
  category?: NotificationCategory;
}

export class MarkReadDto {
  @ApiPropertyOptional({ type: [String], description: 'Kosong = tandai semua dibaca' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  ids?: string[];
}

export class MarkReadResponse {
  @ApiProperty() updated!: number;
}

@ApiTags('notifikasi')
@ApiBearerAuth('access-token')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Notifikasi (13, K09) + jumlah belum dibaca',
    description: 'Notifikasi baru juga didorong real-time lewat socket event `notification`.',
  })
  list(
    @CurrentUser() u: AuthUser,
    @Query() q: NotificationsQueryDto,
  ): Promise<Paginated<NotificationResponse> & { unreadCount: number }> {
    return this.notifications.list(u.id, q);
  }

  @Post('read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Tandai dibaca" (semua atau id tertentu)' })
  @ApiOkResponse({ type: MarkReadResponse })
  read(@CurrentUser() u: AuthUser, @Body() dto: MarkReadDto): Promise<MarkReadResponse> {
    return this.notifications.markRead(u.id, dto.ids);
  }
}
