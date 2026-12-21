import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { Role } from '../generated/prisma/enums.js';
import { REDIS } from '../redis/redis.module.js';
import { randomToken, sha256 } from '../security/crypto.js';

export const SESSION_COOKIE = '__Host-sid';

export const LIFETIMES = {
  customer: { idleMs: 30 * 60_000, absoluteMs: 7 * 24 * 3_600_000 },
  staff: { idleMs: 15 * 60_000, absoluteMs: 8 * 3_600_000 },
  admin: { idleMs: 15 * 60_000, absoluteMs: 8 * 3_600_000 },
} as const satisfies Record<Role, { idleMs: number; absoluteMs: number }>;

export interface SessionData {
  userId: string;
  role: Role;
  /** Staff and admins: true once a TOTP or recovery code was given at login. */
  mfa: boolean;
  createdAt: number;
  lastSeenAt: number;
  absoluteExpiresAt: number;
  /** Last time the password or a TOTP code was re-entered (step-up auth). */
  reauthAt: number;
}

export interface ActiveSession {
  /** SHA-256 of the cookie value: the only form stored or logged. */
  key: string;
  data: SessionData;
}

const sessKey = (hash: string) => `sess:${hash}`;
const userSetKey = (userId: string) => `user-sess:${userId}`;

/**
 * Server-side sessions in Redis. The browser holds a 256-bit random ID; Redis
 * stores only its hash, so a Redis dump cannot be replayed as cookies.
 */
@Injectable()
export class SessionService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async create(userId: string, role: Role, mfa: boolean, now = Date.now()): Promise<{ token: string; session: ActiveSession }> {
    const token = randomToken();
    const key = sha256(token);
    const life = LIFETIMES[role];
    const data: SessionData = { userId, role, mfa, createdAt: now, lastSeenAt: now, absoluteExpiresAt: now + life.absoluteMs, reauthAt: now };
    await this.redis
      .multi()
      .set(sessKey(key), JSON.stringify(data), 'PX', life.idleMs)
      .sadd(userSetKey(userId), key)
      .pexpire(userSetKey(userId), LIFETIMES.customer.absoluteMs)
      .exec();
    return { token, session: { key, data } };
  }

  /** Looks up a session and slides its idle timeout. Returns null if expired. */
  async touch(token: string, now = Date.now()): Promise<ActiveSession | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const key = sha256(token);
    const raw = await this.redis.get(sessKey(key));
    if (!raw) return null;
    const data = JSON.parse(raw) as SessionData;
    if (now >= data.absoluteExpiresAt) {
      await this.destroy(key, data.userId);
      return null;
    }
    data.lastSeenAt = now;
    const ttl = Math.min(LIFETIMES[data.role].idleMs, data.absoluteExpiresAt - now);
    await this.redis.set(sessKey(key), JSON.stringify(data), 'PX', ttl);
    return { key, data };
  }

  async update(session: ActiveSession, patch: Partial<SessionData>): Promise<void> {
    Object.assign(session.data, patch);
    await this.redis.set(sessKey(session.key), JSON.stringify(session.data), 'KEEPTTL');
  }

  async destroy(key: string, userId: string): Promise<void> {
    await this.redis.multi().del(sessKey(key)).srem(userSetKey(userId), key).exec();
  }

  /** Ends every session of a user ("log out everywhere", password reset). */
  async destroyAll(userId: string, exceptKey?: string): Promise<number> {
    const keys = await this.redis.smembers(userSetKey(userId));
    const doomed = keys.filter((k) => k !== exceptKey);
    if (doomed.length === 0) return 0;
    await this.redis
      .multi()
      .del(...doomed.map(sessKey))
      .srem(userSetKey(userId), ...doomed)
      .exec();
    return doomed.length;
  }
}
