import { Injectable } from '@nestjs/common';
import { newId } from '@/common/utils/id';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma } from '@/infrastructure/prisma/generated/client';
import type { CreateAddressDto, UpdateAddressDto } from './dto/address.dto';
import type { AddressResponse } from './dto/address.response';

type Tx = Prisma.TransactionClient;

interface AddressRow {
  id: string;
  label: string;
  address: string;
  detail: string | null;
  note: string | null;
  receiver_name: string;
  receiver_phone: string;
  lat: number;
  lng: number;
  place_id: string | null;
  is_primary: boolean;
  created_at: Date;
}

const toResponse = (r: AddressRow): AddressResponse => ({
  id: r.id,
  label: r.label,
  address: r.address,
  detail: r.detail,
  note: r.note,
  receiverName: r.receiver_name,
  receiverPhone: r.receiver_phone,
  location: { lat: Number(r.lat), lng: Number(r.lng) },
  placeId: r.place_id,
  isPrimary: r.is_primary,
  createdAt: r.created_at,
});

/**
 * Kolom `location` (geography Point) tidak bisa ditulis via Prisma Client → raw SQL
 * (tagged template = parameterized, aman dari SQL injection). Semua query di-scope `user_id`
 * sehingga alamat user lain tidak pernah terbaca/terubah (anti-IDOR).
 */
@Injectable()
export class AddressesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string): Promise<AddressResponse[]> {
    const rows = await this.prisma.$queryRaw<AddressRow[]>`
      SELECT id, label, address, detail, note, receiver_name, receiver_phone,
             ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng,
             place_id, is_primary, created_at
      FROM addresses WHERE user_id = ${userId}
      ORDER BY is_primary DESC, created_at DESC`;
    return rows.map(toResponse);
  }

  async findOne(userId: string, id: string, tx: Tx = this.prisma): Promise<AddressResponse | null> {
    const rows = await tx.$queryRaw<AddressRow[]>`
      SELECT id, label, address, detail, note, receiver_name, receiver_phone,
             ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng,
             place_id, is_primary, created_at
      FROM addresses WHERE user_id = ${userId} AND id = ${id}`;
    return rows[0] ? toResponse(rows[0]) : null;
  }

  count(userId: string, tx: Tx): Promise<number> {
    return tx.address.count({ where: { userId } });
  }

  async insert(userId: string, dto: CreateAddressDto, isPrimary: boolean, tx: Tx): Promise<string> {
    const id = newId();
    await tx.$executeRaw`
      INSERT INTO addresses (id, user_id, label, address, detail, note, receiver_name,
                             receiver_phone, location, place_id, is_primary, updated_at)
      VALUES (${id}, ${userId}, ${dto.label}, ${dto.address}, ${dto.detail ?? null},
              ${dto.note ?? null}, ${dto.receiverName}, ${dto.receiverPhone},
              ST_SetSRID(ST_MakePoint(${dto.location.lng}, ${dto.location.lat}), 4326)::geography,
              ${dto.placeId ?? null}, ${isPrimary}, now())`;
    return id;
  }

  async update(userId: string, id: string, dto: UpdateAddressDto, tx: Tx): Promise<void> {
    await tx.address.updateMany({
      where: { id, userId },
      data: {
        label: dto.label,
        address: dto.address,
        detail: dto.detail,
        note: dto.note,
        receiverName: dto.receiverName,
        receiverPhone: dto.receiverPhone,
        placeId: dto.placeId,
      },
    });
    if (dto.location) {
      await tx.$executeRaw`
        UPDATE addresses
        SET location = ST_SetSRID(ST_MakePoint(${dto.location.lng}, ${dto.location.lat}), 4326)::geography,
            updated_at = now()
        WHERE id = ${id} AND user_id = ${userId}`;
    }
  }

  async setPrimary(userId: string, id: string, tx: Tx): Promise<void> {
    // Lepas dulu yang lama — partial unique index menjamin hanya satu utama.
    await tx.address.updateMany({ where: { userId, isPrimary: true }, data: { isPrimary: false } });
    await tx.address.updateMany({ where: { id, userId }, data: { isPrimary: true } });
  }

  async delete(userId: string, id: string, tx: Tx): Promise<void> {
    await tx.address.deleteMany({ where: { id, userId } });
  }

  /** Setelah alamat utama dihapus: jadikan alamat terbaru sebagai utama. */
  async promoteLatest(userId: string, tx: Tx): Promise<void> {
    const latest = await tx.address.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (latest) await this.setPrimary(userId, latest.id, tx);
  }

  async deleteAllForUser(userId: string, tx: Tx): Promise<void> {
    await tx.address.deleteMany({ where: { userId } });
  }
}
