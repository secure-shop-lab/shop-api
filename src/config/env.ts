import { z } from 'zod';

const base64Key32 = z
  .string()
  .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded');

// All configuration comes from environment variables and is validated at
// startup. A missing or malformed value stops the process immediately.
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().startsWith('postgresql://'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//),
  // Public origin the browser uses, e.g. https://shop.localtest.me. Used for the
  // CSRF Origin check and for links in emails.
  APP_ORIGIN: z.url().transform((u) => u.replace(/\/$/, '')),
  // Mixed into every password hash; kept out of the database.
  PASSWORD_PEPPER: z.string().min(32),
  // Encrypts TOTP secrets at rest (AES-256-GCM).
  TOTP_ENC_KEY: base64Key32,
  SMTP_URL: z.string().regex(/^smtps?:\/\//),
  MAIL_FROM: z.string().min(3).default('Shop <no-reply@shop.localtest.me>'),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    // Print only which variables are wrong, never their values.
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  return result.data;
}

export const ENV = Symbol('ENV');
