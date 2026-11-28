import { renderHtml } from '@/common/utils/template';
import {
  DEFAULT_EMAIL_TEMPLATES,
  type EmailTemplateKey,
} from '@/infrastructure/mail/default-templates';
import { sanitizeTemplateHtml, unknownVariables } from '../template-sanitizer';

/** Template bawaan disalin ke DB dalam bentuk tersanitasi — isinya tidak boleh berubah makna. */
describe('template email bawaan setelah sanitasi', () => {
  it.each(Object.keys(DEFAULT_EMAIL_TEMPLATES) as EmailTemplateKey[])('%s utuh', (key) => {
    const tpl = DEFAULT_EMAIL_TEMPLATES[key];
    const clean = sanitizeTemplateHtml(tpl.html);
    expect(unknownVariables(clean, tpl.variables)).toEqual([]);
    for (const v of tpl.variables) expect(clean).toContain(`{{${v}}}`);
    expect(clean).not.toMatch(/<script|on\w+=/i);
  });

  it('blok kode OTP tetap sama (dipakai klien & test untuk membaca kode)', () => {
    const clean = sanitizeTemplateHtml(DEFAULT_EMAIL_TEMPLATES['auth.verify_email'].html);
    const html = renderHtml(clean, { name: 'Sinta', code: '482193', expiresInMinutes: '10' });
    expect(/letter-spacing:8px;font-weight:700">(\d{6})</.exec(html)?.[1]).toBe('482193');
  });
});
