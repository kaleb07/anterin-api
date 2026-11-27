import type { UserRole } from '@/infrastructure/prisma/generated/enums';

/** Identitas yang ditempel ke request oleh JwtAuthGuard. */
export interface AuthUser {
  id: string;
  role: UserRole;
  /** Session (perangkat) dari refresh token yang menerbitkan access token ini. */
  sessionId: string;
}
