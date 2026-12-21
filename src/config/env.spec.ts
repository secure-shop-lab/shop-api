import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@db:5432/shop',
  REDIS_URL: 'redis://:p@redis:6379/0',
};

describe('loadEnv', () => {
  it('applies safe defaults', () => {
    const env = loadEnv(valid);
    assert.equal(env.NODE_ENV, 'production');
    assert.equal(env.PORT, 3000);
  });

  it('rejects a missing DATABASE_URL without printing secrets', () => {
    assert.throws(
      () => loadEnv({ REDIS_URL: 'redis://:secret-value@redis:6379' }),
      (err: Error) => /DATABASE_URL/.test(err.message) && !err.message.includes('secret-value'),
    );
  });

  it('rejects an invalid port', () => {
    assert.throws(() => loadEnv({ ...valid, PORT: '99999' }), /PORT/);
  });
});
