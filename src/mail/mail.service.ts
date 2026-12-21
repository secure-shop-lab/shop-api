import { Inject, Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { ENV, type Env } from '../config/env.js';

// Phase 2 sends mail directly over SMTP (Mailpit locally). Phase 5 moves
// sending to shop-worker behind the event stream.
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly transport: Transporter;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.transport = nodemailer.createTransport(env.SMTP_URL);
  }

  private link(path: string, token: string): string {
    return `${this.env.APP_ORIGIN}${path}?token=${encodeURIComponent(token)}`;
  }

  private async send(to: string, subject: string, text: string): Promise<void> {
    try {
      await this.transport.sendMail({ from: this.env.MAIL_FROM, to, subject, text });
    } catch (err) {
      // Never fail the request (that would reveal whether an account exists);
      // never log the address or the token.
      this.logger.error(`Mail delivery failed: ${(err as Error).message}`);
    }
  }

  verifyEmail(to: string, token: string) {
    return this.send(to, 'Confirm your email address',
      `Confirm your email address to finish setting up your account:\n\n${this.link('/verify-email', token)}\n\nThis link expires in 24 hours. If you did not sign up, ignore this email.`);
  }

  accountExists(to: string) {
    return this.send(to, 'You already have an account',
      `Someone tried to create an account with this email address, but you already have one.\n\nSign in: ${this.env.APP_ORIGIN}/login\nForgotten your password? ${this.env.APP_ORIGIN}/reset-password\n\nIf this was not you, you can ignore this email.`);
  }

  passwordReset(to: string, token: string) {
    return this.send(to, 'Reset your password',
      `Use this link to choose a new password:\n\n${this.link('/reset-password', token)}\n\nThis link expires in 30 minutes and works once. If you did not ask for this, ignore this email; your password is unchanged.`);
  }

  passwordChanged(to: string) {
    return this.send(to, 'Your password was changed',
      `Your password was just changed and you were signed out everywhere.\n\nIf this was not you, reset your password now: ${this.env.APP_ORIGIN}/reset-password`);
  }
}
