import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Role } from '../generated/prisma/enums.js';

export interface AuthOptions {
  /** Roles allowed. Omit to allow any signed-in user. */
  roles?: Role[];
  /** Let staff and admins in before they finish TOTP (2FA set-up, logout). */
  allowPendingMfa?: boolean;
  /** Require the password or a TOTP code within the last 5 minutes. */
  recentAuth?: boolean;
}

export const RECENT_AUTH_MS = 5 * 60_000;
const AUTH_OPTIONS = 'auth:options';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const opts = this.reflector.getAllAndOverride<AuthOptions>(AUTH_OPTIONS, [ctx.getHandler(), ctx.getClass()]) ?? {};
    const req = ctx.switchToHttp().getRequest<Request>();
    const session = req.auth;
    if (!session) throw new UnauthorizedException('Sign in required');

    const { role, mfa, reauthAt } = session.data;
    if (role !== 'customer' && !mfa && !opts.allowPendingMfa) {
      throw new ForbiddenException({ message: 'Two-factor authentication required', code: 'mfa_required' });
    }
    if (opts.roles && !opts.roles.includes(role)) {
      throw new ForbiddenException('Not allowed');
    }
    if (opts.recentAuth && Date.now() - reauthAt > RECENT_AUTH_MS) {
      throw new ForbiddenException({ message: 'Please confirm your password', code: 'reauth_required' });
    }
    return true;
  }
}

/** `@Auth()` any signed-in user; `@Auth({ roles: ['admin'], recentAuth: true })` and so on. */
export const Auth = (opts: AuthOptions = {}) => applyDecorators(SetMetadata(AUTH_OPTIONS, opts), UseGuards(AuthGuard));
