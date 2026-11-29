import { describe, expect, it } from "vitest";
import {
  allocate,
  cashRound,
  formatMoney,
  lineGross,
  parseMoney,
  parseQty,
  priceCart,
  roundDiv,
  taxFromInclusive,
  taxOnExclusive,
} from "./index.js";

describe("roundDiv", () => {
  it("rounds half away from zero", () => {
    expect(roundDiv(5, 2)).toBe(3);
    expect(roundDiv(-5, 2)).toBe(-3);
    expect(roundDiv(4, 3)).toBe(1);
    expect(roundDiv(5, 3)).toBe(2);
  });
  it("refuses division by zero", () => {
    expect(() => roundDiv(1, 0)).toThrow();
  });
});

describe("parsing and formatting", () => {
  it("parses shillings into cents", () => {
    expect(parseMoney("1,250.50")).toBe(125050);
    expect(parseMoney("KES 99")).toBe(9900);
    expect(parseMoney("0.5")).toBe(50);
    expect(parseMoney("-3.07")).toBe(-307);
  });
  it("rejects fractions of a cent and junk", () => {
    expect(() => parseMoney("1.234")).toThrow();
    expect(() => parseMoney("abc")).toThrow();
  });
  it("parses quantities to thousandths", () => {
    expect(parseQty("2")).toBe(2000);
    expect(parseQty("0.5")).toBe(500);
    expect(parseQty("1.250")).toBe(1250);
    expect(() => parseQty("1.2345")).toThrow();
  });
  it("formats KES", () => {
    expect(formatMoney(125050)).toBe("KES 1,250.50");
    expect(formatMoney(-5)).toBe("-KES 0.05");
  });
});

describe("allocate", () => {
  it("always sums to the amount", () => {
    for (const amount of [0, 1, 99, 100, 1001, 333333]) {
      const parts = allocate(amount, [1, 1, 1]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(amount);
    }
  });
  it("is proportional", () => {
    expect(allocate(1000, [100, 300])).toEqual([250, 750]);
  });
  it("gives leftover cents to the largest remainders", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
  });
});

describe("VAT", () => {
  it("extracts 16% VAT from an inclusive price", () => {
    expect(taxFromInclusive(11600, 1600)).toBe(1600); // KES 116 -> KES 16 VAT
    expect(taxFromInclusive(10000, 1600)).toBe(1379); // KES 100 -> KES 13.79 VAT
  });
  it("adds 16% VAT to an exclusive price", () => {
    expect(taxOnExclusive(10000, 1600)).toBe(1600);
    expect(taxOnExclusive(333, 1600)).toBe(53); // 53.28 -> 53
  });
  it("computes line value from quantity in thousandths", () => {
    expect(lineGross(25000, 2000)).toBe(50000); // 2 x KES 250
    expect(lineGross(18000, 750)).toBe(13500); // 0.75 kg x KES 180
    expect(lineGross(999, 333)).toBe(333); // 332.667 -> 333
  });
});

describe("priceCart", () => {
  const sugar = { unitPrice: 23000, quantity: 2000, taxCategory: "STANDARD" as const, rateBp: 1600 };
  const bread = { unitPrice: 6500, quantity: 1000, taxCategory: "ZERO_RATED" as const, rateBp: 1600 };
  const maize = { unitPrice: 15000, quantity: 1000, taxCategory: "EXEMPT" as const, rateBp: 1600 };

  it("prices a VAT-inclusive retail cart", () => {
    const r = priceCart([sugar, bread, maize], { pricesIncludeTax: true });
    expect(r.total).toBe(46000 + 6500 + 15000);
    expect(r.lines[0]!.tax).toBe(6345); // 460 x 16/116 = 63.448
    expect(r.lines[1]!.tax).toBe(0);
    expect(r.lines[2]!.tax).toBe(0);
    expect(r.net + r.tax).toBe(r.total);
  });

  it("prices a VAT-exclusive B2B cart", () => {
    const r = priceCart([{ ...sugar, unitPrice: 20000 }], { pricesIncludeTax: false });
    expect(r.net).toBe(40000);
    expect(r.tax).toBe(6400);
    expect(r.total).toBe(46400);
  });

  it("applies line discounts before tax", () => {
    const r = priceCart([{ ...sugar, discount: 4000 }], { pricesIncludeTax: true });
    expect(r.lines[0]!.total).toBe(42000);
    expect(r.lines[0]!.tax).toBe(5793); // 420 x 16/116 = 57.931
  });

  it("spreads a cart discount so totals stay exact", () => {
    const r = priceCart([sugar, bread, maize], { pricesIncludeTax: true, cartDiscount: 1001 });
    expect(r.discount).toBe(1001);
    expect(r.total).toBe(67500 - 1001);
    expect(r.lines.reduce((a, l) => a + l.total, 0)).toBe(r.total);
  });

  it("groups tax for the VAT report", () => {
    const r = priceCart([sugar, bread, maize, sugar], { pricesIncludeTax: true });
    const standard = r.taxBreakdown.find((b) => b.taxCategory === "STANDARD")!;
    expect(standard.tax).toBe(6345 * 2);
    expect(r.taxBreakdown).toHaveLength(3);
  });

  it("rejects discounts larger than the line or cart", () => {
    expect(() => priceCart([{ ...bread, discount: 7000 }], { pricesIncludeTax: true })).toThrow();
    expect(() => priceCart([bread], { pricesIncludeTax: true, cartDiscount: 7000 })).toThrow();
  });

  it("never drifts: net + tax = total on 2,000 random carts", () => {
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const cats = ["STANDARD", "ZERO_RATED", "EXEMPT"] as const;
    for (let i = 0; i < 2000; i++) {
      const lines = Array.from({ length: 1 + rand(8) }, () => ({
        unitPrice: 1 + rand(500000),
        quantity: 1 + rand(10000),
        taxCategory: cats[rand(3)]!,
        rateBp: 1600,
      }));
      const inclusive = rand(2) === 0;
      const r = priceCart(lines, { pricesIncludeTax: inclusive });
      const disc = rand(Math.max(1, Math.floor(r.gross / 4)));
      const r2 = priceCart(lines, { pricesIncludeTax: inclusive, cartDiscount: disc });
      expect(r2.net + r2.tax).toBe(r2.total);
      expect(r2.gross - r2.discount).toBe(inclusive ? r2.total : r2.net);
      expect(r2.discount).toBe(disc);
    }
  });
});

describe("cashRound", () => {
  it("rounds cash to the nearest shilling", () => {
    expect(cashRound(12349)).toEqual({ rounded: 12300, adjustment: -49 });
    expect(cashRound(12350)).toEqual({ rounded: 12400, adjustment: 50 });
    expect(cashRound(12300)).toEqual({ rounded: 12300, adjustment: 0 });
  });
});
