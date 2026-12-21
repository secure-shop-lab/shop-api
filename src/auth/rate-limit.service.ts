import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.module.js';
import { sha256 } from '../security/crypto.js';

export class TooManyRequests extends HttpException {
  constructor(retryAfterSeconds: number) {
    super({ message: 'Too many attempts. Please wait and try again.', retryAfterSeconds }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

/**
 * Counters in Redis, shared by every API pod. Identifiers such as emails are
 * hashed before use as keys, so Redis holds no personal data.
 */
@Injectable()
export class RateLimitService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Fixed-window limit: throws 429 when more than `max` hits in `windowSeconds`. */
  async hit(bucket: string, id: string, max: number, windowSeconds: number): Promise<void> {
    const key = `rl:${bucket}:${sha256(id)}`;
    const [[, count], [, ttl]] = (await this.redis.multi().incr(key).ttl(key).exec()) as [[null, number], [null, number]];
    if (ttl < 0) await this.redis.expire(key, windowSeconds);
    if (count > max) throw new TooManyRequests(ttl > 0 ? ttl : windowSeconds);
  }

  // ---- login failures per account: growing delay, not a hard lockout ----

  private failKey(email: string) {
    return `lf:${sha256(email)}`;
  }

  /** Throws 429 while an account is in its delay period. */
  async assertLoginAllowed(email: string): Promise<void> {
    const lockedMs = await this.redis.pttl(`${this.failKey(email)}:lock`);
    if (lockedMs > 0) throw new TooManyRequests(Math.ceil(lockedMs / 1000));
  }

  /** After 5 failures: 1 s, 2 s, 4 s ... capped at 15 minutes. */
  async recordLoginFailure(email: string): Promise<void> {
    const key = this.failKey(email);
    const failures = await this.redis.incr(key);
    await this.redis.expire(key, 15 * 60);
    if (failures >= 5) {
      const delayMs = Math.min(2 ** (failures - 5) * 1000, 15 * 60_000);
      await this.redis.set(`${key}:lock`, '1', 'PX', delayMs);
    }
  }

  async clearLoginFailures(email: string): Promise<void> {
    const key = this.failKey(email);
    await this.redis.del(key, `${key}:lock`);
  }

  /** Records a TOTP step as used; false if it was already used (replay). */
  async claimTotpStep(userId: string, step: number): Promise<boolean> {
    const ok = await this.redis.set(`totp-used:${userId}:${step}`, '1', 'EX', 120, 'NX');
    return ok === 'OK';
  }
}
