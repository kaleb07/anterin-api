import { type ExecutionContext, SetMetadata, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from '@/common/types/auth-user';
import type { UserRole } from '@/infrastructure/prisma/generated/enums';

export const IS_PUBLIC_KEY = 'isPublic';
export const ROLES_KEY = 'roles';

/** Endpoint tanpa autentikasi (default semua endpoint WAJIB login). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Batasi endpoint ke role tertentu (dicek RolesGuard). */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

export type AuthedRequest = Request & { user?: AuthUser };

/** User yang sedang login. */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
  if (!user) throw new Error('CurrentUser dipakai di endpoint publik');
  return user;
});
