import type { CookieOptions, Request } from 'express';
import type { ActiveSession } from './session.service.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Present when the request carries a valid session cookie. */
    auth?: ActiveSession;
  }
}

export const CSRF_COOKIE = '__Host-csrf';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * `__Host-` cookies must be Secure, Path=/ and have no Domain, so they cannot be
 * set or overwritten by a sibling subdomain. Browsers treat http://localhost as
 * secure, so this also works for local development.
 */
export const baseCookie: CookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

export function clientIp(req: Request): string {
  return req.ip ?? 'unknown';
}

export type AuthedRequest = Request & { auth: ActiveSession };
