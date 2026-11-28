import { renderHtml } from '@/common/utils/template';
import { DEFAULT_EMAIL_TEMPLATES } from '@/infrastructure/mail/default-templates';
import { sanitizeTemplateHtml, unknownVariables } from '../template-sanitizer';

describe('sanitizeTemplateHtml', () => {
  it('membuang skrip, event handler, javascript:, iframe/form, dan CSS url()', () => {
    const dirty = `
      <p onclick="steal()">Hai {{name}}</p>
      <script>alert(1)</script>
      <a href="javascript:alert(1)">klik</a>
      <iframe src="https://evil.test"></iframe>
      <form action="https://evil.test"><input name="pw"></form>
      <div style="background:url(https://evil.test/x.png);color:#141A10">teks</div>
      <img src="https://cdn.test/logo.png" onerror="x()" alt="logo">`;
    const clean = sanitizeTemplateHtml(dirty);
    expect(clean).not.toMatch(/script|onclick|onerror|javascript:|iframe|<form|<input|url\(/i);
    expect(clean).toContain('Hai {{name}}');
    expect(clean).toContain('color:#141A10');
    expect(clean).toContain('<img src="https://cdn.test/logo.png" alt="logo" />');
  });

  it('mempertahankan email tabel bawaan (layout & placeholder tetap utuh)', () => {
    const tpl = DEFAULT_EMAIL_TEMPLATES['auth.verify_email'].html;
    const clean = sanitizeTemplateHtml(tpl);
    expect(clean).toContain('<table');
    expect(clean).toContain('{{code}}');
    expect(clean).toContain('letter-spacing:8px');
    // Nilai tetap di-escape saat render
    expect(renderHtml(clean, { name: '<b>x</b>', code: '1', expiresInMinutes: '10' })).toContain(
      '&lt;b&gt;x&lt;/b&gt;',
    );
  });

  it('variabel tidak dikenal terdeteksi', () => {
    expect(unknownVariables('Hai {{name}}, kode {{kode_otp}}', ['name', 'code'])).toEqual([
      'kode_otp',
    ]);
    expect(unknownVariables('Hai {{ name }}', ['name'])).toEqual([]);
  });
});
