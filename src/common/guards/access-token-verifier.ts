import type { AuthUser } from '@/common/types/auth-user';

/** Disediakan modul auth; guard di `common` tidak bergantung langsung ke modul domain. */
export const ACCESS_TOKEN_VERIFIER = Symbol('ACCESS_TOKEN_VERIFIER');

export interface AccessTokenVerifier {
  /** Kembalikan identitas user, atau null bila token tidak valid/kedaluwarsa/dicabut. */
  verify(token: string): Promise<AuthUser | null>;
}
