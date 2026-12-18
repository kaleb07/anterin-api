import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { CurrentUser, Public, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { IsTrimmedString } from '@/common/validators';
import { TemplateKind } from '@/infrastructure/prisma/generated/enums';
import { TemplatesService } from './templates.service';

/** HTML template dibatasi 200 KB. */
const MAX_HTML = 200_000;

export class TemplatesQueryDto {
  @ApiPropertyOptional({ enum: TemplateKind, description: 'Semua / Email / Halaman legal / Push' })
  @IsOptional()
  @IsIn(Object.values(TemplateKind))
  kind?: TemplateKind;
}

export class CreatePageDto {
  @ApiProperty({ example: 'refund-policy', description: 'Slug halaman (huruf kecil, angka, -)' })
  @Matches(/^[a-z0-9][a-z0-9-]{2,39}$/, {
    message: 'Key 3–40 karakter: huruf kecil, angka, tanda -.',
  })
  key!: string;

  @ApiProperty() @IsTrimmedString(2, 80) title!: string;

  @ApiPropertyOptional() @IsOptional() @IsTrimmedString(1, 300) description?: string;

  @ApiProperty() @IsString() @MaxLength(MAX_HTML) html!: string;
}

export class SaveDraftDto {
  @ApiPropertyOptional() @IsOptional() @IsTrimmedString(2, 80) title?: string;

  @ApiPropertyOptional({ description: 'Catatan internal — tidak dikirim ke pengguna' })
  @IsOptional()
  @IsTrimmedString(0, 300)
  description?: string;

  @ApiPropertyOptional({
    description: 'Wajib untuk email; boleh memakai variabel. Disarankan ≤ 78 karakter.',
  })
  @IsOptional()
  @IsTrimmedString(1, 150)
  subject?: string;

  @ApiProperty({ description: 'HTML — disanitasi (allowlist tag/atribut) sebelum disimpan' })
  @IsString()
  @MaxLength(MAX_HTML)
  html!: string;
}

export class PublishDto {
  @ApiPropertyOptional({ description: 'Kosong = terbitkan draf; isi = kembalikan ke versi lama' })
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;
}

export class PreviewDto {
  @ApiPropertyOptional({ description: 'Isi yang sedang diketik (belum disimpan)' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_HTML)
  html?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) subject?: string;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) version?: number;

  @ApiPropertyOptional({ description: 'Ganti data contoh, mis. { "name": "Raka" }' })
  @IsOptional()
  @IsObject()
  data?: Record<string, string>;
}

const CUID = new ParseCuidPipe();

@ApiTags('admin / template')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/templates')
export class AdminTemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  @ApiOperation({ summary: 'Daftar template (A10) + jumlah per jenis' })
  list(@Query() q: TemplatesQueryDto) {
    return this.templates.list(q.kind);
  }

  @Post()
  @ApiOperation({
    summary: '"Template baru" — halaman legal (template email mengikuti kunci di kode)',
  })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreatePageDto) {
    return this.templates.createPage(u.id, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detail (A10b): versi aktif, draf, riwayat versi, variabel' })
  detail(@Param('id', CUID) id: string) {
    return this.templates.detail(id);
  }

  @Get(':id/versions/:version')
  @ApiOperation({ summary: 'Isi versi lama' })
  version(@Param('id', CUID) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.templates.getVersion(id, version);
  }

  @Put(':id/draft')
  @ApiOperation({ summary: '"Simpan draf" — HTML disanitasi, variabel tidak dikenal ditolak' })
  saveDraft(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string, @Body() dto: SaveDraftDto) {
    return this.templates.saveDraft(u.id, id, dto);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Terbitkan" draf, atau kembalikan versi lama (tercatat di audit log)' })
  publish(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string, @Body() dto: PublishDto) {
    return this.templates.publish(u.id, id, dto.version);
  }

  @Post(':id/preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pratinjau dengan data contoh (A10c/A10d)' })
  preview(@Param('id', CUID) id: string, @Body() dto: PreviewDto) {
    return this.templates.preview(id, dto);
  }

  @Post(':id/test-email')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: '"Kirim email uji" ke email admin (draf bila ada, lewat Brevo)' })
  sendTest(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string, @Body() dto: PublishDto) {
    return this.templates.sendTest(u.id, id, dto.version);
  }
}

@ApiTags('halaman')
@Controller('pages')
export class PagesController {
  constructor(private readonly templates: TemplatesService) {}

  @Public()
  @Get(':key')
  @ApiOperation({ summary: 'Halaman legal publik (12h): terms, privacy, partner-terms, …' })
  page(@Param('key') key: string) {
    return this.templates.page(key);
  }
}
