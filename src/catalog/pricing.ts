// UK consumer prices are shown including VAT. Net prices and VAT rates are
// stored as integers (pence, basis points) so no floating point is involved.

export const BPS_DENOMINATOR = 10_000;

export function vatPence(netPence: number, vatRateBps: number): number {
  assertNonNegativeInt(netPence, 'netPence');
  assertNonNegativeInt(vatRateBps, 'vatRateBps');
  // Round half up to the nearest penny (per line).
  return Math.floor((netPence * vatRateBps + BPS_DENOMINATOR / 2) / BPS_DENOMINATOR);
}

export function grossPence(netPence: number, vatRateBps: number): number {
  return netPence + vatPence(netPence, vatRateBps);
}

export function formatGbp(pence: number): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100);
}

function assertNonNegativeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
}
