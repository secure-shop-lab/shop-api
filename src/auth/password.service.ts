import { Inject, Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { ENV, type Env } from '../config/env.js';

// OWASP baseline for Argon2id: 19 MiB memory, 2 iterations, 1 lane.
export const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

@Injectable()
export class PasswordService {
  private readonly secret: Buffer;
  // Verified against when an account does not exist, so a login for an unknown
  // email takes as long as one for a known email.
  private dummyHash: Promise<string>;

  constructor(@Inject(ENV) env: Env) {
    this.secret = Buffer.from(env.PASSWORD_PEPPER);
    this.dummyHash = this.hash('not-a-real-password-just-for-timing');
  }

  hash(password: string): Promise<string> {
    return argon2.hash(password, { ...ARGON2_OPTIONS, secret: this.secret });
  }

  async verify(hash: string | null, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash ?? (await this.dummyHash), password, { secret: this.secret });
    } catch {
      return false;
    }
  }

  /** True when the stored hash uses weaker parameters than today's. */
  needsRehash(hash: string): boolean {
    return argon2.needsRehash(hash, ARGON2_OPTIONS);
  }
}
