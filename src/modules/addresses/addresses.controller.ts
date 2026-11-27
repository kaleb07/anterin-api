import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { AddressesService } from './addresses.service';
import { CreateAddressDto, UpdateAddressDto } from './dto/address.dto';
import { AddressResponse } from './dto/address.response';

@ApiTags('me / alamat')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER')
@Controller('me/addresses')
export class AddressesController {
  constructor(private readonly addresses: AddressesService) {}

  @Get()
  @ApiOperation({ summary: 'Alamat tersimpan (12c, 05b) — utama paling atas' })
  @ApiOkResponse({ type: [AddressResponse] })
  list(@CurrentUser() user: AuthUser): Promise<AddressResponse[]> {
    return this.addresses.list(user.id);
  }

  @Post()
  @ApiOperation({ summary: 'Tambah alamat (12d) — maks 5; 409 ADDRESS_LIMIT' })
  @ApiCreatedResponse({ type: AddressResponse })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateAddressDto): Promise<AddressResponse> {
    return this.addresses.create(user.id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Ubah alamat' })
  @ApiOkResponse({ type: AddressResponse })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpdateAddressDto,
  ): Promise<AddressResponse> {
    return this.addresses.update(user.id, id, dto);
  }

  @Post(':id/primary')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Jadikan alamat utama' })
  @ApiOkResponse({ type: AddressResponse })
  setPrimary(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<AddressResponse> {
    return this.addresses.setPrimary(user.id, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hapus alamat — bila utama, alamat terbaru menjadi utama' })
  @ApiNoContentResponse()
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.addresses.remove(user.id, id);
  }
}
