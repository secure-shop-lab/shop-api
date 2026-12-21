import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { randomToken } from '../security/crypto.js';
import {
  LoginBody,
  ReauthBody,
  ResetConfirmBody,
  ResetRequestBody,
  SignupBody,
  TokenBody,
  TotpBody,
} from './auth.dto.js';
import { Auth } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { type AuthedRequest, baseCookie, clientIp, CSRF_COOKIE } from './request.js';
import { LIFETIMES, SESSION_COOKIE } from './session.service.js';

const ACCEPTED = { message: 'If the details are valid, we have sent you an email.' };

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Issues the double-submit CSRF token. Call once per page load. */
  @Get('csrf')
  csrf(@Res({ passthrough: true }) res: Response) {
    const token = randomToken();
    res.cookie(CSRF_COOKIE, token, baseCookie);
    res.setHeader('Cache-Control', 'no-store');
    return { csrfToken: token };
  }

  @Post('signup')
  @HttpCode(202)
  async signup(@Body(new ZodValidationPipe(SignupBody)) body: SignupBody, @Req() req: Request) {
    await this.auth.signup(body, clientIp(req));
    return ACCEPTED;
  }

  @Post('verify-email')
  @HttpCode(200)
  async verifyEmail(@Body(new ZodValidationPipe(TokenBody)) body: TokenBody) {
    await this.auth.verifyEmail(body.token);
    return { message: 'Email confirmed' };
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(LoginBody)) body: LoginBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { token, session } = await this.auth.login(body, clientIp(req), req.auth);
    res.cookie(SESSION_COOKIE, token, { ...baseCookie, maxAge: LIFETIMES[session.data.role].absoluteMs });
    return { role: session.data.role, mfaSetupRequired: session.data.role !== 'customer' && !session.data.mfa };
  }

  @Post('logout')
  @HttpCode(204)
  @Auth({ allowPendingMfa: true })
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.auth, clientIp(req));
    res.clearCookie(SESSION_COOKIE, baseCookie);
  }

  @Post('logout-all')
  @HttpCode(200)
  @Auth({ allowPendingMfa: true })
  async logoutAll(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const sessions = await this.auth.logoutAll(req.auth, clientIp(req));
    res.clearCookie(SESSION_COOKIE, baseCookie);
    return { sessionsEnded: sessions };
  }

  @Get('me')
  @Auth({ allowPendingMfa: true })
  me(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.auth.me(req.auth);
  }

  @Post('password-reset/request')
  @HttpCode(202)
  async requestReset(@Body(new ZodValidationPipe(ResetRequestBody)) body: ResetRequestBody, @Req() req: Request) {
    await this.auth.requestReset(body.email, clientIp(req));
    return ACCEPTED;
  }

  @Post('password-reset/confirm')
  @HttpCode(200)
  async confirmReset(
    @Body(new ZodValidationPipe(ResetConfirmBody)) body: ResetConfirmBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.confirmReset(body, clientIp(req));
    res.clearCookie(SESSION_COOKIE, baseCookie);
    return { message: 'Password changed. Please sign in.' };
  }

  @Post('2fa/setup')
  @HttpCode(200)
  @Auth({ allowPendingMfa: true })
  setupTotp(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return this.auth.startTotpSetup(req.auth);
  }

  @Post('2fa/enable')
  @HttpCode(200)
  @Auth({ allowPendingMfa: true })
  enableTotp(
    @Body(new ZodValidationPipe(TotpBody)) body: TotpBody,
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.auth.enableTotp(req.auth, body.code, clientIp(req));
  }

  @Post('reauth')
  @HttpCode(204)
  @Auth()
  async reauth(@Body(new ZodValidationPipe(ReauthBody)) body: ReauthBody, @Req() req: AuthedRequest) {
    await this.auth.reauth(req.auth, body, clientIp(req));
  }
}
