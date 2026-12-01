import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { CurrentUser, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { IsTrimmedString } from '@/common/validators';
import { ChatChannel } from '@/infrastructure/prisma/generated/enums';
import {
  CHAT_MAX_LENGTH,
  type ChatMessageResponse,
  ChatService,
  type ChatThreadResponse,
} from './chat.service';

export class OpenChatDto {
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] })
  @IsIn(['FOOD', 'PARCEL'])
  type!: 'FOOD' | 'PARCEL';

  @ApiProperty()
  @IsString()
  jobId!: string;

  @ApiProperty({
    enum: ChatChannel,
    description:
      'Pelanggan↔kurir, pelanggan↔warung, atau kurir↔warung (COURIER_MERCHANT, hanya FOOD)',
  })
  @IsIn(Object.values(ChatChannel))
  channel!: ChatChannel;
}

export class SendMessageDto {
  @ApiProperty({ example: 'Atau rumah sebelahnya?' })
  @IsTrimmedString(1, CHAT_MAX_LENGTH)
  body!: string;
}

export class MessagesQueryDto {
  @ApiPropertyOptional({ description: 'Pesan sebelum waktu ini (muat lebih lama)' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  before?: Date;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;
}

@ApiTags('chat')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER', 'MERCHANT', 'COURIER')
@Controller('chats')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  @ApiOperation({ summary: 'Daftar chat (07, M11, K05): berjalan & selesai, jumlah belum dibaca' })
  list(@CurrentUser() u: AuthUser): Promise<ChatThreadResponse[]> {
    return this.chat.list(u.id);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Buka chat untuk pesanan/kiriman (dibuat bila belum ada)',
    description:
      '409 CHAT_UNAVAILABLE bila kurir belum ditugaskan / kiriman tanpa warung. 404 bila bukan peserta ' +
      'kanal (COURIER_MERCHANT: kurir yang sedang ditugaskan & pemilik warung).',
  })
  open(@CurrentUser() u: AuthUser, @Body() dto: OpenChatDto): Promise<ChatThreadResponse> {
    return this.chat.open(u.id, dto.type, dto.jobId, dto.channel);
  }

  @Get(':id/messages')
  messages(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Query() q: MessagesQueryDto,
  ): Promise<ChatMessageResponse[]> {
    return this.chat.messages(u.id, id, q);
  }

  @Post(':id/messages')
  @ApiOperation({
    summary: 'Kirim pesan (juga bisa lewat socket `chat:send`)',
    description: '409 CHAT_CLOSED setelah pesanan selesai; 429 bila > 30 pesan/menit.',
  })
  @ApiCreatedResponse()
  send(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: SendMessageDto,
  ): Promise<ChatMessageResponse> {
    return this.chat.send(u, id, dto.body);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  @ApiOkResponse()
  async read(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    await this.chat.markRead(u.id, id);
  }
}
