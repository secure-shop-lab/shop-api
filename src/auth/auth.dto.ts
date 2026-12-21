import { z } from 'zod';
import { PASSWORD_MAX, PASSWORD_MIN } from './password.service.js';

// Emails are compared lower-cased and trimmed.
export const Email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((e) => e.toLowerCase());

// NIST SP 800-63B: length rules only, no composition rules.
export const NewPassword = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters`);

const Token = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid token');
const TotpCode = z.string().regex(/^\d{6}$/);
const RecoveryCode = z.string().regex(/^[A-Z2-7]{5}-?[A-Z2-7]{5}$/i);

export const SignupBody = z.object({ email: Email, password: NewPassword }).strict();
export type SignupBody = z.infer<typeof SignupBody>;

export const LoginBody = z
  .object({
    email: Email,
    // Not length-checked on login, so old accounts with shorter passwords
    // still work; only the maximum guards against huge inputs.
    password: z.string().min(1).max(PASSWORD_MAX),
    totp: TotpCode.optional(),
    recoveryCode: RecoveryCode.optional(),
  })
  .strict();
export type LoginBody = z.infer<typeof LoginBody>;

export const TokenBody = z.object({ token: Token }).strict();
export type TokenBody = z.infer<typeof TokenBody>;

export const ResetRequestBody = z.object({ email: Email }).strict();
export type ResetRequestBody = z.infer<typeof ResetRequestBody>;

export const ResetConfirmBody = z.object({ token: Token, password: NewPassword }).strict();
export type ResetConfirmBody = z.infer<typeof ResetConfirmBody>;

export const TotpBody = z.object({ code: TotpCode }).strict();
export type TotpBody = z.infer<typeof TotpBody>;

export const ReauthBody = z
  .object({ password: z.string().min(1).max(PASSWORD_MAX).optional(), totp: TotpCode.optional() })
  .strict()
  .refine((b) => b.password !== undefined || b.totp !== undefined, 'Give a password or a code');
export type ReauthBody = z.infer<typeof ReauthBody>;
