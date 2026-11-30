import sanitizeHtml from 'sanitize-html';
import { templateVariables } from '@/common/utils/template';

/**
 * Allowlist HTML template (task.md Fase 10): cukup untuk email bergaya tabel + halaman legal.
 * Skrip, event handler (on*), iframe/form, `javascript:` dan CSS `url()`/`expression()` dibuang.
 */
const STYLE_VALUE = /^(?!.*(?:url|expression|javascript)\s*\().*$/i;
const STYLE_PROPS = [
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'color',
  'background',
  'background-color',
  'font',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'text-transform',
  'white-space',
  'vertical-align',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-color',
  'border-radius',
  'border-collapse',
  'width',
  'max-width',
  'min-width',
  'height',
  'display',
];

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'html',
    'head',
    'meta',
    'title',
    'body',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'td',
    'th',
    'div',
    'span',
    'p',
    'a',
    'img',
    'h1',
    'h2',
    'h3',
    'h4',
    'strong',
    'b',
    'em',
    'i',
    'u',
    'br',
    'hr',
    'ul',
    'ol',
    'li',
    'small',
    'sup',
    'sub',
    'blockquote',
    'center',
  ],
  allowedAttributes: {
    '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'role', 'lang', 'dir', 'class'],
    a: ['href', 'target', 'rel', 'title'],
    img: ['src', 'alt', 'title', 'border'],
    table: ['cellpadding', 'cellspacing', 'border'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan', 'scope'],
    meta: ['charset', 'name', 'content'],
  },
  allowedSchemes: ['https', 'http', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['https', 'http', 'data'] },
  allowProtocolRelative: false,
  allowedStyles: { '*': Object.fromEntries(STYLE_PROPS.map((p) => [p, [STYLE_VALUE]])) },
  // Placeholder {{var}} dibiarkan apa adanya (tidak dianggap tag).
  disallowedTagsMode: 'discard',
};

export function sanitizeTemplateHtml(html: string): string {
  return sanitizeHtml(html, OPTIONS);
}

/** Variabel yang dipakai tapi tidak diizinkan template ini. */
export function unknownVariables(text: string, allowed: readonly string[]): string[] {
  return templateVariables(text).filter((v) => !allowed.includes(v));
}

/** Contoh data untuk pratinjau & email uji (A10c). */
export const SAMPLE_VARS: Record<string, string> = {
  name: 'Sinta Rahma',
  code: '482193',
  expiresInMinutes: '10',
  newEmailMasked: 's***@email.com',
  partnerLabel: 'Warung',
  missing: '• Foto KTP\n• Rekening pencairan',
  fixes: '• Foto KTP buram\n• Nomor rekening tidak sesuai',
  amount: 'Rp100.123',
  reason: 'Bukti transfer tidak terbaca.',
  bank: 'BCA ••••7890',
  referenceNumber: 'BCA-REF-0001',
  title: 'Laporan kendala disetujui',
  message: 'Refund Rp16.000 sudah masuk ke saldo.',
};

export function sampleFor(variables: readonly string[]): Record<string, string> {
  return Object.fromEntries(variables.map((v) => [v, SAMPLE_VARS[v] ?? `[${v}]`]));
}
