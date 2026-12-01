import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsTrimmedString } from '@/common/validators';
import { TopupStatus, WithdrawalStatus } from '@/infrastructure/prisma/generated/enums';

const toInt = ({ value }: { value: unknown }) =>
  value === undefined || value === '' ? undefined : Number(value);

// ───────────── Top up ─────────────

export class CreateTopupDto {
  @ApiProperty({
    example: 100000,
    description: 'Nominal (Rp20.000–Rp2.000.000), kode unik ditambahkan otomatis',
  })
  @IsInt({ message: 'Nominal harus bilangan bulat rupiah.' })
  @Min(1)
  @Max(1_000_000_000)
  amount!: number;
}

/** Layar 11d – kirim bukti transfer; juga 11i "Unggah ulang bukti" setelah ditolak. */
export class SubmitTopupProofDto {
  @ApiProperty({ description: 'publicId hasil unggah purpose TOPUP_PROOF' })
  @IsString()
  @MaxLength(255)
  publicId!: string;

  @ApiProperty({ example: 'Sinta Maharani', description: 'Nama pemilik rekening pengirim' })
  @IsTrimmedString(2, 80)
  senderName!: string;

  @ApiProperty({ example: 'BCA', description: 'Bank pengirim' })
  @IsTrimmedString(2, 40)
  senderBank!: string;
}

export class RejectDto {
  @ApiProperty({
    example: 'Nominal transfer tidak sesuai dengan mutasi rekening.',
    description: 'Tampil ke pengguna',
  })
  @IsTrimmedString(5, 200)
  reason!: string;
}

export class AdminBankResponse {
  @ApiProperty({ example: 'BCA' }) bankName!: string;
  @ApiProperty() accountNumber!: string;
  @ApiProperty() holderName!: string;
}

export class TopupResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'TU-26110388' }) code!: string;
  @ApiProperty({ example: 100000 }) amount!: number;
  @ApiProperty({ example: 123, description: 'Kode unik (3 digit), ikut masuk ke saldo' })
  uniqueCode!: number;
  @ApiProperty({ example: 100123, description: '"Transfer tepat sejumlah"' }) totalAmount!: number;
  @ApiProperty({ enum: TopupStatus }) status!: TopupStatus;
  @ApiProperty({ description: 'Batas transfer (24 jam)' }) expiresAt!: Date;
  @ApiProperty({ type: AdminBankResponse }) destination!: AdminBankResponse;
  @ApiProperty({ nullable: true, type: String }) senderName!: string | null;
  @ApiProperty({ nullable: true, type: String }) senderBank!: string | null;
  @ApiProperty({ nullable: true, type: Date }) proofSubmittedAt!: Date | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Alasan ditolak (11i). Dikosongkan lagi saat bukti diunggah ulang.',
  })
  rejectReason!: string | null;
  @ApiProperty({
    nullable: true,
    type: Date,
    description: 'Waktu disetujui/ditolak. Dikosongkan lagi saat bukti diunggah ulang.',
  })
  reviewedAt!: Date | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Rina Admin',
    description: 'Peninjau keputusan terakhir: nama depan admin + "Admin" (11i)',
  })
  reviewerName!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'URL bukti terbaru (privat, berlaku 10 menit) — hanya untuk pemilik',
  })
  proofUrl!: string | null;
  @ApiProperty({ example: 0, description: 'Berapa kali top up ini ditolak (maks. 3)' })
  rejectionCount!: number;
  @ApiProperty({
    nullable: true,
    type: Date,
    description:
      'Status REJECTED & masih boleh "Unggah ulang bukti": batas waktunya (24 jam sejak ditolak). ' +
      'null = tidak bisa unggah ulang (buat top up baru / hubungi admin).',
  })
  reuploadDeadline!: Date | null;
  @ApiProperty() createdAt!: Date;
}

/** Riwayat penolakan (admin A03): bukti & pengirim saat ditolak. */
export class TopupRejectionResponse {
  @ApiProperty() reason!: string;
  @ApiProperty() reviewedAt!: Date;
  @ApiProperty({ example: 'Rina Admin' }) reviewerName!: string;
  @ApiProperty({ nullable: true, type: String }) senderName!: string | null;
  @ApiProperty({ nullable: true, type: String }) senderBank!: string | null;
  @ApiProperty({ nullable: true, type: Date }) proofSubmittedAt!: Date | null;
  @ApiProperty({ nullable: true, type: String, description: 'URL bukti lama (privat, 10 menit)' })
  proofUrl!: string | null;
}

