import { HttpStatus, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { AccountDeletionRegistry } from '@/modules/users/account-deletion.registry';
import { UsersService } from '@/modules/users/users.service';
import { AddressesRepository } from './addresses.repository';
import type { CreateAddressDto, UpdateAddressDto } from './dto/address.dto';
import type { AddressResponse } from './dto/address.response';

export const MAX_ADDRESSES = 5;

/** Alamat tersimpan pelanggan (12c/12d): maks 5, tepat satu utama (dipakai otomatis di checkout). */
@Injectable()
export class AddressesService implements OnModuleInit {
  constructor(
    private readonly repo: AddressesRepository,
    private readonly users: UsersService,
    private readonly prisma: PrismaService,
    private readonly deletion: AccountDeletionRegistry,
  ) {}

  onModuleInit(): void {
    this.deletion.registerPurge('addresses', (userId, tx) =>
      this.repo.deleteAllForUser(userId, tx),
    );
  }

  list(userId: string): Promise<AddressResponse[]> {
    return this.repo.list(userId);
  }

  async create(userId: string, dto: CreateAddressDto): Promise<AddressResponse> {
    const id = await this.prisma.$transaction(async (tx) => {
      await this.users.lockForUpdate(userId, tx);
      const count = await this.repo.count(userId, tx);
      if (count >= MAX_ADDRESSES) {
        throw new AppException(
          ErrorCode.ADDRESS_LIMIT,
          `Maksimal ${MAX_ADDRESSES} alamat. Hapus salah satu untuk menambah.`,
          HttpStatus.CONFLICT,
        );
      }
      const makePrimary = count === 0 || dto.isPrimary === true;
      if (makePrimary) {
        await tx.address.updateMany({
          where: { userId, isPrimary: true },
          data: { isPrimary: false },
        });
      }
      return this.repo.insert(userId, dto, makePrimary, tx);
    });
    return this.getOrThrow(userId, id);
  }

  async update(userId: string, id: string, dto: UpdateAddressDto): Promise<AddressResponse> {
    await this.getOrThrow(userId, id);
    await this.prisma.$transaction(async (tx) => {
      await this.repo.update(userId, id, dto, tx);
      if (dto.isPrimary === true) await this.repo.setPrimary(userId, id, tx);
    });
    return this.getOrThrow(userId, id);
  }

  async setPrimary(userId: string, id: string): Promise<AddressResponse> {
    await this.getOrThrow(userId, id);
    await this.prisma.$transaction((tx) => this.repo.setPrimary(userId, id, tx));
    return this.getOrThrow(userId, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.getOrThrow(userId, id);
    await this.prisma.$transaction(async (tx) => {
      await this.users.lockForUpdate(userId, tx);
      await this.repo.delete(userId, id, tx);
      if (existing.isPrimary) await this.repo.promoteLatest(userId, tx);
    });
  }

  /** Alamat milik user (404 bila milik orang lain) — dipakai quote/checkout. */
  getOwned(userId: string, id: string): Promise<AddressResponse> {
    return this.getOrThrow(userId, id);
  }

  /** 404 juga untuk alamat milik user lain — tidak membocorkan keberadaannya. */
  private async getOrThrow(userId: string, id: string): Promise<AddressResponse> {
    const found = await this.repo.findOne(userId, id);
    if (!found) throw new NotFoundException();
    return found;
  }
}
