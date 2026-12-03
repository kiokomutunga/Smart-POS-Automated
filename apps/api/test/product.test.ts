import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import pg from "pg";
import { hashSecret, provisionTenant, type ProvisionResult } from "@kyapta/db";
import { createTestDatabase, type TestDatabase } from "@kyapta/db/testing";
import { createApp } from "../src/bootstrap.js";
import { loadConfig } from "../src/config.js";

let db: TestDatabase;
let app: INestApplication;
let base: string;
let A: ProvisionResult;
let owner: string;
let ownerB: string;
let cashier: string;
let clerk: string; // may add and edit products, but not change prices or see buying prices
let keyN = 0;

async function admin(sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: db.adminUrl });
  await c.connect();
  try {
    return await c.query(sql, params);
  } finally {
    await c.end();
  }
}

async function call(method: string, path: string, opts: { token?: string; body?: unknown; key?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (method === "POST") headers["idempotency-key"] = opts.key ?? `products-key-${++keyN}`;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function login(businessCode: string, email: string, password: string) {
  return (await call("POST", "/auth/login", { body: { businessCode, email, password } })).body?.token as string;
}

async function addStaff(tenantId: string, email: string, roleId: string) {
  const u = await admin(`insert into users (tenant_id, email, full_name, password_hash) values ($1, $2, 'Staff', $3) returning id`,
    [tenantId, email, await hashSecret("staff-password")]);
  await admin(`insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)`, [tenantId, u.rows[0].id, roleId]);
}

const sugar = { name: "Sugar 2kg", sku: "SUG-2KG", barcode: "6161100110017", category: "Groceries", sellingPriceCents: 23_000, costPriceCents: 20_500 };

beforeAll(async () => {
  db = await createTestDatabase();
  const o = { fullName: "Owner", password: "a-long-password" };
  A = await provisionTenant(db.adminUrl, { slug: "shop-a", name: "Shop A", branch: { code: "HQ", name: "A HQ" }, owner: { ...o, email: "owner@a.test" } });
  await provisionTenant(db.adminUrl, { slug: "shop-b", name: "Shop B", branch: { code: "HQ", name: "B HQ" }, owner: { ...o, email: "owner@b.test" } });
  await addStaff(A.tenantId, "cashier@a.test", A.roleIds.Cashier!);
  const role = await admin(`insert into roles (tenant_id, name) values ($1, 'Catalog clerk') returning id`, [A.tenantId]);
  await admin(`insert into role_permissions (tenant_id, role_id, permission_code) values ($1, $2, 'catalog.view'), ($1, $2, 'catalog.manage')`,
    [A.tenantId, role.rows[0].id]);
  await addStaff(A.tenantId, "clerk@a.test", role.rows[0].id);

  app = await createApp(loadConfig({ DATABASE_URL: db.appUrl } as NodeJS.ProcessEnv));
  await app.listen(0);
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  owner = await login("shop-a", "owner@a.test", "a-long-password");
  ownerB = await login("shop-b", "owner@b.test", "a-long-password");
  cashier = await login("shop-a", "cashier@a.test", "staff-password");
  clerk = await login("shop-a", "clerk@a.test", "staff-password");
}, 60_000);

afterAll(async () => {
  await app?.close();
  await db?.drop();
});

describe("adding products", () => {
  let sugarId: string;

  it("creates a product, its category and sensible defaults", async () => {
    const r = await call("POST", "/products", { token: owner, body: sugar, key: "add-sugar" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      name: "Sugar 2kg", sku: "SUG-2KG", barcode: "6161100110017", unit: "PCS", taxCategory: "STANDARD",
      sellingPriceCents: 23_000, costPriceCents: 20_500, status: "ACTIVE", category: { name: "Groceries" }, replayed: false,
    });
    sugarId = r.body.id;
  });

  it("a double-click with the same key returns the first product, not a second one", async () => {
    const r = await call("POST", "/products", { token: owner, body: sugar, key: "add-sugar" });
    expect(r.body).toMatchObject({ id: sugarId, replayed: true });
  });

  it("reuses an existing category whatever its capitalisation", async () => {
    const r = await call("POST", "/products", { token: owner, body: {
      name: "Maize flour 2kg", category: "groceries", sellingPriceCents: 15_075, taxCategory: "EXEMPT",
    } });
    expect(r.body.category).toEqual({ id: expect.any(String), name: "Groceries" });
  });

  it("refuses a second product with the same barcode, SKU or name, naming the field", async () => {
    const byBarcode = await call("POST", "/products", { token: owner, body: { name: "Other", barcode: sugar.barcode, sellingPriceCents: 100 } });
    expect(byBarcode.status).toBe(409);
    expect(byBarcode.body.issues[0].path).toBe("barcode");
    const bySku = await call("POST", "/products", { token: owner, body: { name: "Other", sku: "sug-2kg", sellingPriceCents: 100 } });
    expect(bySku.body.issues[0].path).toBe("sku");
    const byName = await call("POST", "/products", { token: owner, body: { name: "SUGAR 2KG", sellingPriceCents: 100 } });
    expect(byName.body.issues[0].path).toBe("name");
  });

  it("rejects bad values with field messages", async () => {
    const r = await call("POST", "/products", { token: owner, body: {
      name: "X", barcode: "12", sellingPriceCents: -5, unit: "BUCKET", taxCategory: "LUXURY",
    } });
    expect(r.status).toBe(400);
    const paths = r.body.issues.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(["name", "barcode", "sellingPriceCents", "unit", "taxCategory"]));
  });
});

describe("finding products", () => {
  it("lists active products by name with a total for paging", async () => {
    const r = await call("GET", "/products?limit=1", { token: owner });
    expect(r.body.total).toBe(2);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0].name).toBe("Maize flour 2kg");
  });

  it("searches by part of the name, the SKU or the exact barcode", async () => {
    expect((await call("GET", "/products?q=sug", { token: owner })).body.items.map((p: { name: string }) => p.name)).toEqual(["Sugar 2kg"]);
    expect((await call("GET", "/products?q=SUG-2", { token: owner })).body.total).toBe(1);
    expect((await call("GET", "/products?q=6161100110017", { token: owner })).body.total).toBe(1);
    expect((await call("GET", "/products?q=100%25", { token: owner })).body.total).toBe(0); // "%" is not a wildcard
  });

  it("finds a product for the till by barcode or SKU", async () => {
    const r = await call("GET", "/products/lookup?code=6161100110017", { token: cashier });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe("Sugar 2kg");
    expect((await call("GET", "/products/lookup?code=nope", { token: cashier })).status).toBe(404);
  });

  it("lists categories with how many active products each has", async () => {
    const r = await call("GET", "/product-categories", { token: owner });
    expect(r.body).toEqual([{ id: expect.any(String), name: "Groceries", productCount: 2 }]);
  });
});

