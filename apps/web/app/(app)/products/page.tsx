"use client";

import { useCallback, useEffect, useState } from "react";
import { formatMoney } from "@kyapta/money";
import { api, type Product, type ProductCategory } from "@/lib/api";
import { useMe } from "@/components/app-shell";
import { ProductForm, TAX_LABEL, UNIT_LABEL } from "@/components/product-form";
import { ProductImport } from "@/components/product-import";

const PAGE_SIZE = 50;

type Panel = { mode: "add" } | { mode: "edit"; product: Product } | { mode: "import" } | null;

/**
 * Products: everything the till can sell. Search covers name, SKU and barcode
 * (a barcode scanner types into the search box like a keyboard).
 */
export default function ProductsPage() {
  const { can } = useMe();
  const [items, setItems] = useState<Product[] | null>(null);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [q, setQ] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState<"ACTIVE" | "ARCHIVED" | "ALL">("ACTIVE");
  const [page, setPage] = useState(0);
  const [panel, setPanel] = useState<Panel>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canManage = can("catalog.manage");
  const canSeeCost = can("finance.view_cost");

  const load = useCallback(async () => {
    const params = new URLSearchParams({ status, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    if (q.trim()) params.set("q", q.trim());
    if (categoryId) params.set("categoryId", categoryId);
    try {
      const [list, cats] = await Promise.all([
        api<{ items: Product[]; total: number }>(`/products?${params}`),
        api<ProductCategory[]>("/product-categories"),
      ]);
      setItems(list.items);
      setTotal(list.total);
      setCategories(cats);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load products");
    }
  }, [q, categoryId, status, page]);

  // wait until typing pauses before searching
  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  function open(next: Panel) {
    setPanel(next);
    setNotice(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function done(message: string) {
    setPanel(null);
    setNotice(message);
    await load();
  }

  if (!can("catalog.view")) {
    return <div className="alert error">You do not have permission to view products.</div>;
  }

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Products</h1>
          <p className="muted">{items ? `${total} ${status === "ARCHIVED" ? "archived" : status === "ALL" ? "in total" : "on sale"}` : "Loading…"}</p>
        </div>
        {canManage && (
          <div className="row">
            <button className="secondary" onClick={() => open({ mode: "import" })}>Import from Excel</button>
            <button onClick={() => open({ mode: "add" })}>Add product</button>
          </div>
        )}
      </div>

      {notice && <div className="alert ok">{notice}</div>}
      {error && <div className="alert error" role="alert">{error}</div>}

      {panel?.mode === "import" && <ProductImport onCancel={() => setPanel(null)} onDone={done} />}
      {(panel?.mode === "add" || panel?.mode === "edit") && (
        <ProductForm
          key={panel.mode === "edit" ? panel.product.id : "new"}
          product={panel.mode === "edit" ? panel.product : undefined}
          categories={categories}
          canChangePrice={can("catalog.change_price")}
          canSeeCost={canSeeCost}
          onCancel={() => setPanel(null)}
          onDone={(_p, message) => done(message)}
        />
      )}

      <div className="row wrap filters">
        <input type="search" value={q} placeholder="Search name, SKU or scan a barcode"
          onChange={(e) => { setQ(e.target.value); setPage(0); }} style={{ flex: "1 1 260px" }} />
        <select value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setPage(0); }}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.productCount})</option>)}
        </select>
        <select value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(0); }}>
          <option value="ACTIVE">On sale</option>
          <option value="ARCHIVED">Archived</option>
          <option value="ALL">All</option>
        </select>
      </div>

      <section className="card" style={{ padding: 0, overflow: "hidden" }}>
        <table>
          <thead>
            <tr>
              <th>Product</th><th>Barcode / SKU</th><th>Sold in</th><th>VAT</th>
              <th className="num">Price</th>
              {canSeeCost && <th className="num">Buying</th>}
              {canSeeCost && <th className="num">Margin</th>}
              <th />
            </tr>
          </thead>
          <tbody>
            {items?.length === 0 && (
              <tr><td colSpan={canSeeCost ? 8 : 6} className="muted" style={{ textAlign: "center", padding: 28 }}>
                {q || categoryId ? "No products match your search." : "No products yet. Add one or import your list from Excel."}
              </td></tr>
            )}
            {items?.map((p) => (
              <tr key={p.id} className={p.status === "ARCHIVED" ? "dimmed" : undefined}>
                <td>
                  <div style={{ fontWeight: 600 }}>{p.name}</div>
                  <div className="muted small">{p.category?.name ?? "No category"}{p.status === "ARCHIVED" && " · Archived"}</div>
                </td>
                <td className="small">
                  {p.barcode && <div><code>{p.barcode}</code></div>}
                  {p.sku && <div className="muted">{p.sku}</div>}
                  {!p.barcode && !p.sku && <span className="muted">—</span>}
                </td>
                <td>{UNIT_LABEL[p.unit]}</td>
                <td><span className={`pill ${p.taxCategory === "STANDARD" ? "" : "good"}`}>{TAX_LABEL[p.taxCategory].replace("Standard ", "")}</span></td>
                <td className="num"><strong>{formatMoney(p.sellingPriceCents).replace("KES ", "")}</strong></td>
                {canSeeCost && <td className="num muted">{p.costPriceCents == null ? "—" : formatMoney(p.costPriceCents).replace("KES ", "")}</td>}
                {canSeeCost && <td className="num"><Margin price={p.sellingPriceCents} cost={p.costPriceCents} /></td>}
                <td style={{ textAlign: "right" }}>
                  {canManage && <button className="secondary small" onClick={() => open({ mode: "edit", product: p })}>Edit</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {pages > 1 && (
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <span className="muted small">Page {page + 1} of {pages}</span>
          <button className="secondary small" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <button className="secondary small" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

function Margin({ price, cost }: { price: number; cost: number | null | undefined }) {
  if (cost == null || price === 0) return <span className="muted">—</span>;
  const pct = ((price - cost) / price) * 100;
  return <span className={`pill ${pct < 0 ? "bad" : pct < 10 ? "warn" : "good"}`}>{pct.toFixed(1)}%</span>;
}