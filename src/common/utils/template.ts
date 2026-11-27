const VAR = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

export type TemplateVars = Record<string, string | number>;

/** Render `{{nama}}` di HTML; nilai SELALU di-escape (cegah HTML/JS injection dari data user). */
export function renderHtml(template: string, vars: TemplateVars): string {
  return template.replace(VAR, (_, key: string) => escapeHtml(String(vars[key] ?? '')));
}

/** Render subjek email (teks biasa): tanpa escape HTML, tapi baris baru dibuang (header injection). */
export function renderText(template: string, vars: TemplateVars): string {
  return template
    .replace(VAR, (_, key: string) => String(vars[key] ?? ''))
    .replace(/[\r\n]+/g, ' ');
}

/** Nama variabel yang dipakai template (untuk validasi template di Fase 10). */
export function templateVariables(template: string): string[] {
  return [...new Set([...template.matchAll(VAR)].map((m) => m[1]))];
}
