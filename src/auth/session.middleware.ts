import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { SESSION_COOKIE, SessionService } from './session.service.js';

/** Attaches req.auth when a valid session cookie is present. Never rejects. */
@Injectable()
export class SessionMiddleware implements NestMiddleware {
  constructor(private readonly sessions: SessionService) {}

  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) {
      const session = await this.sessions.touch(token).catch(() => null);
      if (session) req.auth = session;
    }
    next();
  }
}
