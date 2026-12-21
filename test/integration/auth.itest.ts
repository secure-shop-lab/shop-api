import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { PasswordService } from '../../src/auth/password.service.js';
import { sha256 } from '../../src/security/crypto.js';
import { hotp, stepAt } from '../../src/security/totp.js';
import { Client, createHarness, type Harness, integrationEnabled } from './harness.js';

const PASSWORD = 'correct horse battery staple';

describe('auth (integration)', { skip: !integrationEnabled() && 'set TEST_DATABASE_URL and TEST_REDIS_URL' }, () => {
  let h: Harness;

  before(async () => {
    h = await createHarness();
  });
  after(async () => {
    await h?.close();
  });
  beforeEach(async () => {
    await h.reset();
  });

  const client = () => new Client(h.server).init();

  async function signedInCustomer(email: string): Promise<Client> {
    const c = await client();
    assert.equal((await c.post('/api/auth/signup', { email, password: PASSWORD })).status, 202);
    const token = h.mail.last('verifyEmail', email)!.token!;
    assert.equal((await c.post('/api/auth/verify-email', { token })).status, 200);
    assert.equal((await c.post('/api/auth/login', { email, password: PASSWORD })).status, 200);
    return c;
  }

  async function createStaff(email: string, role: 'admin' | 'staff'): Promise<void> {
    const passwordHash = await h.app.get(PasswordService).hash(PASSWORD);
    await h.prisma.user.create({ data: { email, passwordHash, role, emailVerifiedAt: new Date() } });
  }

  /** Signs in an admin and completes TOTP set-up. Returns the secret. */
  async function adminWithTotp(email: string): Promise<{ c: Client; secret: string; recoveryCodes: string[] }> {
    await createStaff(email, 'admin');
    const c = await client();
    const login = await c.post('/api/auth/login', { email, password: PASSWORD });
    assert.equal(login.status, 200);
    assert.equal(login.body.mfaSetupRequired, true);
    const setup = await c.post('/api/auth/2fa/setup');
    assert.equal(setup.status, 200);
    const secret = setup.body.secret as string;
    const enable = await c.post('/api/auth/2fa/enable', { code: hotp(secret, stepAt(Date.now())) });
    assert.equal(enable.status, 200, JSON.stringify(enable.body));
    return { c, secret, recoveryCodes: enable.body.recoveryCodes };
  }

  // ------------------------------------------------------------ sign-up

  it('signs up, verifies the email once, and does not reveal existing accounts', async () => {
    const c = await client();
    const first = await c.post('/api/auth/signup', { email: 'Ann@Example.com', password: PASSWORD });
    const again = await (await client()).post('/api/auth/signup', { email: 'ann@example.com', password: 'another long password' });
    assert.equal(first.status, 202);
    assert.equal(again.status, 202);
    assert.deepEqual(first.body, again.body, 'identical responses for new and existing email');
    assert.equal(await h.prisma.user.count(), 1);
    assert.ok(h.mail.last('accountExists', 'ann@example.com'), 'existing owner is told by email instead');

    const token = h.mail.last('verifyEmail', 'ann@example.com')!.token!;
    assert.equal((await c.post('/api/auth/verify-email', { token })).status, 200);
    assert.equal((await c.post('/api/auth/verify-email', { token })).status, 400, 'token works once');
    const row = await h.prisma.authToken.findFirstOrThrow();
    assert.equal(row.tokenHash, sha256(token), 'only the hash is stored');
  });

  it('rejects short passwords and unknown fields', async () => {
    const c = await client();
    assert.equal((await c.post('/api/auth/signup', { email: 'a@b.co', password: 'short' })).status, 400);
    assert.equal((await c.post('/api/auth/signup', { email: 'a@b.co', password: PASSWORD, role: 'admin' })).status, 400);
  });

  // ------------------------------------------------------------- login

  it('gives the same error for a wrong password and an unknown email', async () => {
    await signedInCustomer('bea@example.com');
    const wrongPw = await (await client()).post('/api/auth/login', { email: 'bea@example.com', password: 'wrong password!!' });
    const noUser = await (await client()).post('/api/auth/login', { email: 'nobody@example.com', password: 'wrong password!!' });
    assert.equal(wrongPw.status, 401);
    assert.equal(noUser.status, 401);
    assert.deepEqual(wrongPw.body, noUser.body);
  });

  it('sets a hardened session cookie and stores only its hash', async () => {
    const c = await client();
    await c.post('/api/auth/signup', { email: 'cal@example.com', password: PASSWORD });
    const res = await c.post('/api/auth/login', { email: 'cal@example.com', password: PASSWORD });
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((s) => s.startsWith('__Host-sid='))!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\//);
    assert.doesNotMatch(cookie, /Domain=/i);
    const token = c.sessionToken!;
    assert.equal(await h.redis.exists(`sess:${sha256(token)}`), 1);
    assert.equal(await h.redis.exists(`sess:${token}`), 0);
    assert.equal((await c.get('/api/auth/me')).body.email, 'cal@example.com');
  });

  it('issues a new session ID at login (no session fixation)', async () => {
    const c = await signedInCustomer('dan@example.com');
    const before = c.sessionToken!;
    await c.post('/api/auth/login', { email: 'dan@example.com', password: PASSWORD });
    assert.notEqual(c.sessionToken, before);
    assert.equal(await h.redis.exists(`sess:${sha256(before)}`), 0, 'old session destroyed');
  });

  it('logs out, and logs out everywhere', async () => {
    const phone = await signedInCustomer('eve@example.com');
    const laptop = await client();
    await laptop.post('/api/auth/login', { email: 'eve@example.com', password: PASSWORD });
    const stolen = phone.sessionToken!;

    assert.equal((await phone.post('/api/auth/logout')).status, 204);
    assert.equal((await phone.get('/api/auth/me')).status, 401);
    phone.cookies.set('__Host-sid', stolen);
    assert.equal((await phone.get('/api/auth/me')).status, 401, 'old cookie is dead server-side');

    const other = await client();
    await other.post('/api/auth/login', { email: 'eve@example.com', password: PASSWORD });
    assert.equal((await laptop.post('/api/auth/logout-all')).body.sessionsEnded, 2);
    assert.equal((await other.get('/api/auth/me')).status, 401);
  });

  // -------------------------------------------------------------- CSRF

  it('blocks state-changing requests without the right Origin or token', async () => {
    const c = await client();
    const body = { email: 'x@example.com', password: PASSWORD };
    const { default: request } = await import('supertest');
    const noOrigin = await request(h.server).post('/api/auth/login').set('X-CSRF-Token', c.csrf!).send(body);
    const evil = await request(h.server).post('/api/auth/login').set('Origin', 'https://evil.example').set('X-CSRF-Token', c.csrf!).send(body);
    c.csrf = 'A'.repeat(43);
    const badToken = await c.post('/api/auth/login', body);
    for (const res of [noOrigin, evil, badToken]) assert.equal(res.status, 403);
  });

  // -------------------------------------------------------- rate limits

  it('slows down repeated failures for one account, from any IP', async () => {
    await signedInCustomer('fay@example.com');
    for (let i = 0; i < 5; i++) {
      assert.equal((await (await client()).post('/api/auth/login', { email: 'fay@example.com', password: 'wrong password!!' })).status, 401);
    }
    const blocked = await (await client()).post('/api/auth/login', { email: 'fay@example.com', password: PASSWORD });
    assert.equal(blocked.status, 429, 'even the right password waits during the delay');
    assert.ok(blocked.body.retryAfterSeconds >= 1);
  });

  it('limits login attempts per IP', async () => {
    const c = await client();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await c.post('/api/auth/login', { email: `u${i}@example.com`, password: 'wrong password!!' })).status);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
    assert.equal(statuses[10], 429);
  });

  // ---------------------------------------------------- password reset

  it('resets a password once, ends all sessions, and hides unknown emails', async () => {
    const c = await signedInCustomer('gus@example.com');
    const anon = await client();
    const known = await anon.post('/api/auth/password-reset/request', { email: 'gus@example.com' });
    const unknown = await (await client()).post('/api/auth/password-reset/request', { email: 'nobody@example.com' });
    assert.deepEqual([known.status, unknown.status], [202, 202]);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(h.mail.sent.filter((m) => m.kind === 'passwordReset').length, 1);

    const token = h.mail.last('passwordReset', 'gus@example.com')!.token!;
    const newPw = 'a brand new long password';
    assert.equal((await anon.post('/api/auth/password-reset/confirm', { token, password: newPw })).status, 200);
    assert.equal((await anon.post('/api/auth/password-reset/confirm', { token, password: newPw })).status, 400, 'link works once');
    assert.equal((await c.get('/api/auth/me')).status, 401, 'existing sessions ended');
    assert.equal((await (await client()).post('/api/auth/login', { email: 'gus@example.com', password: PASSWORD })).status, 401);
    assert.equal((await (await client()).post('/api/auth/login', { email: 'gus@example.com', password: newPw })).status, 200);
    assert.ok(h.mail.last('passwordChanged', 'gus@example.com'));
  });

  // ------------------------------------------------- IDOR / ownership

  it("never lets one customer read or delete another's address", async () => {
    const alice = await signedInCustomer('alice@example.com');
    const bob = await signedInCustomer('bob@example.com');
    const created = await alice.post('/api/account/addresses', {
      name: 'Alice', line1: '1 High Street', city: 'London', postcode: 'sw1a1aa',
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.postcode, 'SW1A 1AA', 'postcode normalised');
    const id = created.body.id as string;

    assert.equal((await bob.get(`/api/account/addresses/${id}`)).status, 404);
    assert.equal((await bob.delete(`/api/account/addresses/${id}`)).status, 404);
    assert.deepEqual((await bob.get('/api/account/addresses')).body, []);
    assert.equal((await alice.get(`/api/account/addresses/${id}`)).status, 200, 'still there for its owner');
    assert.equal((await (await client()).get('/api/account/addresses')).status, 401);
  });

  // ---------------------------------------------- roles and 2FA (admin)

  it('keeps customers out of admin endpoints', async () => {
    const c = await signedInCustomer('hal@example.com');
    assert.equal((await c.get('/api/admin/users')).status, 403);
  });

  it('requires admins to set up 2FA before any admin action', async () => {
    await createStaff('root@example.com', 'admin');
    const c = await client();
    await c.post('/api/auth/login', { email: 'root@example.com', password: PASSWORD });
    const blocked = await c.get('/api/admin/users');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'mfa_required');
    assert.equal((await c.get('/api/account/addresses')).status, 403, 'pending-2FA session can do nothing else');

    const setup = await c.post('/api/auth/2fa/setup');
    const enable = await c.post('/api/auth/2fa/enable', { code: hotp(setup.body.secret, stepAt(Date.now())) });
    assert.equal(enable.body.recoveryCodes.length, 10);
    assert.equal((await c.get('/api/admin/users')).status, 200);
    const stored = await h.prisma.user.findUniqueOrThrow({ where: { email: 'root@example.com' } });
    assert.ok(!stored.totpSecretEnc!.includes(setup.body.secret), 'secret encrypted at rest');
  });

  it('asks admins for a TOTP code at login and rejects replayed codes', async () => {
    const { secret } = await adminWithTotp('ivy@example.com');
    const c = await client();
    const noCode = await c.post('/api/auth/login', { email: 'ivy@example.com', password: PASSWORD });
    assert.equal(noCode.status, 401);
    assert.equal(noCode.body.code, 'mfa_code_required');
    assert.equal(c.sessionToken, undefined, 'no session without the code');

    const code = hotp(secret, stepAt(Date.now()) + 1);
    assert.equal((await c.post('/api/auth/login', { email: 'ivy@example.com', password: PASSWORD, totp: code })).status, 200);
    assert.equal((await c.get('/api/admin/users')).status, 200);
    const replay = await (await client()).post('/api/auth/login', { email: 'ivy@example.com', password: PASSWORD, totp: code });
    assert.equal(replay.status, 401, 'a code works once');
  });

  it('accepts each recovery code once', async () => {
    const { recoveryCodes } = await adminWithTotp('jo@example.com');
    const body = { email: 'jo@example.com', password: PASSWORD, recoveryCode: recoveryCodes[0] };
    assert.equal((await (await client()).post('/api/auth/login', body)).status, 200);
    assert.equal((await (await client()).post('/api/auth/login', body)).status, 401);
  });

  it('requires recent re-authentication to change roles, and ends the target sessions', async () => {
    const { c, secret } = await adminWithTotp('kit@example.com');
    const target = await signedInCustomer('lee@example.com');
    const targetId = (await target.get('/api/auth/me')).body.id as string;

    // Age the admin session's last re-authentication past 5 minutes.
    const key = `sess:${sha256(c.sessionToken!)}`;
    const data = JSON.parse((await h.redis.get(key))!);
    data.reauthAt = Date.now() - 6 * 60_000;
    await h.redis.set(key, JSON.stringify(data), 'KEEPTTL');

    const stale = await c.patch(`/api/admin/users/${targetId}/role`, { role: 'staff' });
    assert.equal(stale.status, 403);
    assert.equal(stale.body.code, 'reauth_required');

    assert.equal((await c.post('/api/auth/reauth', { totp: hotp(secret, stepAt(Date.now()) - 1) })).status, 204);
    const ok = await c.patch(`/api/admin/users/${targetId}/role`, { role: 'staff' });
    assert.equal(ok.status, 200);
    assert.equal((await target.get('/api/auth/me')).status, 401, 'old-role session ended');
    assert.equal(await h.prisma.auditLog.count({ where: { action: 'admin.user.role_changed', target: targetId } }), 1);

    const self = await c.patch(`/api/admin/users/${(await c.get('/api/auth/me')).body.id}/role`, { role: 'customer' });
    assert.equal(self.status, 400, 'cannot change own role');
  });

  it('never returns password hashes or TOTP secrets from admin listings', async () => {
    const { c } = await adminWithTotp('max@example.com');
    const res = await c.get('/api/admin/users');
    const text = JSON.stringify(res.body);
    assert.doesNotMatch(text, /argon2|passwordHash|totpSecret/);
  });
});
