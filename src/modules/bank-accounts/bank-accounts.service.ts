import {
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { decryptAesGcm, encryptAesGcm, hmacSha256 } from '@/common/utils/crypto';
import { maskAccountNumber } from '@/common/utils/mask';
import { isIndonesianMobile, normalizeIndonesianPhone } from '@/common/utils/phone';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { BankAccount } from '@/infrastructure/prisma/generated/client';
import { AccountDeletionRegistry } from '@/modules/users/account-deletion.registry';
import { UsersService } from '@/modules/users/users.service';
import { BankAccountsRepository } from './bank-accounts.repository';
import {
  BANK_LABELS,
  type BankAccountResponse,
  type CreateBankAccountDto,
  E_WALLETS,
} from './bank-accounts.dto';

export const MAX_BANK_ACCOUNTS = 3;

/**
 * Rekening penarikan (12e): maks 3, tepat satu utama, nama pemilik = nama akun.
 * Nomor rekening dienkripsi AES-256-GCM; respons hanya `••••7890`.
 */
@Injectable()
export class BankAccountsService implements OnModuleInit {
  constructor(
    private readonly repo: BankAccountsRepository,
    private readonly users: UsersService,
    private readonly prisma: PrismaService,
    private readonly deletion: AccountDeletionRegistry,
    @Inject(authConfig.KEY) private readonly cfg: AuthConfig,
  ) {}

  onModuleInit(): void {
    this.deletion.registerPurge('bank-accounts', (userId, tx) =>
      this.repo.deleteAllForUser(userId, tx),
    );
  }

  async list(userId: string): Promise<BankAccountResponse[]> {
    return (await this.repo.list(userId)).map(toResponse);
  }

  async create(userId: string, dto: CreateBankAccountDto): Promise<BankAccountResponse> {
    const accountNumber = this.normalizeNumber(dto);
    const user = await this.users.getActive(userId);
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        await this.users.lockForUpdate(userId, tx);
        const count = await this.repo.count(userId, tx);
        if (count >= MAX_BANK_ACCOUNTS) {
          throw new AppException(
            ErrorCode.BANK_ACCOUNT_LIMIT,
            `Maksimal ${MAX_BANK_ACCOUNTS} rekening. Hapus salah satu untuk menambah.`,
            HttpStatus.CONFLICT,
          );
        }
        // Rekening pertama otomatis utama.
        return this.repo.create(
          {
            userId,
            bank: dto.bank,
            accountNumberEnc: encryptAesGcm(this.cfg.encryptionKey, accountNumber),
            accountNumberHash: this.hashNumber(dto.bank, accountNumber),
            accountNumberLast4: accountNumber.slice(-4),
            holderName: user.name,
            isPrimary: count === 0,
          },
          tx,
        );
      });
      return toResponse(created);
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002') {
        throw new AppException(
          ErrorCode.BANK_ACCOUNT_DUPLICATE,
          'Rekening ini sudah tersimpan.',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    }
  }

  async setPrimary(userId: string, id: string): Promise<BankAccountResponse> {
    await this.getOrThrow(userId, id);
    await this.prisma.$transaction((tx) => this.repo.setPrimary(userId, id, tx));
    return toResponse(await this.getOrThrow(userId, id));
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.getOrThrow(userId, id);
    await this.prisma.$transaction(async (tx) => {
      await this.users.lockForUpdate(userId, tx);
      await this.repo.delete(userId, id, tx);
      if (existing.isPrimary) await this.repo.promoteLatest(userId, tx);
    });
  }

  /**
   * Nomor lengkap untuk proses penarikan oleh admin (Fase 5). JANGAN dikirim ke klien
   * pemilik maupun dicatat di log.
   */
  async revealAccountNumber(userId: string, id: string): Promise<string> {
    const acc = await this.getOrThrow(userId, id);
    return decryptAesGcm(this.cfg.encryptionKey, acc.accountNumberEnc);
  }

  /** Dekripsi snapshot nomor rekening (penarikan) — HANYA untuk admin yang mentransfer. */
  decryptAccountNumber(enc: string): string {
    return decryptAesGcm(this.cfg.encryptionKey, enc);
  }

  /** Rekening tujuan penarikan: yang dipilih, atau rekening utama. 404 bila bukan milik user. */
  async forWithdrawal(userId: string, id?: string): Promise<BankAccount> {
    if (id) return this.getOrThrow(userId, id);
    const primary = await this.prisma.bankAccount.findFirst({ where: { userId, isPrimary: true } });
    if (!primary) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'bankAccountId', messages: ['Tambahkan rekening penarikan terlebih dahulu.'] }],
      );
    }
    return primary;
  }

  private normalizeNumber(dto: CreateBankAccountDto): string {
    if (!E_WALLETS.has(dto.bank)) return dto.accountNumber;
    // E-wallet memakai nomor HP: simpan format lokal 08… agar konsisten.
    const e164 = normalizeIndonesianPhone(dto.accountNumber);
    if (!e164 || !isIndonesianMobile(e164)) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'accountNumber', messages: ['Nomor e-wallet harus nomor HP yang terdaftar.'] }],
      );
    }
    return `0${e164.slice(3)}`;
  }

  private hashNumber(bank: string, accountNumber: string): string {
    return hmacSha256(this.cfg.encryptionKey, `bank:${bank}:${accountNumber}`);
  }

  private async getOrThrow(userId: string, id: string): Promise<BankAccount> {
    const found = await this.repo.findOne(userId, id);
    if (!found) throw new NotFoundException();
    return found;
  }
}

function toResponse(a: BankAccount): BankAccountResponse {
  return {
    id: a.id,
    bank: a.bank,
    bankName: BANK_LABELS[a.bank],
    type: E_WALLETS.has(a.bank) ? 'EWALLET' : 'BANK',
    accountNumberMasked: maskAccountNumber(a.accountNumberLast4),
    holderName: a.holderName,
    isPrimary: a.isPrimary,
    createdAt: a.createdAt,
  };
}