export class AdminTopupResponse extends TopupResponse {
  @ApiProperty() user!: { id: string; name: string; email: string };
  @ApiProperty({
    type: [TopupRejectionResponse],
    description: 'Penolakan sebelumnya, terlama dulu (termasuk yang sedang berlaku)',
  })
  rejections!: TopupRejectionResponse[];
  @ApiProperty({ description: '"Saldo sekarang"' }) currentBalance!: number;
  @ApiProperty({ description: '"Saldo setelah disetujui"' }) balanceAfterApproval!: number;
  @ApiProperty({ description: 'Berkas bukti yang sama pernah dipakai top up lain' })
  proofDuplicate!: boolean;
  @ApiProperty({ type: [String], description: 'Kode top up lain dengan bukti sama' })
  duplicateOf!: string[];
}

// ───────────── Penarikan ─────────────

export class CreateWithdrawalDto {
  @ApiProperty({ example: 100000, description: 'Min Rp50.000; tanpa biaya' })
  @IsInt({ message: 'Nominal harus bilangan bulat rupiah.' })
  @Min(1)
  @Max(1_000_000_000)
  amount!: number;

  @ApiPropertyOptional({ description: 'Rekening tujuan; kosong = rekening utama' })
  @IsOptional()
  @IsString()
  bankAccountId?: string;
}

export class CompleteWithdrawalDto {
  @ApiProperty({ example: '2611BRI00938112', description: 'No. referensi transfer' })
  @IsTrimmedString(3, 60)
  referenceNumber!: string;

  @ApiPropertyOptional({
    description: 'publicId bukti transfer (purpose TRANSFER_PROOF), dikirim ke mitra',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  proofPublicId?: string;
}

export class WithdrawalResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'WD-26110102' }) code!: string;
  @ApiProperty() amount!: number;
  @ApiProperty({ example: 0, description: '"Biaya admin: Gratis"' }) fee!: number;
  @ApiProperty({ description: '"Kamu terima"' }) receiveAmount!: number;
  @ApiProperty({ example: 'BCA' }) bank!: string;
  @ApiProperty({ example: '••••7890' }) accountNumberMasked!: string;
  @ApiProperty() holderName!: string;
  @ApiProperty({ enum: WithdrawalStatus }) status!: WithdrawalStatus;
  @ApiProperty({ description: 'Batas proses admin (1×24 jam)' }) dueAt!: Date;
  @ApiProperty({ nullable: true, type: String }) referenceNumber!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Alasan ditolak (11j)' })
  rejectReason!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Bukti transfer dari admin (privat, 10 menit)',
  })
  proofUrl!: string | null;
  @ApiProperty({ nullable: true, type: Date }) processedAt!: Date | null;
  @ApiProperty() createdAt!: Date;
}

export class AdminWithdrawalResponse extends WithdrawalResponse {
  @ApiProperty() user!: { id: string; name: string; role: string };
  @ApiProperty({ description: 'Nomor rekening LENGKAP — hanya untuk admin yang mentransfer' })
  accountNumber!: string;
  @ApiProperty({ description: 'Badge "Nama cocok" (nama pemilik = nama akun)' })
  nameMatches!: boolean;
  @ApiProperty() currentAvailable!: number;
  @ApiProperty({ description: 'Dana ditahan (termasuk penarikan ini)' }) currentHeld!: number;
  @ApiProperty({ nullable: true, type: Date, description: '"Penarikan sebelumnya"' })
  lastCompletedAt!: Date | null;
  @ApiProperty({ description: 'Masih REQUESTED dan batas (dueAt) sudah lewat' })
  overdue!: boolean;
}

// ───────────── Saldo & riwayat ─────────────

export class WalletHistoryQueryDto {
  @ApiPropertyOptional({ enum: ['IN', 'OUT'], description: 'Masuk / Keluar' })
  @IsOptional()
  @IsIn(['IN', 'OUT'])
  direction?: 'IN' | 'OUT';

  @ApiPropertyOptional({ enum: ['HELD', 'DONE'], description: 'Ditahan / Berhasil-Selesai' })
  @IsOptional()
  @IsIn(['HELD', 'DONE'])
  status?: 'HELD' | 'DONE';

