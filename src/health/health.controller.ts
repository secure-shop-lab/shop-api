import { Controller, Get, HttpCode, Inject, ServiceUnavailableException } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { PrismaService } from '../prisma/prisma.service.js';
import { REDIS } from '../redis/redis.module.js';

type Check = 'ok' | 'fail';

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  // Liveness: the process is running. Never checks dependencies, so a database
  // outage does not make Kubernetes restart every pod.
  @Get('live')
  @HttpCode(200)
  live() {
    return { status: 'ok' };
  }

  // Readiness: the pod can serve traffic. Returns 503 when a dependency is down.
  @Get('ready')
  async ready() {
    const [database, redis] = await Promise.all([
      this.check(() => this.prisma.$queryRaw`SELECT 1`),
      this.check(() => this.redis.ping()),
    ]);
    const body = { status: database === 'ok' && redis === 'ok' ? 'ok' : 'fail', checks: { database, redis } };
    if (body.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }

  private async check(fn: () => Promise<unknown>): Promise<Check> {
    try {
      await withTimeout(fn(), 1000);
      return 'ok';
    } catch {
      return 'fail';
    }
  }
}