describe("who can do what", () => {
  it("cashiers can see products and prices but never buying prices", async () => {
    const r = await call("GET", "/products", { token: cashier });
    expect(r.status).toBe(200);
    expect(r.body.items[0]).not.toHaveProperty("costPriceCents");
  });

  it("cashiers cannot add or edit products", async () => {
    expect((await call("POST", "/products", { token: cashier, body: { name: "Gum", sellingPriceCents: 1000 } })).status).toBe(403);
  });

  it("someone without catalog.change_price can rename a product but not change its price", async () => {
    const id = (await call("GET", "/products/lookup?code=SUG-2KG", { token: clerk })).body.id;
    const rename = await call("PATCH", `/products/${id}`, { token: clerk, body: { name: "Sugar white 2kg" } });
    expect(rename.status).toBe(200);
    const reprice = await call("PATCH", `/products/${id}`, { token: clerk, body: { sellingPriceCents: 1 } });
    expect(reprice.status).toBe(403);
    expect(reprice.body.issues[0].path).toBe("sellingPriceCents");
    // sending the price unchanged (as a form does) is fine
    expect((await call("PATCH", `/products/${id}`, { token: clerk, body: { sellingPriceCents: 23_000, name: "Sugar 2kg" } })).status).toBe(200);
  });

  it("someone without finance.view_cost cannot set a buying price", async () => {
    const r = await call("POST", "/products", { token: clerk, body: { name: "Gum", sellingPriceCents: 1000, costPriceCents: 500 } });
    expect(r.status).toBe(403);
    expect(r.body.issues[0].path).toBe("costPriceCents");
  });
});

describe("changing products", () => {
  let id: string;
  beforeAll(async () => {
    id = (await call("GET", "/products/lookup?code=SUG-2KG", { token: owner })).body.id;
  });

  it("a price change is saved and logged as a price change with old and new price", async () => {
    const r = await call("PATCH", `/products/${id}`, { token: owner, body: { sellingPriceCents: 24_000 } });
    expect(r.body.sellingPriceCents).toBe(24_000);
    const logs = (await call("GET", "/audit-logs?limit=50", { token: owner })).body;
    const entry = logs.find((l: { action: string }) => l.action === "product.price_change");
    expect(entry).toMatchObject({ entityId: id, before: { sellingPriceCents: 23_000 }, after: { sellingPriceCents: 24_000 } });
  });

  it("archiving hides a product from the list and the till; restoring brings it back", async () => {
    await call("PATCH", `/products/${id}`, { token: owner, body: { status: "ARCHIVED" } });
    expect((await call("GET", "/products?q=sugar", { token: owner })).body.total).toBe(0);
    expect((await call("GET", "/products?status=ARCHIVED", { token: owner })).body.total).toBe(1);
    expect((await call("GET", "/products/lookup?code=SUG-2KG", { token: owner })).status).toBe(404);
    await call("PATCH", `/products/${id}`, { token: owner, body: { status: "ACTIVE" } });
    expect((await call("GET", "/products?q=sugar", { token: owner })).body.total).toBe(1);
  });

  it("clearing the category leaves the product without one", async () => {
    const r = await call("PATCH", `/products/${id}`, { token: owner, body: { category: "" } });
    expect(r.body.category).toBeNull();
    await call("PATCH", `/products/${id}`, { token: owner, body: { category: "Groceries" } });
  });
});

