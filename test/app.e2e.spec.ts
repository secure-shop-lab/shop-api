import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { ENV } from '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { REDIS } from '../src/redis/redis.module.js';

// HTTP-level tests with the database and Redis replaced by fakes.
type Fn = (...args: any[]) => any;
const fake = () => {
  let impl: Fn = () => undefined;
  const calls: unknown[][] = [];
  const f = (...args: unknown[]) => {
    calls.push(args);
    return impl(...args);
  };
  return Object.assign(f, {
    calls,
    set: (next: Fn) => (impl = next),
    reset: () => {
      calls.length = 0;
      impl = () => undefined;
    },
  });
};

describe('shop-api (e2e)', () => {
  let app: INestApplication;
  const prisma = {
    $queryRaw: fake(),
    $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
    $disconnect: async () => undefined,
    product: { findMany: fake(), count: fake(), findFirst: fake() },
  };
  const redis = { ping: fake(), disconnect: () => undefined };

  before(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENV)
      .useValue({
        NODE_ENV: 'test',
        PORT: 0,
        DATABASE_URL: 'postgresql://x',
        REDIS_URL: 'redis://x',
        APP_ORIGIN: 'http://shop.test',
        PASSWORD_PEPPER: 'x'.repeat(32),
        TOTP_ENC_KEY: Buffer.alloc(32).toString('base64'),
        SMTP_URL: 'smtp://unused:25',
        MAIL_FROM: 'test@shop.test',
      })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(REDIS)
      .useValue(redis)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });

  after(async () => {
    await app.close();
  });

  beforeEach(() => {
    [prisma.$queryRaw, prisma.product.findMany, prisma.product.count, prisma.product.findFirst, redis.ping].forEach((f) => f.reset());
  });

  it('GET /api/health/live is always ok', async () => {
    const res = await request(app.getHttpServer()).get('/api/health/live').expect(200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  it('GET /api/health/ready is ok when dependencies respond', async () => {
    prisma.$queryRaw.set(async () => [{ ok: 1 }]);
    redis.ping.set(async () => 'PONG');
    const res = await request(app.getHttpServer()).get('/api/health/ready').expect(200);
    assert.deepEqual(res.body, { status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('GET /api/health/ready returns 503 without leaking error details', async () => {
    prisma.$queryRaw.set(async () => {
      throw new Error('connection refused');
    });
    redis.ping.set(async () => 'PONG');
    const res = await request(app.getHttpServer()).get('/api/health/ready').expect(503);
    assert.deepEqual(res.body.checks, { database: 'fail', redis: 'ok' });
    assert.ok(!JSON.stringify(res.body).includes('connection refused'));
  });

  it('GET /api/products returns prices including VAT', async () => {
    prisma.product.findMany.set(async () => [
      {
        id: 'p1',
        name: 'Mug',
        slug: 'mug',
        description: 'A mug',
        images: [],
        category: { name: 'Home', slug: 'home' },
        variants: [{ id: 'v1', sku: 'MUG', size: null, colour: null, priceNetPence: 1000, vatRateBps: 2000 }],
      },
    ]);
    prisma.product.count.set(async () => 1);
    const res = await request(app.getHttpServer()).get('/api/products').expect(200);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.items[0].fromPriceGrossPence, 1200);
    assert.equal(res.body.items[0].currency, 'GBP');
  });

  it('rejects an out-of-range page size before querying', async () => {
    await request(app.getHttpServer()).get('/api/products?limit=1000').expect(400);
    assert.equal(prisma.product.findMany.calls.length, 0);
  });

  it('rejects a malformed slug before touching the database', async () => {
    await request(app.getHttpServer()).get('/api/products/DROP%20TABLE').expect(400);
    assert.equal(prisma.product.findFirst.calls.length, 0);
  });

  it('returns 404 for an unknown product', async () => {
    prisma.product.findFirst.set(async () => null);
    await request(app.getHttpServer()).get('/api/products/nope').expect(404);
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(app.getHttpServer()).get('/api/health/live');
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.match(res.headers['content-security-policy'] ?? '', /default-src 'none'/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });
});
