import { type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { ENV, type Env } from '../config/env.js';
import { safeEqual } from '../security/crypto.js';
import { CSRF_COOKIE, CSRF_HEADER } from './request.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard for state-changing requests. Two independent checks:
 * 1. Origin must be this site (blocks cross-site form posts and fetches).
 * 2. Double-submit token: the X-CSRF-Token header must equal the __Host-csrf
 *    cookie, which another site can neither read nor set.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: Env) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) return true;

    if (req.get('origin') !== this.env.APP_ORIGIN) {
      throw new ForbiddenException('Cross-site request blocked');
    }
    const cookie = req.cookies?.[CSRF_COOKIE] as string | undefined;
    const header = req.get(CSRF_HEADER);
    if (!cookie || !header || !safeEqual(cookie, header)) {
      throw new ForbiddenException('Missing or invalid CSRF token');
    }
    return true;
  }
}