describe("importing from a spreadsheet", () => {
  const rows = [
    { row: 2, name: "Bread 400g", category: "Bakery", sellingPrice: 65, taxCategory: "Zero rated", barcode: 6161100550011 },
    { row: 3, name: "Tomatoes", category: "Fresh produce", unit: "kg", sellingPrice: "KES 120", costPrice: "80", taxCategory: "exempt" },
    { row: 4, name: "Sugar 2kg", sku: "SUG-2KG", sellingPrice: "250.00" }, // existing product: price update
  ];

  it("a dry run reports what would happen and saves nothing", async () => {
    const r = await call("POST", "/products/import", { token: owner, body: { dryRun: true, rows } });
    expect(r.body).toEqual({ dryRun: true, committed: false, created: 2, updated: 1, unchanged: 0, errors: [] });
    expect((await call("GET", "/products?q=bread", { token: owner })).body.total).toBe(0);
  });

  it("one bad row means nothing is saved, and every problem is listed by row", async () => {
    const r = await call("POST", "/products/import", { token: owner, body: { dryRun: false, rows: [
      ...rows,
      { row: 5, name: "Soda", sellingPrice: "abc" },
      { row: 6, name: "Juice", sellingPrice: 80, barcode: "6161100110017" }, // Sugar's barcode: Sugar again
      { row: 7, name: "Bread 400g", sellingPrice: 70 },                     // twice in the file
      { row: 8, name: "Rice", sellingPrice: 1.234 },
    ] } });
    expect(r.body.committed).toBe(false);
    expect(r.body.errors.map((e: { row: number }) => e.row)).toEqual([5, 6, 7, 8]);
    expect(r.body.errors[0].message).toMatch(/Selling price "abc"/);
    expect(r.body.errors[1].message).toMatch(/Row 4 already changes "Sugar 2kg"/);
    expect(r.body.errors[2].message).toMatch(/row 2/);
    expect((await call("GET", "/products?q=bread", { token: owner })).body.total).toBe(0);
  });

  it("saves a clean file, understanding everyday words for units and tax", async () => {
    const r = await call("POST", "/products/import", { token: owner, key: "import-1", body: { dryRun: false, rows } });
    expect(r.body).toMatchObject({ committed: true, created: 2, updated: 1, errors: [] });
    const tomatoes = (await call("GET", "/products?q=tomatoes", { token: owner })).body.items[0];
    expect(tomatoes).toMatchObject({ unit: "KG", sellingPriceCents: 12_000, costPriceCents: 8_000, taxCategory: "EXEMPT", category: { name: "Fresh produce" } });
    const bread = (await call("GET", "/products/lookup?code=6161100550011", { token: owner })).body;
    expect(bread.taxCategory).toBe("ZERO_RATED");
    expect((await call("GET", "/products/lookup?code=SUG-2KG", { token: owner })).body.sellingPriceCents).toBe(25_000);
  });

  it("importing the same file again changes nothing", async () => {
    const r = await call("POST", "/products/import", { token: owner, body: { dryRun: false, rows } });
    expect(r.body).toMatchObject({ committed: true, created: 0, updated: 0, unchanged: 3 });
  });

  it("an import cannot change prices for someone without catalog.change_price", async () => {
    const r = await call("POST", "/products/import", { token: clerk, body: { dryRun: true, rows: [{ row: 2, name: "Sugar 2kg", sku: "SUG-2KG", sellingPrice: 1 }] } });
    expect(r.body.errors[0]).toEqual({ row: 2, message: "You do not have permission to change selling prices" });
  });

  it("handles a few hundred rows in one go", async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ row: i + 2, name: `Item ${i}`, sku: `IT-${i}`, sellingPrice: 10 + i }));
    const r = await call("POST", "/products/import", { token: owner, body: { dryRun: false, rows: many } });
    expect(r.body).toMatchObject({ committed: true, created: 300 });
  }, 30_000);
});

describe("isolation between businesses", () => {
  it("another business sees none of these products and may reuse the same barcode", async () => {
    expect((await call("GET", "/products", { token: ownerB })).body.total).toBe(0);
    const r = await call("POST", "/products", { token: ownerB, body: { name: "Sugar 2kg", barcode: sugar.barcode, sellingPriceCents: 22_000 } });
    expect(r.status).toBe(201);
  });

  it("cannot read or change another business's product even with its id", async () => {
    const id = (await call("GET", "/products/lookup?code=SUG-2KG", { token: owner })).body.id;
    expect((await call("GET", `/products/${id}`, { token: ownerB })).status).toBe(404);
    expect((await call("PATCH", `/products/${id}`, { token: ownerB, body: { sellingPriceCents: 1 } })).status).toBe(404);
  });

  it("the app's database account cannot delete products, only archive them", async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.tenant_id', $1, true)", [A.tenantId]);
      await expect(c.query("delete from products")).rejects.toThrow(/permission denied/);
      await c.query("rollback");
    } finally {
      await c.end();
    }
  });
});