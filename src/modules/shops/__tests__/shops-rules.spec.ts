import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AppException } from '@/common/exceptions/app.exception';
import { PURPOSE_RULES, purposeFolder, purposePublicId } from '@/modules/uploads/upload-purposes';
import { likePattern } from '../shops.repository';
import { ShopsService } from '../shops.service';

describe('likePattern', () => {
  it.each([
    ['bakso', '%bakso%'],
    ['100%', '%100\\%%'],
    ['a_b', '%a\\_b%'],
    ['c:\\x', '%c:\\\\x%'],
  ])('%s → %s (wildcard dari user di-escape)', (q, out) => expect(likePattern(q)).toBe(out));
});

describe('ShopsService.toDayHours', () => {
  const svc = new ShopsService({} as never, {} as never, {} as never, {} as never);

  it('mengonversi HH:mm → menit', () => {
    expect(svc.toDayHours([{ dayOfWeek: 1, open: '08:00', close: '21:00' }])).toEqual([
      { dayOfWeek: 1, openMinute: 480, closeMinute: 1260 },
    ]);
  });

  it('menerima jadwal melewati tengah malam', () => {
    expect(svc.toDayHours([{ dayOfWeek: 5, open: '16:00', close: '02:00' }])[0]).toMatchObject({
      openMinute: 960,
      closeMinute: 120,
    });
  });

  it.each([
    [[{ dayOfWeek: 1, open: '08:00', close: '08:00' }], 'Jam buka dan tutup tidak boleh sama.'],
    [
      [
        { dayOfWeek: 1, open: '08:00', close: '12:00' },
        { dayOfWeek: 1, open: '13:00', close: '21:00' },
      ],
      'Hari ganda.',
    ],
  ])('menolak jadwal tidak valid', (hours, message) => {
    try {
      svc.toDayHours(hours);
      throw new Error('seharusnya gagal');
    } catch (e) {
      expect(e).toBeInstanceOf(AppException);
      expect(JSON.stringify((e as AppException).details)).toContain(message);
    }
  });
});

describe('upload purposes (task.md 0c)', () => {
  it('dokumen sensitif authenticated, media publik upload', () => {
    for (const p of ['TOPUP_PROOF', 'PARTNER_DOCUMENT', 'REPORT_PHOTO', 'PICKUP_PROOF'] as const) {
      expect(PURPOSE_RULES[p].delivery).toBe('authenticated');
    }
    for (const p of ['MENU_PHOTO', 'SHOP_BANNER', 'AVATAR'] as const) {
      expect(PURPOSE_RULES[p].delivery).toBe('upload');
    }
  });

  it('PDF hanya untuk dokumen; gambar JPG/PNG/WebP', () => {
    expect(PURPOSE_RULES.PARTNER_DOCUMENT.formats).toContain('pdf');
    expect(PURPOSE_RULES.MENU_PHOTO.formats).not.toContain('pdf');
    expect(PURPOSE_RULES.MENU_PHOTO.formats).not.toContain('svg');
  });

  it('peran: pelanggan tidak bisa unggah foto menu; hanya kurir bukti jemput', () => {
    expect(PURPOSE_RULES.MENU_PHOTO.roles).toEqual(['MERCHANT']);
    expect(PURPOSE_RULES.PICKUP_PROOF.roles).toEqual(['COURIER']);
    expect(PURPOSE_RULES.PARTNER_DOCUMENT.roles).not.toContain('CUSTOMER');
  });

  it('folder per environment, modul, dan purpose; public_id menambah pemilik', () => {
    expect(purposeFolder('antarin/dev', 'PARTNER_DOCUMENT')).toBe(
      'antarin/dev/partners/partner_document',
    );
    expect(purposeFolder('antarin/prod', 'MENU_PHOTO')).toBe('antarin/prod/shops/menu_photo');
    expect(purposeFolder('antarin/prod', 'CATEGORY_IMAGE')).toBe(
      'antarin/prod/shops/category_image',
    );
    expect(purposeFolder('antarin/prod', 'PICKUP_PROOF')).toBe(
      'antarin/prod/courier-jobs/pickup_proof',
    );
    expect(purposeFolder('antarin/prod', 'TRANSFER_PROOF')).toBe(
      'antarin/prod/withdrawals/transfer_proof',
    );
    expect(purposePublicId('antarin/dev', 'TOPUP_PROOF', 'cu1', 'tok')).toBe(
      'antarin/dev/topups/topup_proof/cu1/tok',
    );
  });

  it('setiap purpose punya modul = folder di src/modules', () => {
    for (const rule of Object.values(PURPOSE_RULES)) {
      expect(existsSync(join(__dirname, '..', '..', rule.module))).toBe(true);
    }
  });
});
