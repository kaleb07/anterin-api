import { randomBytes } from 'node:crypto';
import { decryptAesGcm, encryptAesGcm, randomNumericCode, safeEqual } from '../crypto';
import { newId } from '../id';
import { maskAccountNumber, maskEmail } from '../mask';
import { isIndonesianMobile, normalizeIndonesianPhone } from '../phone';
import { escapeHtml, renderHtml, renderText, templateVariables } from '../template';

describe('crypto', () => {
  const key = randomBytes(32);

  it('AES-256-GCM: roundtrip, ciphertext acak per enkripsi', () => {
    const a = encryptAesGcm(key, '1234567890');
    const b = encryptAesGcm(key, '1234567890');
    expect(a).not.toBe(b);
    expect(a).not.toContain('1234567890');
    expect(decryptAesGcm(key, a)).toBe('1234567890');
  });

  it('AES-256-GCM: data diubah / kunci salah → error', () => {
    const enc = Buffer.from(encryptAesGcm(key, 'rahasia'), 'base64');
    enc[enc.length - 1] ^= 1;
    expect(() => decryptAesGcm(key, enc.toString('base64'))).toThrow();
    expect(() => decryptAesGcm(randomBytes(32), encryptAesGcm(key, 'x'))).toThrow();
  });

  it('randomNumericCode mempertahankan nol di depan & panjang', () => {
    for (let i = 0; i < 200; i++) expect(randomNumericCode(6)).toMatch(/^\d{6}$/);
  });

  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('newId', () => {
  it('format cuid (25 char, diawali c) & unik', () => {
    const ids = new Set(Array.from({ length: 1000 }, newId));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(/^c[a-z0-9]{24}$/);
  });
});

describe('mask', () => {
  it.each([
    ['sinta@gmail.com', 's•••a@gmail.com'],
    ['ab@x.id', 'a•••b@x.id'],
    ['a@x.id', '•••@x.id'],
  ])('maskEmail(%s)', (input, out) => expect(maskEmail(input)).toBe(out));

  it('maskAccountNumber', () => expect(maskAccountNumber('7890')).toBe('••••7890'));
});

describe('normalizeIndonesianPhone', () => {
  it.each([
    ['081234567890', '+6281234567890'],
    ['+62 812-3456-7890', '+6281234567890'],
    ['6281234567890', '+6281234567890'],
    ['81234567890', '+6281234567890'],
    ['022 420 1234', '+62224201234'],
  ])('%s → %s', (input, out) => expect(normalizeIndonesianPhone(input)).toBe(out));

  it.each(['abc', '0012345', '+1 202 555 0100', '08123'])('menolak %s', (input) =>
    expect(normalizeIndonesianPhone(input)).toBeNull(),
  );

  it('isIndonesianMobile', () => {
    expect(isIndonesianMobile('+6281234567890')).toBe(true);
    expect(isIndonesianMobile('+62224201234')).toBe(false);
  });
});

describe('template', () => {
  it('renderHtml meng-escape nilai variabel (cegah HTML injection dari nama user)', () => {
    const html = renderHtml('<p>Hai {{name}}, kode {{ code }}</p>', {
      name: '<script>alert(1)</script>',
      code: 123456,
    });
    expect(html).toBe('<p>Hai &lt;script&gt;alert(1)&lt;/script&gt;, kode 123456</p>');
  });

  it('renderText membuang baris baru (header injection subjek)', () => {
    expect(renderText('Halo {{name}}', { name: 'a\r\nBcc: x@y.z' })).toBe('Halo a Bcc: x@y.z');
  });

  it('variabel tak dikenal → kosong; daftar variabel', () => {
    expect(renderHtml('{{a}}-{{b}}', { a: 'x' })).toBe('x-');
    expect(templateVariables('{{a}} {{ b }} {{a}}')).toEqual(['a', 'b']);
    expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;');
  });
});
