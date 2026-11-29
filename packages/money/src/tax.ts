import { allocate, assertCents, assertQty, roundDiv, sum, MoneyError } from "./money.js";
import type { Cents, QtyMilli, RateBp } from "./money.js";

/**
 * Tax categories from the spec (section 3). Rates are looked up from the dated
 * tax_rates table at sale time and passed in here; this library never hard-codes
 * a rate, so a Finance Act change needs no code change.
 */
export type TaxCategory = "STANDARD" | "ZERO_RATED" | "EXEMPT" | "NON_VAT";

export interface LineInput {
  /** Price for one unit, in cents, as shown on the price list. */
  unitPrice: Cents;
  quantity: QtyMilli;
  /** Line discount in cents, taken off the line before tax. */
  discount?: Cents;
  taxCategory: TaxCategory;
  /** Rate for this category on the sale date, in basis points. Ignored for EXEMPT/NON_VAT. */
  rateBp: RateBp;
}

export interface LineResult {
  /** unitPrice × quantity, before any discount */
  gross: Cents;
  /** line discount + share of the cart discount */
  discount: Cents;
  /** taxable value, excluding VAT */
  net: Cents;
  tax: Cents;
  /** what the customer pays for this line */
  total: Cents;
  taxCategory: TaxCategory;
  rateBp: RateBp;
}

export interface TaxBucket {
  taxCategory: TaxCategory;
  rateBp: RateBp;
  net: Cents;
  tax: Cents;
}

export interface CartResult {
  lines: LineResult[];
  gross: Cents;
  discount: Cents;
  net: Cents;
  tax: Cents;
  total: Cents;
  taxBreakdown: TaxBucket[];
}

export interface CartOptions {
  /** true for retail (prices include VAT, the Kenyan default); false for VAT-exclusive B2B price lists */
  pricesIncludeTax: boolean;
  /** discount on the whole cart, spread across lines in proportion to their value */
  cartDiscount?: Cents;
}

function effectiveRate(category: TaxCategory, rateBp: RateBp): RateBp {
  if (category === "EXEMPT" || category === "NON_VAT") return 0;
  if (category === "ZERO_RATED") return 0;
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > 10000) {
    throw new MoneyError(`invalid tax rate ${rateBp} bp`);
  }
  return rateBp;
}

/** unit price × quantity in thousandths, rounded to the cent */
export function lineGross(unitPrice: Cents, quantity: QtyMilli): Cents {
  assertCents(unitPrice, "unitPrice");
  assertQty(quantity);
  return roundDiv(BigInt(unitPrice) * BigInt(quantity), 1000n);
}

/** Tax contained in a VAT-inclusive amount: amount × rate / (100% + rate). */
export function taxFromInclusive(amount: Cents, rateBp: RateBp): Cents {
  return roundDiv(BigInt(amount) * BigInt(rateBp), BigInt(10000 + rateBp));
}

/** Tax added on top of a VAT-exclusive amount: amount × rate. */
export function taxOnExclusive(amount: Cents, rateBp: RateBp): Cents {
  return roundDiv(BigInt(amount) * BigInt(rateBp), 10000n);
}

/**
 * Price a whole cart. Rules (spec section 3):
 *  - discounts reduce the taxable value before tax is computed
 *  - VAT is computed per line, rounded half-up to the cent, then summed
 *  - the cart discount is allocated across lines so the parts add up exactly
 */
export function priceCart(inputs: readonly LineInput[], options: CartOptions): CartResult {
  const cartDiscount = options.cartDiscount ?? 0;
  assertCents(cartDiscount, "cartDiscount");
  if (cartDiscount < 0) throw new MoneyError("cart discount cannot be negative");

  const prepared = inputs.map((l, i) => {
    const gross = lineGross(l.unitPrice, l.quantity);
    const lineDiscount = l.discount ?? 0;
    assertCents(lineDiscount, `line ${i} discount`);
    if (lineDiscount < 0) throw new MoneyError(`line ${i} discount cannot be negative`);
    if (lineDiscount > gross) throw new MoneyError(`line ${i} discount exceeds line value`);
    return { input: l, gross, lineDiscount, afterLine: gross - lineDiscount };
  });

  const base = sum(prepared.map((p) => p.afterLine));
  if (cartDiscount > base) throw new MoneyError("cart discount exceeds cart value");
  const shares = allocate(cartDiscount, prepared.map((p) => p.afterLine));

  const lines: LineResult[] = prepared.map((p, i) => {
    const rate = effectiveRate(p.input.taxCategory, p.input.rateBp);
    const discount = p.lineDiscount + shares[i]!;
    const discounted = p.gross - discount;
    let net: Cents;
    let tax: Cents;
    let total: Cents;
    if (options.pricesIncludeTax) {
      total = discounted;
      tax = taxFromInclusive(total, rate);
      net = total - tax;
    } else {
      net = discounted;
      tax = taxOnExclusive(net, rate);
      total = net + tax;
    }
    return { gross: p.gross, discount, net, tax, total, taxCategory: p.input.taxCategory, rateBp: rate };
  });

  const buckets = new Map<string, TaxBucket>();
  for (const l of lines) {
    const key = `${l.taxCategory}:${l.rateBp}`;
    const b = buckets.get(key) ?? { taxCategory: l.taxCategory, rateBp: l.rateBp, net: 0, tax: 0 };
    b.net += l.net;
    b.tax += l.tax;
    buckets.set(key, b);
  }

  return {
    lines,
    gross: sum(lines.map((l) => l.gross)),
    discount: sum(lines.map((l) => l.discount)),
    net: sum(lines.map((l) => l.net)),
    tax: sum(lines.map((l) => l.tax)),
    total: sum(lines.map((l) => l.total)),
    taxBreakdown: [...buckets.values()],
  };
}

/**
 * Round a cash total to the nearest step (default KES 1 = 100 cents), half up.
 * Card and M-Pesa payments are never rounded (spec section 3).
 */
export function cashRound(total: Cents, stepCents = 100): { rounded: Cents; adjustment: Cents } {
  assertCents(total, "total");
  if (!Number.isInteger(stepCents) || stepCents <= 0) throw new MoneyError("invalid rounding step");
  const rounded = roundDiv(total, stepCents) * stepCents;
  return { rounded, adjustment: rounded - total };
}
