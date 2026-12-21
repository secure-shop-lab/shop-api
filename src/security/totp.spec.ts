import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { base32Decode, base32Encode, hotp, newTotpSecret, otpauthUri, verifyTotp } from './totp.js';

// RFC 6238 Appendix B test secret ("12345678901234567890"), SHA-1 vectors.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('totp', () => {
  it('round-trips base32', () => {
    const buf = Buffer.from('any bytes \x00\xff');
    assert.deepEqual(base32Decode(base32Encode(buf)), buf);
  });

  it('matches the RFC 6238 test vectors', () => {
    // T = 59 s -> 94287082 (8 digits); 6-digit form is the last 6.
    assert.equal(hotp(RFC_SECRET, Math.floor(59 / 30)), '287082');
    assert.equal(hotp(RFC_SECRET, Math.floor(1111111109 / 30)), '081804');
    assert.equal(hotp(RFC_SECRET, Math.floor(1234567890 / 30)), '005924');
  });

  it('accepts the current and adjacent steps only', () => {
    const t = 1_700_000_000_000;
    const secret = newTotpSecret();
    const step = Math.floor(t / 30_000);
    assert.equal(verifyTotp(secret, hotp(secret, step), t), step);
    assert.equal(verifyTotp(secret, hotp(secret, step - 1), t), step - 1);
    assert.equal(verifyTotp(secret, hotp(secret, step + 2), t), null);
  });

  it('rejects malformed codes', () => {
    assert.equal(verifyTotp(newTotpSecret(), '12345'), null);
    assert.equal(verifyTotp(newTotpSecret(), 'abcdef'), null);
  });

  it('builds an otpauth URI', () => {
    assert.match(otpauthUri('ABC', 'a@b.co'), /^otpauth:\/\/totp\/Shop%3Aa%40b\.co\?secret=ABC&issuer=Shop/);
  });
});
