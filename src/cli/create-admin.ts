// Creates an admin account, or promotes an existing one. There is no sign-up
// path to admin. Run as a one-off Kubernetes Job or `docker compose run`.
//
//   ADMIN_EMAIL=owner@example.com ADMIN_PASSWORD=... node dist/cli/create-admin.js
//
// The admin must set up TOTP at first sign-in before any admin action works.
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { z } from 'zod';
import { ARGON2_OPTIONS, PASSWORD_MAX, PASSWORD_MIN } from '../auth/password.service.js';
import { PrismaClient } from '../generated/prisma/client.js';

const Input = z.object({
  DATABASE_URL: z.string().startsWith('postgresql://'),
  PASSWORD_PEPPER: z.string().min(32),
  ADMIN_EMAIL: z.email().transform((e) => e.trim().toLowerCase()),
  ADMIN_PASSWORD: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
});

async function main(): Promise<void> {
  const parsed = Input.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid input: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  }
  const env = parsed.data;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
  try {
    const passwordHash = await argon2.hash(env.ADMIN_PASSWORD, { ...ARGON2_OPTIONS, secret: Buffer.from(env.PASSWORD_PEPPER) });
    const user = await prisma.user.upsert({
      where: { email: env.ADMIN_EMAIL },
      update: { role: 'admin', passwordHash, passwordChangedAt: new Date() },
      create: { email: env.ADMIN_EMAIL, passwordHash, role: 'admin', emailVerifiedAt: new Date() },
    });
    await prisma.auditLog.create({ data: { action: 'admin.created_by_cli', target: user.id } });
    console.log('Admin account ready. Two-factor set-up is required at first sign-in.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('create-admin failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
