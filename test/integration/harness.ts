// Shared set-up for integration tests: the real app against a real Postgres
// and Redis. Only email delivery is replaced, so tests can read the links.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import { MailService } from '../../src/mail/mail.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { REDIS } from '../../src/redis/redis.module.js';

export const ORIGIN = 'http://shop.test';

export interface SentMail {
  kind: 'verifyEmail' | 'accountExists' | 'passwordReset' | 'passwordChanged';
  to: string;
  token?: string;
}

export class CapturingMail {
  sent: SentMail[] = [];
  async verifyEmail(to: string, token: string) { this.sent.push({ kind: 'verifyEmail', to, token }); }
  async accountExists(to: string) { this.sent.push({ kind: 'accountExists', to }); }
  async passwordReset(to: string, token: string) { this.sent.push({ kind: 'passwordReset', to, token }); }
  async passwordChanged(to: string) { this.sent.push({ kind: 'passwordChanged', to }); }
  last(kind: SentMail['kind'], to: string): SentMail | undefined {
    return [...this.sent].reverse().find((m) => m.kind === kind && m.to === to);
  }
}

export interface Harness {
  app: INestApplication;
  server: Server;
  prisma: PrismaService;
  redis: import('ioredis').Redis;
  mail: CapturingMail;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export function integrationEnabled(): boolean {
  return Boolean(process.env.TEST_DATABASE_URL && process.env.TEST_REDIS_URL);
}

export async function createHarness(): Promise<Harness> {
  const env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    REDIS_URL: process.env.TEST_REDIS_URL,
    APP_ORIGIN: ORIGIN,
    PASSWORD_PEPPER: randomBytes(32).toString('hex'),
    TOTP_ENC_KEY: randomBytes(32).toString('base64'),
    SMTP_URL: 'smtp://unused:25',
  });
  const mail = new CapturingMail();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(env)
    .overrideProvider(MailService)
    .useValue(mail)
    .compile();
  const app = moduleRef.createNestApplication({ logger: ['error'] });
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  const redis = app.get(REDIS);
  return {
    app,
    server: app.getHttpServer(),
    prisma,
    redis,
    mail,
    async reset() {
      await prisma.$executeRawUnsafe(
        'TRUNCATE users, addresses, auth_tokens, recovery_codes, audit_log, carts, cart_items RESTART IDENTITY CASCADE',
      );
      await redis.flushdb();
      mail.sent = [];
    },
    async close() {
      await app.close();
    },
  };
}

let ipCounter = 1;

/**
 * A browser-like client. Keeps cookies itself (superagent's jar will not send
 * Secure cookies over plain HTTP), sends the Origin header and the CSRF token,
 * and uses its own client IP so rate limits do not leak between tests.
 */
export class Client {
  cookies = new Map<string, string>();
  csrf?: string;
  readonly ip = `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

  constructor(private readonly server: Server) {}

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private store(res: request.Response): void {
    const set = res.headers['set-cookie'] as unknown as string[] | undefined;
    for (const c of set ?? []) {
      const [pair] = c.split(';');
      const [name, ...rest] = pair!.split('=');
      const value = rest.join('=');
      if (/expires=Thu, 01 Jan 1970/i.test(c) || value === '') this.cookies.delete(name!);
      else this.cookies.set(name!, value);
    }
  }

  async init(): Promise<this> {
    const res = await request(this.server).get('/api/auth/csrf').set('X-Forwarded-For', this.ip);
    this.store(res);
    this.csrf = res.body.csrfToken;
    return this;
  }

  async get(path: string): Promise<request.Response> {
    const res = await request(this.server).get(path).set('X-Forwarded-For', this.ip).set('Cookie', this.cookieHeader());
    this.store(res);
    return res;
  }

  private async send(method: 'post' | 'patch' | 'delete', path: string, body?: object): Promise<request.Response> {
    let req = request(this.server)[method](path).set('X-Forwarded-For', this.ip).set('Origin', ORIGIN).set('Cookie', this.cookieHeader());
    if (this.csrf) req = req.set('X-CSRF-Token', this.csrf);
    const res = body ? await req.send(body) : await req;
    this.store(res);
    return res;
  }

  post(path: string, body?: object) { return this.send('post', path, body); }
  patch(path: string, body?: object) { return this.send('patch', path, body); }
  delete(path: string) { return this.send('delete', path); }

  get sessionToken(): string | undefined {
    return this.cookies.get('__Host-sid');
  }
}
