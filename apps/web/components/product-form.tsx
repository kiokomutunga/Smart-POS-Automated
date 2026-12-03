"use client";

import { useState, type FormEvent } from "react";
import { formatMoney, parseMoney } from "@kyapta/money";
import { api, fieldErrors, type Product, type ProductCategory, type ProductTaxCategory, type Unit } from "@/lib/api";

export const UNIT_LABEL: Record<Unit, string> = {
  PCS: "Pieces", KG: "Kilograms", G: "Grams", L: "Litres", ML: "Millilitres", M: "Metres",
  PACK: "Packs", BOX: "Boxes / cartons", DOZEN: "Dozens",
};
export const TAX_LABEL: Record<ProductTaxCategory, string> = {
  STANDARD: "Standard VAT 16%", ZERO_RATED: "Zero-rated", EXEMPT: "Exempt",
};

/** "23000" cents -> "230.00" for an input box. */
const toInput = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));

interface Props {
  product?: Product;            // absent = adding a new product
  categories: ProductCategory[];
  canChangePrice: boolean;      // catalog.change_price
  canSeeCost: boolean;          // finance.view_cost
  onCancel: () => void;
  onDone: (p: Product, message: string) => void;
}

export function ProductForm({ product, categories, canChangePrice, canSeeCost, onCancel, onDone }: Props) {
  const editing = Boolean(product);
  const [f, setF] = useState({
    name: product?.name ?? "",
    category: product?.category?.name ?? "",
    sku: product?.sku ?? "",
    barcode: product?.barcode ?? "",
    unit: product?.unit ?? ("PCS" as Unit),
    taxCategory: product?.taxCategory ?? ("STANDARD" as ProductTaxCategory),
    sellingPrice: toInput(product?.sellingPriceCents),
    costPrice: toInput(product?.costPriceCents),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // one key per form: a double-click or retry can never add the product twice
  const [key] = useState(() => crypto.randomUUID());
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const selling = cents(f.sellingPrice);
  const cost = cents(f.costPrice);
  const margin = selling && cost !== null && selling > 0 ? ((selling - cost) / selling) * 100 : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local: Record<string, string> = {};
    if (selling === null) local.sellingPriceCents = "Enter a price like 230 or 1,250.50";
    if (f.costPrice.trim() && cost === null) local.costPriceCents = "Enter a price like 205 or 1,100.00";
    if (Object.keys(local).length) return setErrors(local);

    const body: Record<string, unknown> = {
      name: f.name, category: f.category, sku: f.sku, barcode: f.barcode, unit: f.unit,
      taxCategory: f.taxCategory, sellingPriceCents: selling,
    };
    if (canSeeCost) body.costPriceCents = cost;
    if (product) {
      // send only what changed
      const was: Record<string, unknown> = {
        name: product.name, category: product.category?.name ?? "", sku: product.sku ?? "", barcode: product.barcode ?? "",
        unit: product.unit, taxCategory: product.taxCategory, sellingPriceCents: product.sellingPriceCents,
        costPriceCents: product.costPriceCents ?? null,
      };
      for (const k of Object.keys(body)) if (body[k] === was[k]) delete body[k];
      if (Object.keys(body).length === 0) return onCancel();
    }

    setBusy(true);
    setErrors({});
    try {
      const saved = product
        ? await api<Product>(`/products/${product.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : await api<Product>("/products", { method: "POST", idempotencyKey: key, body: JSON.stringify(body) });
      onDone(saved, product ? `${saved.name} saved` : `${saved.name} added`);
    } catch (err) {
      const fe = fieldErrors(err);
      setErrors(Object.keys(fe).length ? fe : { form: err instanceof Error ? err.message : "Could not save" });
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(status: Product["status"]) {
    if (!product) return;
    setBusy(true);
    try {
      const saved = await api<Product>(`/products/${product.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      onDone(saved, status === "ARCHIVED" ? `${saved.name} archived: it no longer shows on the till` : `${saved.name} restored`);
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : "Could not save" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3>{editing ? `Edit ${product!.name}` : "Add a product"}</h3>
        {product?.status === "ARCHIVED" && <span className="pill warn">Archived</span>}
      </div>
      {errors.form && <div className="alert error" role="alert">{errors.form}</div>}

      <div className="form-grid">
        <Field label="Product name" error={errors.name}>
          <input value={f.name} onChange={set("name")} required minLength={2} maxLength={160} placeholder="Sugar 2kg" autoFocus />
        </Field>
        <Field label="Category" error={errors.category}>
          <input value={f.category} onChange={set("category")} list="product-categories" maxLength={60} placeholder="Groceries" />
          <datalist id="product-categories">
            {categories.map((c) => <option key={c.id} value={c.name} />)}
          </datalist>
        </Field>
        <Field label="Barcode" error={errors.barcode}>
          <input value={f.barcode} onChange={set("barcode")} maxLength={32} placeholder="Scan or type" inputMode="numeric" />
        </Field>
        <Field label="SKU / item code" error={errors.sku}>
          <input value={f.sku} onChange={set("sku")} maxLength={40} placeholder="Optional" />
        </Field>
      </div>

      <div className="form-grid">
        <Field label="Selling price (KES)" error={errors.sellingPriceCents}>
          <input value={f.sellingPrice} onChange={set("sellingPrice")} inputMode="decimal" required placeholder="0.00"
            disabled={editing && !canChangePrice} title={editing && !canChangePrice ? "You cannot change selling prices" : undefined} />
        </Field>
        {canSeeCost && (
          <Field label="Buying price (KES)" error={errors.costPriceCents}>
            <input value={f.costPrice} onChange={set("costPrice")} inputMode="decimal" placeholder="Optional" />
          </Field>
        )}
        <Field label="Sold in" error={errors.unit}>
          <select value={f.unit} onChange={set("unit")}>
            {Object.entries(UNIT_LABEL).map(([u, label]) => <option key={u} value={u}>{label}</option>)}
          </select>
        </Field>
        <Field label="VAT" error={errors.taxCategory}>
          <select value={f.taxCategory} onChange={set("taxCategory")}>
            {Object.entries(TAX_LABEL).map(([t, label]) => <option key={t} value={t}>{label}</option>)}
          </select>
        </Field>
      </div>

      {canSeeCost && margin !== null && (
        <p className={`small ${margin < 0 ? "field-error" : "muted"}`}>
          Profit per {f.unit === "PCS" ? "item" : UNIT_LABEL[f.unit].toLowerCase().replace(/s$/, "")}: {formatMoney(selling! - cost!)}
          {" "}({margin.toFixed(1)}% margin){margin < 0 && " — you are selling below cost"}
        </p>
      )}

      <div className="row wrap">
        <button type="submit" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Add product"}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        {product && (
          <button type="button" className="secondary" style={{ marginLeft: "auto" }} disabled={busy}
            onClick={() => setStatus(product.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE")}>
            {product.status === "ACTIVE" ? "Archive" : "Restore"}
          </button>
        )}
      </div>
    </form>
  );
}

/** "1,250.50" -> 125050; blank or invalid -> null. */
function cents(text: string): number | null {
  if (!text.trim()) return null;
  try {
    const c = parseMoney(text);
    return c >= 0 ? c : null;
  } catch {
    return null;
  }
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label>
      {label}
      {children}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}