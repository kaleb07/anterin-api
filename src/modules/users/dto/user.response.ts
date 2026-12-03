import { ApiProperty } from '@nestjs/swagger';
import { ApplicationStatus, UserRole, UserStatus } from '@/infrastructure/prisma/generated/enums';
import type { User } from '@/infrastructure/prisma/generated/client';

/** Representasi publik user — tanpa hash sandi / field internal. */
export class UserResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: UserRole }) role!: UserRole;
  @ApiProperty({ enum: UserStatus }) status!: UserStatus;
  @ApiProperty({ example: 'Sinta Maharani' }) name!: string;
  @ApiProperty({ example: 'sinta@contoh.id' }) email!: string;
  @ApiProperty({ example: '+6281234567890', nullable: true, type: String }) phone!: string | null;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({
    enum: ApplicationStatus,
    nullable: true,
    description:
      'Merchant/kurir: status pendaftaran mitra untuk redirect FE (DRAFT → lengkapi data, REVIEW/NEEDS_FIX → status pendaftaran, ACTIVE → beranda). null untuk pelanggan/admin.',
  })
  applicationStatus!: ApplicationStatus | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Foto profil (CDN publik); null = tampilkan inisial nama',
  })
  avatarUrl!: string | null;

  static from(
    u: User,
    applicationStatus: ApplicationStatus | null = null,
    avatarUrl: string | null = null,
  ): UserResponse {
    return {
      id: u.id,
      role: u.role,
      status: u.status,
      name: u.name,
      email: u.email,
      phone: u.phone,
      emailVerified: u.emailVerifiedAt !== null,
      createdAt: u.createdAt,
      applicationStatus,
      avatarUrl,
    };
  }
}
