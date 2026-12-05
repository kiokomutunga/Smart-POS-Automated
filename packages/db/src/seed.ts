import pg from "pg";
import { provisionTenant } from "./provision.js";

export const DEMO = {
  businessCode: "demo-duka",
  email: "owner@demo-duka.test",
  password: "change-me-please",
  pin: "1234",
};

/** Sample shelf for the demo shop: name, category, price and cost in KES, VAT category, unit, barcode. */
const DEMO_PRODUCTS: ReadonlyArray<[string, string, number, number, string, string, string | null]> = [
  ["Sugar 2kg", "Groceries", 230, 205, "STANDARD", "PCS", "6161100110017"],
  ["Maize flour 2kg", "GroceriesPr", 150.75, 132, "EXEMPT", "PCS", "6161100220013"],
  ["Rice pishori 1kg", "Groceries", 210, 180, "STANDARD", "PCS", "6161100330019"],
  ["Cooking oil 1L", "Groceries", 345, 300, "STANDARD", "PCS", "6161100440015"],
  ["Bread 400g", "Bakery", 65, 55, "ZERO_RATED", "PCS", "6161100550011"],
  ["Fresh milk 500ml", "Dairy", 60, 50, "EXEMPT", "PCS", "6161100660017"],
  ["Eggs tray (30)", "Dairy", 450, 390, "EXEMPT", "PCS", null],
  ["Tomatoes", "Fresh produce", 120, 80, "EXEMPT", "KG", null],
  ["Bar soap 800g", "Household", 185, 150, "STANDARD", "PCS", "6161100770013"],
  ["Toilet paper 10-pack", "Household", 520, 455, "STANDARD", "PACK", "6161100880019"],
  ["Soda 500ml", "Drinks", 70, 52, "STANDARD", "PCS", "5449000000996"],
  ["Drinking water 1L", "Drinks", 60, 38, "STANDARD", "PCS", "6161100990015"],
];

/** Local development data: one demo shop you can sign in to. Safe to run twice. */
export async function seed(adminUrl: string, log: (msg: string) => void = console.log): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const exists = await client.query("select 1 from tenants where slug = $1", [DEMO.businessCode]);
    if (exists.rowCount) {
      log(`demo business "${DEMO.businessCode}" already exists`);
    } else {
      await provisionTenant(adminUrl, {
        slug: DEMO.businessCode,
        name: "Demo Duka Ltd",
        kraPin: "P051234567X",
        vatRegistered: true,
        branch: { code: "HQ", name: "Nairobi CBD" },
        owner: { fullName: "Demo Owner", email: DEMO.email, password: DEMO.password, pin: DEMO.pin },
      });
      log(`created demo business "${DEMO.businessCode}"`);
    }
    await seedProducts(client, log);

        await seedProducts(client, log);
    await seedStock(client, log);
    
  } finally {
    await client.end();
  }
}

/** Adds the sample shelf once, only if the demo shop has no products yet. */
async function seedProducts(client: pg.Client, log: (msg: string) => void): Promise<void> {
  const t = await client.query<{ id: string }>("select id from tenants where slug = $1", [DEMO.businessCode]);
  const tenantId = t.rows[0]!.id;
  const has = await client.query("select 1 from products where tenant_id = $1 limit 1", [tenantId]);
  if (has.rowCount) {
    log("demo products already exist, nothing to do");
    return;
  }
  await client.query("begin");
  try {
    for (const [name, category, price, cost, tax, unit, barcode] of DEMO_PRODUCTS) {
      const c = await client.query<{ id: string }>(
        `insert into product_categories (tenant_id, name) values ($1, $2)
           on conflict (tenant_id, name) do update set name = excluded.name returning id`,
        [tenantId, category],
      );
      await client.query(
        `insert into products (tenant_id, name, barcode, category_id, unit, selling_price_cents, cost_price_cents, tax_category)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [tenantId, name, barcode, c.rows[0]!.id, unit, Math.round(price * 100), Math.round(cost * 100), tax],
      );
    }
    await client.query("commit");
    log(`added ${DEMO_PRODUCTS.length} demo products`);
  } catch (err) {
    await client.query("rollback");
    throw err;
  }
}


/**
 * A first delivery for the demo shop's HQ, so the Stock page has something to show:
 * most items well stocked, a few running low and one out of stock.
 */
async function seedStock(client: pg.Client, log: (msg: string) => void): Promise<void> {
  const t = await client.query<{ id: string }>("select id from tenants where slug = $1", [DEMO.businessCode]);
  const tenantId = t.rows[0]!.id;
  const has = await client.query("select 1 from stock_movements where tenant_id = $1 limit 1", [tenantId]);
  if (has.rowCount) {
    log("demo stock already exists, nothing to do");
    return;
  }
  const ids = await client.query<{ branch_id: string; user_id: string }>(
    `select b.id as branch_id, u.id as user_id from branches b, users u
      where b.tenant_id = $1 and u.tenant_id = $1 and b.code = 'HQ' and u.email = $2`,
    [tenantId, DEMO.email],
  );
  const { branch_id: branchId, user_id: userId } = ids.rows[0]!;
  // name -> [quantity received, reorder level]; Drinking water is left out, so it shows as out of stock
  const plan: Record<string, [number, number]> = {
    "Sugar 2kg": [40, 10], "Maize flour 2kg": [60, 15], "Rice pishori 1kg": [8, 10], "Cooking oil 1L": [24, 6],
    "Bread 400g": [3, 10], "Fresh milk 500ml": [30, 12], "Eggs tray (30)": [6, 2], "Tomatoes": [12.5, 5],
    "Bar soap 800g": [20, 5], "Toilet paper 10-pack": [15, 4], "Soda 500ml": [48, 24],
  };
  await client.query("begin");
  try {
    // next_document_number reads the tenant from app.tenant_id, as it does for the API
    await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const n = await client.query<{ n: string }>("select next_document_number('HQ', 'GRN') as n");
    const r = await client.query<{ id: string }>(
      `insert into stock_receipts (tenant_id, branch_id, number, supplier_name, supplier_ref, received_by)
         values ($1, $2, $3, 'Jumla Wholesalers', 'INV-88213', $4) returning id`,
      [tenantId, branchId, n.rows[0]!.n, userId],
    );
    const receiptId = r.rows[0]!.id;
    const products = await client.query<{ id: string; name: string; cost: string }>(
      "select id, name, cost_price_cents as cost from products where tenant_id = $1", [tenantId]);
    for (const p of products.rows) {
      const entry = plan[p.name];
      if (!entry) continue;
      const qty = Math.round(entry[0] * 1000);
      await client.query(
        `insert into stock_receipt_lines (tenant_id, receipt_id, product_id, qty_milli, unit_cost_cents) values ($1, $2, $3, $4, $5)`,
        [tenantId, receiptId, p.id, qty, p.cost]);
      await client.query(
        `insert into stock_levels (tenant_id, branch_id, product_id, qty_milli, reorder_level_milli) values ($1, $2, $3, $4, $5)`,
        [tenantId, branchId, p.id, qty, entry[1] * 1000]);
      await client.query(
        `insert into stock_movements (tenant_id, branch_id, product_id, kind, qty_change_milli, balance_after_milli, receipt_id, user_id)
           values ($1, $2, $3, 'RECEIVE', $4, $4, $5, $6)`,
        [tenantId, branchId, p.id, qty, receiptId, userId]);
    }
    await client.query("commit");
    log(`added demo stock (${n.rows[0]!.n})`);
  } catch (err) {
    await client.query("rollback");
    throw err;
  }
}