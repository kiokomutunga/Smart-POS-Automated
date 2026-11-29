/**
 * Money is always an integer number of cents (KES 1,250.50 === 125050).
 * Never use floating point for money. All division goes through roundDiv,
 * which works on bigint and rounds half away from zero.
 */
export type Cents = number;

/** Tax rates are stored in basis points: 1600 = 16%. */
export type RateBp = number;

/** Quantities are integer thousandths of a unit (0.5 kg === 500). */
export type QtyMilli = number;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

export function assertCents(value: number, label = "amount"): asserts value is Cents {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be a whole number of cents, got ${value}`);
  }
}

export function assertQty(value: number, label = "quantity"): asserts value is QtyMilli {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be whole thousandths of a unit, got ${value}`);
  }
}

/** Divide two integers and round half away from zero. Exact for any safe integers. */
export function roundDiv(numerator: number | bigint, denominator: number | bigint): number {
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  if (d === 0n) throw new MoneyError("division by zero");
  const negative = n < 0n !== d < 0n;
  const absN = n < 0n ? -n : n;
  const absD = d < 0n ? -d : d;
  const q = absN / absD;
  const r = absN % absD;
  const rounded = r * 2n >= absD ? q + 1n : q;
  const result = negative ? -rounded : rounded;
  const asNumber = Number(result);
  if (!Number.isSafeInteger(asNumber)) throw new MoneyError("result exceeds safe integer range");
  return asNumber;
}

/** Parse a decimal string such as "1,250.5" or "-3" into cents. Rejects more than 2 decimals. */
export function parseMoney(input: string): Cents {
  const cleaned = input.trim().replace(/,/g, "").replace(/^KES\s*/i, "");
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) throw new MoneyError(`not a valid amount: "${input}"`);
  const [, sign, whole, frac = ""] = match;
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  assertCents(cents);
  return sign ? -cents : cents;
}

/** Parse a quantity such as "2", "0.5" or "1.250" into thousandths. */
export function parseQty(input: string): QtyMilli {
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(input.trim());
  if (!match) throw new MoneyError(`not a valid quantity: "${input}"`);
  const [, whole, frac = ""] = match;
  const milli = Number(whole) * 1000 + Number(frac.padEnd(3, "0"));
  assertQty(milli);
  return milli;
}

export function qty(units: number): QtyMilli {
  const milli = Math.round(units * 1000);
  assertQty(milli);
  return milli;
}

/** "KES 1,250.50" — formatting only; never parse this back. */
export function formatMoney(cents: Cents, currency = "KES"): string {
  assertCents(cents);
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-KE");
  const frac = String(abs % 100).padStart(2, "0");
  return `${negative ? "-" : ""}${currency} ${whole}.${frac}`;
}

export function sum(values: readonly Cents[]): Cents {
  let total = 0;
  for (const v of values) {
    assertCents(v);
    total += v;
  }
  assertCents(total, "sum");
  return total;
}

/**
 * Split `amount` across `weights` so the parts always add up to `amount` exactly
 * (largest-remainder method). Used for spreading a cart discount over lines.
 */
export function allocate(amount: Cents, weights: readonly number[]): Cents[] {
  assertCents(amount);
  if (weights.length === 0) return [];
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (totalWeight <= 0) {
    const parts = weights.map(() => 0);
    parts[0] = amount;
    return parts;
  }
  const big = BigInt(amount);
  const tw = BigInt(totalWeight);
  const floors = weights.map((w) => (big * BigInt(w)) / tw);
  const remainders = weights.map((w, i) => ({ i, r: (big * BigInt(w)) % tw }));
  let left = big - floors.reduce((a, b) => a + b, 0n);
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  const step = left >= 0n ? 1n : -1n;
  for (let k = 0; left !== 0n; k = (k + 1) % remainders.length) {
    const target = remainders[k]!.i;
    floors[target] = floors[target]! + step;
    left -= step;
  }
  return floors.map((f) => Number(f));
}
