import { BadRequestException, ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import { AuditService } from '../audit/audit.service.js';
import { ENV, type Env } from '../config/env.js';
import type { Role } from '../generated/prisma/enums.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS } from '../redis/redis.module.js';
import { decrypt, encrypt, randomToken, sha256 } from '../security/crypto.js';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from '../security/totp.js';
import type { LoginBody, ReauthBody, ResetConfirmBody, SignupBody } from './auth.dto.js';
import { PasswordService } from './password.service.js';
import { RateLimitService } from './rate-limit.service.js';
import { type ActiveSession, SessionService } from './session.service.js';

const VERIFY_TTL_MS = 24 * 3_600_000;
const RESET_TTL_MS = 30 * 60_000;
const RECOVERY_CODE_COUNT = 10;

/** One message for every login failure, so responses reveal nothing. */
export const INVALID_LOGIN = 'Invalid email or password';

export interface LoginResult {
  token: string;
  session: ActiveSession;
}

export interface Me {
  id: string;
  email: string;
  role: Role;
  emailVerified: boolean;
  mfa: { enabled: boolean; satisfied: boolean };
}

const normaliseRecoveryCode = (c: string) => c.replace('-', '').toUpperCase();

@Injectable()
export class AuthService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly limits: RateLimitService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- sign-up

  /** Same response whether or not the email is taken (no account enumeration). */
  async signup({ email, password }: SignupBody, ip: string): Promise<void> {
    await this.limits.hit('signup-ip', ip, 3, 3600);
    await this.limits.hit('signup-email', email, 3, 3600);

    // Hash in both branches so response time does not reveal which ran.
    const passwordHash = await this.passwords.hash(password);
    const existing = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      await this.mail.accountExists(email);
      return;
    }
    const user = await this.prisma.user.create({ data: { email, passwordHash } });
    const token = await this.issueToken(user.id, 'email_verify', VERIFY_TTL_MS);
    await this.mail.verifyEmail(email, token);
  }

  async verifyEmail(token: string): Promise<void> {
    const row = await this.consumeToken(token, 'email_verify');
    await this.prisma.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date() } });
  }

  // ------------------------------------------------------------------ login

  async login(body: LoginBody, ip: string, currentSession?: ActiveSession): Promise<LoginResult> {
    await this.limits.hit('login-ip', ip, 10, 60);
    await this.limits.assertLoginAllowed(body.email);

    const user = await this.prisma.user.findUnique({ where: { email: body.email } });
    const passwordOk = await this.passwords.verify(user?.passwordHash ?? null, body.password);
    if (!user || !passwordOk) {
      await this.failLogin(body.email, ip, user?.id);
    }
    // `user` is non-null past this point; failLogin always throws.
    const u = user!;

    // Second factor: required for anyone who has TOTP enabled.
    let mfa = false;
    if (u.totpEnabledAt && u.totpSecretEnc) {
      if (!body.totp && !body.recoveryCode) {
        throw new UnauthorizedException({ message: 'Enter the code from your authenticator app', code: 'mfa_code_required' });
      }
      const ok = body.totp
        ? await this.checkTotp(u.id, u.totpSecretEnc, body.totp)
        : await this.useRecoveryCode(u.id, body.recoveryCode!, ip);
      if (!ok) await this.failLogin(body.email, ip, u.id);
      mfa = true;
    }
    // Staff and admins without TOTP get a restricted session that can only set it up.

    await this.limits.clearLoginFailures(body.email);
    if (this.passwords.needsRehash(u.passwordHash)) {
      await this.prisma.user.update({ where: { id: u.id }, data: { passwordHash: await this.passwords.hash(body.password) } });
    }
    // New session ID on every login (prevents session fixation).
    if (currentSession) await this.sessions.destroy(currentSession.key, currentSession.data.userId);
    const created = await this.sessions.create(u.id, u.role, mfa);
    await this.audit.record('login.success', { actorId: u.id, ip, detail: { mfa } });
    return created;
  }

  private async failLogin(email: string, ip: string, userId?: string): Promise<never> {
    await this.limits.recordLoginFailure(email);
    await this.audit.record('login.failure', { actorId: userId ?? null, ip });
    throw new UnauthorizedException(INVALID_LOGIN);
  }

  async logout(session: ActiveSession, ip: string): Promise<void> {
    await this.sessions.destroy(session.key, session.data.userId);
    await this.audit.record('logout', { actorId: session.data.userId, ip });
  }

  async logoutAll(session: ActiveSession, ip: string): Promise<number> {
    const count = await this.sessions.destroyAll(session.data.userId);
    await this.audit.record('logout.all', { actorId: session.data.userId, ip, detail: { sessions: count } });
    return count;
  }

  async me(session: ActiveSession): Promise<Me> {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: session.data.userId } });
    return {
      id: u.id,
      email: u.email,
      role: u.role,
      emailVerified: u.emailVerifiedAt !== null,
      mfa: { enabled: u.totpEnabledAt !== null, satisfied: session.data.mfa },
    };
  }

  // --------------------------------------------------------- password reset

  /** Same response whether or not the account exists. */
  async requestReset(email: string, ip: string): Promise<void> {
    await this.limits.hit('reset-ip', ip, 3, 3600);
    await this.limits.hit('reset-email', email, 3, 3600);
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (!user) return;
    // Only the newest link works.
    await this.prisma.authToken.updateMany({
      where: { userId: user.id, type: 'password_reset', usedAt: null },
      data: { usedAt: new Date() },
    });
    const token = await this.issueToken(user.id, 'password_reset', RESET_TTL_MS);
    await this.mail.passwordReset(email, token);
  }

  async confirmReset({ token, password }: ResetConfirmBody, ip: string): Promise<void> {
    await this.limits.hit('reset-confirm-ip', ip, 10, 3600);
    const row = await this.consumeToken(token, 'password_reset');
    const user = await this.prisma.user.update({
      where: { id: row.userId },
      // Following the emailed link also proves ownership of the address.
      data: { passwordHash: await this.passwords.hash(password), passwordChangedAt: new Date(), emailVerifiedAt: new Date() },
    });
    await this.sessions.destroyAll(user.id);
    await this.limits.clearLoginFailures(user.email);
    await this.audit.record('password.reset', { actorId: user.id, ip });
    await this.mail.passwordChanged(user.email);
  }

  // ----------------------------------------------------- two-factor (TOTP)

  async startTotpSetup(session: ActiveSession): Promise<{ secret: string; otpauthUri: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.data.userId } });
    if (user.totpEnabledAt) throw new ConflictException('Two-factor authentication is already on');
    const secret = newTotpSecret();
    // Held for 10 minutes until confirmed with a code; encrypted even in Redis.
    await this.redis.set(`totp-pending:${user.id}`, encrypt(secret, this.env.TOTP_ENC_KEY), 'EX', 600);
    return { secret, otpauthUri: otpauthUri(secret, user.email) };
  }

  async enableTotp(session: ActiveSession, code: string, ip: string): Promise<{ recoveryCodes: string[] }> {
    const userId = session.data.userId;
    const pending = await this.redis.get(`totp-pending:${userId}`);
    if (!pending) throw new BadRequestException('Start set-up again');
    const ok = await this.checkTotp(userId, pending, code);
    if (!ok) throw new BadRequestException('That code is not valid. Check your device clock and try again.');

    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const raw = base32Encode(randomBytes(7)).slice(0, 10);
      return `${raw.slice(0, 5)}-${raw.slice(5)}`;
    });
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { totpSecretEnc: pending, totpEnabledAt: new Date() } }),
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({ data: recoveryCodes.map((c) => ({ userId, codeHash: sha256(normaliseRecoveryCode(c)) })) }),
    ]);
    await this.redis.del(`totp-pending:${userId}`);
    // End other sessions: they were created without the second factor.
    await this.sessions.destroyAll(userId, session.key);
    await this.sessions.update(session, { mfa: true, reauthAt: Date.now() });
    await this.audit.record('mfa.enabled', { actorId: userId, ip });
    return { recoveryCodes };
  }

  /** Step-up authentication before sensitive actions. */
  async reauth(session: ActiveSession, body: ReauthBody, ip: string): Promise<void> {
    await this.limits.hit('reauth', session.data.userId, 5, 300);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: session.data.userId } });
    const ok =
      user.totpEnabledAt && user.totpSecretEnc && body.totp
        ? await this.checkTotp(user.id, user.totpSecretEnc, body.totp)
        : body.password !== undefined && (await this.passwords.verify(user.passwordHash, body.password));
    if (!ok) throw new UnauthorizedException('That did not match');
    await this.sessions.update(session, { reauthAt: Date.now() });
    await this.audit.record('reauth', { actorId: user.id, ip });
  }

  // ---------------------------------------------------------------- helpers

  private async checkTotp(userId: string, secretEnc: string, code: string): Promise<boolean> {
    const step = verifyTotp(decrypt(secretEnc, this.env.TOTP_ENC_KEY), code);
    // Each code works once, even within its 30-second window.
    return step !== null && (await this.limits.claimTotpStep(userId, step));
  }

  private async useRecoveryCode(userId: string, code: string, ip: string): Promise<boolean> {
    const { count } = await this.prisma.recoveryCode.updateMany({
      where: { userId, codeHash: sha256(normaliseRecoveryCode(code)), usedAt: null },
      data: { usedAt: new Date() },
    });
    if (count === 1) await this.audit.record('mfa.recovery_code_used', { actorId: userId, ip });
    return count === 1;
  }

  private async issueToken(userId: string, type: 'email_verify' | 'password_reset', ttlMs: number): Promise<string> {
    const token = randomToken();
    await this.prisma.authToken.create({
      data: { userId, type, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) },
    });
    return token;
  }

  /** Marks a token used, atomically, so it works exactly once. */
  private async consumeToken(token: string, type: 'email_verify' | 'password_reset') {
    const tokenHash = sha256(token);
    const { count } = await this.prisma.authToken.updateMany({
      where: { tokenHash, type, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (count !== 1) throw new BadRequestException('This link is invalid or has expired');
    return this.prisma.authToken.findUniqueOrThrow({ where: { tokenHash } });
  }
}
