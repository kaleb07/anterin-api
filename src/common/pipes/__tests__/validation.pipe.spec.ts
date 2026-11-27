import { Type } from 'class-transformer';
import { IsEmail, IsInt, IsString, Min, MinLength, ValidateNested } from 'class-validator';
import { AppException } from '@/common/exceptions/app.exception';
import { createValidationPipe } from '../validation.pipe';

class AddressDto {
  @IsString()
  @MinLength(3)
  label!: string;
}

class SampleDto {
  @IsEmail()
  email!: string;

  @IsInt()
  @Min(1)
  qty!: number;

  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;
}

const pipe = createValidationPipe();
const meta = { type: 'body' as const, metatype: SampleDto };

async function validationError(body: unknown): Promise<AppException> {
  try {
    await pipe.transform(body, meta);
  } catch (e) {
    if (e instanceof AppException) return e;
    throw e;
  }
  throw new Error('seharusnya gagal validasi');
}

describe('createValidationPipe', () => {
  it('lolos dan mengembalikan instance DTO untuk input valid', async () => {
    const out: unknown = await pipe.transform(
      { email: 'sinta@contoh.id', qty: 2, address: { label: 'Rumah' } },
      meta,
    );
    expect(out).toBeInstanceOf(SampleDto);
  });

  it('error seragam VALIDATION_ERROR dengan field bertingkat', async () => {
    const e = await validationError({ email: 'bukan-email', qty: 0, address: { label: 'x' } });
    expect(e.getStatus()).toBe(400);
    expect(e.code).toBe('VALIDATION_ERROR');
    const fields = (e.details as { field: string }[]).map((d) => d.field).sort();
    expect(fields).toEqual(['address.label', 'email', 'qty']);
  });

  it('menolak field asing (cegah mass-assignment)', async () => {
    const e = await validationError({
      email: 'sinta@contoh.id',
      qty: 1,
      address: { label: 'Rumah' },
      role: 'ADMIN',
    });
    expect(e.details).toEqual([expect.objectContaining({ field: 'role' })]);
  });

  it('tidak memantulkan nilai input di pesan error', async () => {
    const e = await validationError({
      email: 'RahasiaSandi123',
      qty: 1,
      address: { label: 'Rumah' },
    });
    expect(JSON.stringify(e.details)).not.toContain('RahasiaSandi123');
  });
});
