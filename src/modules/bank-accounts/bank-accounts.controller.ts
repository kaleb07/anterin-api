import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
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
import { BankAccountResponse, CreateBankAccountDto } from './bank-accounts.dto';
import { BankAccountsService } from './bank-accounts.service';

@ApiTags('me / rekening')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER', 'MERCHANT', 'COURIER')
@Controller('me/bank-accounts')
export class BankAccountsController {
  constructor(private readonly accounts: BankAccountsService) {}

  @Get()
  @ApiOperation({ summary: 'Rekening penarikan (12e) — nomor tersamar' })
  @ApiOkResponse({ type: [BankAccountResponse] })
  list(@CurrentUser() user: AuthUser): Promise<BankAccountResponse[]> {
    return this.accounts.list(user.id);
  }

  @Post()
  @ApiOperation({
    summary: 'Tambah rekening — maks 3; nama pemilik = nama akun',
    description: '409 BANK_ACCOUNT_LIMIT / BANK_ACCOUNT_DUPLICATE.',
  })
  @ApiCreatedResponse({ type: BankAccountResponse })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateBankAccountDto,
  ): Promise<BankAccountResponse> {
    return this.accounts.create(user.id, dto);
  }

  @Post(':id/primary')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Jadikan rekening utama (dipilih otomatis saat tarik saldo)' })
  @ApiOkResponse({ type: BankAccountResponse })
  setPrimary(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<BankAccountResponse> {
    return this.accounts.setPrimary(user.id, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hapus rekening' })
  @ApiNoContentResponse()
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.accounts.remove(user.id, id);
  }
}
