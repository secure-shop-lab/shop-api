import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatGbp, grossPence, vatPence } from './pricing.js';

describe('pricing', () => {
  it('adds 20% VAT', () => {
    assert.equal(vatPence(1000, 2000), 200);
    assert.equal(grossPence(1000, 2000), 1200);
  });

  it('rounds VAT half up to the penny', () => {
    assert.equal(vatPence(103, 2000), 21); // 0.206 -> 0.21
    assert.equal(vatPence(2, 2000), 0); // 0.004 -> 0.00
    assert.equal(vatPence(10, 500), 1); // 0.005 -> 0.01
  });

  it('handles zero-rated goods', () => {
    assert.equal(grossPence(2499, 0), 2499);
  });

  it('rejects non-integer or negative input', () => {
    assert.throws(() => vatPence(10.5, 2000), RangeError);
    assert.throws(() => vatPence(-1, 2000), RangeError);
    assert.throws(() => vatPence(100, 20.5), RangeError);
  });

  it('formats as pounds sterling', () => {
    assert.equal(formatGbp(4999), '£49.99');
  });
});
