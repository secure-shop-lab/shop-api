import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { decrypt, encrypt, randomToken, safeEqual, sha256 } from './crypto.js';

describe('crypto', () => {
  const key = randomBytes(32).toString('base64');

  it('encrypts and decrypts', () => {
    const c = encrypt('secret', key);
    assert.notEqual(c, encrypt('secret', key)); // random IV
    assert.equal(decrypt(c, key), 'secret');
  });

  it('detects tampering', () => {
    const [iv, tag, ct] = encrypt('secret', key).split('.');
    const flipped = Buffer.from(ct!, 'base64url');
    flipped[0]! ^= 1;
    assert.throws(() => decrypt([iv, tag, flipped.toString('base64url')].join('.'), key));
  });

  it('makes 256-bit tokens', () => {
    assert.equal(Buffer.from(randomToken(), 'base64url').length, 32);
  });

  it('hashes and compares', () => {
    assert.equal(sha256('a').length, 64);
    assert.ok(safeEqual('abc', 'abc'));
    assert.ok(!safeEqual('abc', 'abd'));
    assert.ok(!safeEqual('abc', 'abcd'));
  });
});
