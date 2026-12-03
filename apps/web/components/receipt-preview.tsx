"use client";

import { cashRound, formatMoney, priceCart, qty, type LineInput, type TaxCategory } from "@kyapta/money";
import type { BusinessSettings } from "@/lib/api";

/**
 * A sample till receipt drawn from the settings being edited, so the owner sees
 * exactly what customers will get before saving. The totals come from the same
 * @kyapta/money library the API and the till use, not from numbers typed here.
 */

const VAT_RATE_BP = 1600; // 16% standard rate; real sales read the dated tax_rates table

const SAMPLE: { name: string; unitPrice: number; quantity: number; category: TaxCategory }[] = [
  { name: "Sugar 2kg", unitPrice: 23_000, quantity: 2, category: "STANDARD" },
  { name: "Bread 400g", unitPrice: 6_500, quantity: 1, category: "ZERO_RATED" },
  { name: "Maize flour 2kg", unitPrice: 15_075, quantity: 1, category: "EXEMPT" },
];

const CATEGORY_LABEL: Record<TaxCategory, string> = {
  STANDARD: "VAT 16%",
  ZERO_RATED: "Zero-rated",
  EXEMPT: "Exempt",
  NON_VAT: "",
};

export function ReceiptPreview({ s }: { s: BusinessSettings }) {
  const lines: LineInput[] = SAMPLE.map((i) => ({
    unitPrice: i.unitPrice,
    quantity: qty(i.quantity),
    taxCategory: s.vatRegistered ? i.category : "NON_VAT",
    rateBp: VAT_RATE_BP,
  }));
  const cart = priceCart(lines, { pricesIncludeTax: s.pricesIncludeTax });
  const cash = s.cashRoundingCents > 0 ? cashRound(cart.total, s.cashRoundingCents) : { rounded: cart.total, adjustment: 0 };
  const money = (c: number) => formatMoney(c).replace("KES ", "");

  return (
    <div className="receipt" aria-label="Sample receipt">
      <div className="receipt-center">
        <strong>{s.name || "Your business name"}</strong>
        {s.address && <div>{s.address}</div>}
        {s.phone && <div>Tel: {s.phone}</div>}
        {s.kraPin && <div>KRA PIN: {s.kraPin}</div>}
      </div>
      <div className="receipt-rule" />
      <div className="receipt-row"><span>Receipt</span><span>HQ-T01-000123</span></div>
      <div className="receipt-row"><span>Cashier</span><span>Wanjiku</span></div>
      <div className="receipt-rule" />
      {SAMPLE.map((item, i) => (
        <div key={item.name}>
          <div>{item.name}</div>
          <div className="receipt-row muted">
            <span>{item.quantity} × {money(item.unitPrice)}{s.vatRegistered ? ` · ${CATEGORY_LABEL[item.category]}` : ""}</span>
            <span>{money(cart.lines[i]!.total)}</span>
          </div>
        </div>
      ))}
      <div className="receipt-rule" />
      {s.vatRegistered && (
        <>
          <div className="receipt-row"><span>Net</span><span>{money(cart.net)}</span></div>
          {cart.taxBreakdown.filter((b) => b.tax > 0).map((b) => (
            <div key={b.taxCategory} className="receipt-row"><span>{CATEGORY_LABEL[b.taxCategory]}</span><span>{money(b.tax)}</span></div>
          ))}
        </>
      )}
      <div className="receipt-row receipt-total"><span>TOTAL KES</span><span>{money(cart.total)}</span></div>
      {cash.adjustment !== 0 && (
        <>
          <div className="receipt-row muted"><span>Cash rounding</span><span>{money(cash.adjustment)}</span></div>
          <div className="receipt-row receipt-total"><span>CASH TO PAY</span><span>{money(cash.rounded)}</span></div>
        </>
      )}
      <div className="receipt-rule" />
      {s.vatRegistered && <div className="receipt-center muted">eTIMS control number and QR print here</div>}
      <div className="receipt-center">{s.receiptFooter || "Thank you!"}</div>
    </div>
  );
}