  @ApiPropertyOptional({ default: 30, description: 'Hari terakhir (layar 11: "30 hari terakhir")' })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(365)
  days: number = 30;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export type HistoryStatus = 'SUCCESS' | 'HELD' | 'COMPLETED' | 'RETURNED';

export class WalletHistoryItem {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Top up disetujui admin' }) title!: string;
  @ApiProperty({ nullable: true, type: String, example: 'TU-26110388' }) referenceCode!:
    string | null;
  @ApiProperty({ example: 100000, description: '+ masuk, − keluar' }) amount!: number;
  @ApiProperty({ enum: ['IN', 'OUT'] }) direction!: 'IN' | 'OUT';
  @ApiProperty({ enum: ['SUCCESS', 'HELD', 'COMPLETED', 'RETURNED'] }) status!: HistoryStatus;
  @ApiProperty({ example: 'Berhasil', description: 'Berhasil / Ditahan / Selesai / Dikembalikan' })
  statusLabel!: string;
  @ApiProperty() createdAt!: Date;
}

export class WalletSummaryResponse {
  @ApiProperty({ example: 125000, description: '"Saldo tersedia" / "Saldo bisa ditarik"' })
  available!: number;
  @ApiProperty({ example: 74000, description: '"Ditahan" (penarikan diproses, pesanan berjalan)' })
  held!: number;
  @ApiProperty({ type: [TopupResponse], description: '"Sedang diproses" – top up terbuka' })
  openTopups!: TopupResponse[];
  @ApiProperty({ type: [WithdrawalResponse], description: 'Penarikan yang diproses admin' })
  openWithdrawals!: WithdrawalResponse[];
}

export class AdminListQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

const WIB_DATE = /^\d{4}-\d{2}-\d{2}$/;
const WIB_DATE_MESSAGE = 'Format tanggal YYYY-MM-DD.';

/** Cari + rentang tanggal WIB (createdAt) untuk antrean admin. */
class AdminSearchQueryDto extends AdminListQueryDto {
  @ApiPropertyOptional({
    maxLength: 100,
    description:
      'Top up: kode TU-, nama/email pengguna, atau nominal persis (totalAmount) bila angka. ' +
      'Penarikan: kode WD-, nama pengguna, atau nama pemilik rekening.',
  })
  @IsOptional()
  @IsTrimmedString(1, 100)
  q?: string;

  @ApiPropertyOptional({ example: '2026-11-01', description: 'Tanggal WIB (inklusif), createdAt' })
  @IsOptional()
  @Matches(WIB_DATE, { message: WIB_DATE_MESSAGE })
  from?: string;

  @ApiPropertyOptional({ example: '2026-11-30', description: 'Tanggal WIB (inklusif), createdAt' })
  @IsOptional()
  @Matches(WIB_DATE, { message: WIB_DATE_MESSAGE })
  to?: string;
}

export class AdminTopupListQueryDto extends AdminSearchQueryDto {
  @ApiPropertyOptional({ enum: TopupStatus, default: TopupStatus.AWAITING_REVIEW })
  @IsOptional()
  @IsIn(Object.values(TopupStatus))
  status: TopupStatus = TopupStatus.AWAITING_REVIEW;
}

export class AdminWithdrawalListQueryDto extends AdminSearchQueryDto {
  @ApiPropertyOptional({ enum: WithdrawalStatus, default: WithdrawalStatus.REQUESTED })
  @IsOptional()
  @IsIn(Object.values(WithdrawalStatus))
  status: WithdrawalStatus = WithdrawalStatus.REQUESTED;

  @ApiPropertyOptional({ enum: ['CUSTOMER', 'MERCHANT', 'COURIER'] })
  @IsOptional()
  @IsIn(['CUSTOMER', 'MERCHANT', 'COURIER'])
  role?: 'CUSTOMER' | 'MERCHANT' | 'COURIER';

  @ApiPropertyOptional({
    description: 'true = hanya penarikan REQUESTED yang lewat batas SLA (dueAt < sekarang)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true
      ? true
      : value === 'false' || value === false
        ? false
        : value,
  )
  @IsBoolean({ message: 'overdue harus true atau false.' })
  overdue?: boolean;
}
