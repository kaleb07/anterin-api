/**
 * Kode error stabil yang dikonsumsi FE (`{ code, message, details }`).
 * Tambahkan kode domain di sini agar terdokumentasi di satu tempat.
 */
export const ErrorCode = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  REQUEST_TIMEOUT: 'REQUEST_TIMEOUT',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  UNPROCESSABLE_ENTITY: 'UNPROCESSABLE_ENTITY',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Kode & pesan default per HTTP status untuk exception yang tidak membawa kode sendiri. */
export const DEFAULT_ERRORS: Record<number, { code: string; message: string }> = {
  400: { code: ErrorCode.BAD_REQUEST, message: 'Permintaan tidak valid.' },
  401: { code: ErrorCode.UNAUTHORIZED, message: 'Silakan masuk terlebih dahulu.' },
  403: { code: ErrorCode.FORBIDDEN, message: 'Kamu tidak punya akses ke sumber ini.' },
  404: { code: ErrorCode.NOT_FOUND, message: 'Data tidak ditemukan.' },
  405: { code: ErrorCode.METHOD_NOT_ALLOWED, message: 'Metode tidak diizinkan.' },
  408: { code: ErrorCode.REQUEST_TIMEOUT, message: 'Permintaan terlalu lama, coba lagi.' },
  409: { code: ErrorCode.CONFLICT, message: 'Terjadi konflik data, coba lagi.' },
  413: { code: ErrorCode.PAYLOAD_TOO_LARGE, message: 'Ukuran data terlalu besar.' },
  415: { code: ErrorCode.UNSUPPORTED_MEDIA_TYPE, message: 'Format data tidak didukung.' },
  422: { code: ErrorCode.UNPROCESSABLE_ENTITY, message: 'Data tidak dapat diproses.' },
  429: {
    code: ErrorCode.TOO_MANY_REQUESTS,
    message: 'Terlalu banyak permintaan, coba lagi nanti.',
  },
  500: { code: ErrorCode.INTERNAL_ERROR, message: 'Terjadi kesalahan pada server.' },
  503: { code: ErrorCode.SERVICE_UNAVAILABLE, message: 'Layanan sedang tidak tersedia.' },
};

export function defaultErrorFor(status: number): { code: string; message: string } {
  return (
    DEFAULT_ERRORS[status] ??
    (status >= 500
      ? DEFAULT_ERRORS[500]
      : { code: ErrorCode.BAD_REQUEST, message: 'Permintaan tidak valid.' })
  );
}
