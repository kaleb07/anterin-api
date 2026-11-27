/** Angka kebijakan auth — sumber: task.md (aturan keamanan wajib) & desain layar 00/00a/00c. */
export const AuthPolicy = {
  OTP_LENGTH: 6,
  OTP_TTL_SEC: 10 * 60,
  OTP_MAX_ATTEMPTS: 5,
  OTP_RESEND_COOLDOWN_SEC: 45,
  OTP_SEND_QUOTA: 3,
  OTP_SEND_WINDOW_SEC: 15 * 60,

  /** Layar 00: "Sisa 4 percobaan sebelum akun dikunci 15 menit". */
  LOGIN_MAX_FAILURES: 5,
  LOGIN_LOCK_SEC: 15 * 60,
  /** task.md: login 5/menit/IP+email. */
  LOGIN_RATE_LIMIT: 5,
  LOGIN_RATE_WINDOW_SEC: 60,

  RESET_TOKEN_TTL_SEC: 10 * 60,
  PASSWORD_CHANGE_RATE_LIMIT: 5,
  PASSWORD_CHANGE_WINDOW_SEC: 15 * 60,
} as const;

export const REFRESH_COOKIE = 'refresh_token';
/** Cookie hanya dikirim ke endpoint auth (refresh/logout), bukan ke seluruh API. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';
