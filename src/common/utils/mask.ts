/** `sinta@gmail.com` → `s•••a@gmail.com` (format sama dengan layar 00a/00c). */
export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 1) return `•••${email.slice(Math.max(at, 0))}`;
  return `${email.charAt(0)}•••${email.slice(at - 1)}`;
}

/** `1234567890` → `••••7890`. */
export function maskAccountNumber(last4: string): string {
  return `••••${last4}`;
}

/** `+6281234567890` → `+62812•••••890`. */
export function maskPhone(phone: string): string {
  if (phone.length <= 8) return '•••';
  return `${phone.slice(0, 6)}${'•'.repeat(phone.length - 9)}${phone.slice(-3)}`;
}
