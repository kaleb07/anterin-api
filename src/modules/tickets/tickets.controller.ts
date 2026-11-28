import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { Roles } from '@/common/decorators';
import { type Paginated, PaginationQueryDto } from '@/common/dto/pagination.dto';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import {
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from '@/infrastructure/prisma/generated/enums';
import { TicketsService } from './tickets.service';

export class AdminTicketsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: TicketStatus })
  @IsOptional()
  @IsIn(Object.values(TicketStatus))
  status?: TicketStatus;
}

export class TicketResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'KND-1001' }) code!: string;
  @ApiProperty({ enum: TicketCategory }) category!: TicketCategory;
  @ApiProperty({ enum: TicketPriority }) priority!: TicketPriority;
  @ApiProperty({ enum: TicketStatus }) status!: TicketStatus;
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ example: 'parcel' }) subjectType!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty({ example: 'ANT-2402' }) subjectCode!: string;
  @ApiProperty({ description: 'Batas SLA' }) slaDueAt!: Date;
  @ApiProperty() createdAt!: Date;
}

@ApiTags('admin / tiket kendala')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/tickets')
export class AdminTicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get()
  @ApiOperation({ summary: 'Antrean tiket (A05) — prioritas & SLA terdekat dulu' })
  list(@Query() q: AdminTicketsQueryDto): Promise<Paginated<TicketResponse>> {
    return this.tickets.adminList(q);
  }

  @Get(':id')
  @ApiOkResponse({ type: TicketResponse })
  get(@Param('id', ParseCuidPipe) id: string): Promise<TicketResponse> {
    return this.tickets.adminGet(id);
  }
}
