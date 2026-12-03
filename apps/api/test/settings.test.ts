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
let B: ProvisionResult;
let owner: string;
let ownerB: string;
let cashier: string;

async function admin(sql: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: db.adminUrl });
  await c.connect();
  try {
    return await c.query(sql, params);
  } finally {
    await c.end();
  }
}

async function call(method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function login(businessCode: string, email: string, password: string) {
  return (await call("POST", "/auth/login", { body: { businessCode, email, password } })).body?.token as string;
}

beforeAll(async () => {
  db = await createTestDatabase();
  const o = { fullName: "Owner", password: "a-long-password" };
  A = await provisionTenant(db.adminUrl, { slug: "shop-a", name: "Shop A Ltd", branch: { code: "HQ", name: "A HQ" }, owner: { ...o, email: "owner@a.test" } });
  B = await provisionTenant(db.adminUrl, { slug: "shop-b", name: "Shop B Ltd", branch: { code: "HQ", name: "B HQ" }, owner: { ...o, email: "owner@b.test" } });
  const c = await admin(`insert into users (tenant_id, email, full_name, password_hash) values ($1, 'cashier@a.test', 'Cashier', $2) returning id`,
    [A.tenantId, await hashSecret("cashier-password")]);
  await admin(`insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)`, [A.tenantId, c.rows[0].id, A.roleIds.Cashier]);
  app = await createApp(loadConfig({ DATABASE_URL: db.appUrl } as NodeJS.ProcessEnv));
  await app.listen(0);
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  owner = await login("shop-a", "owner@a.test", "a-long-password");
  ownerB = await login("shop-b", "owner@b.test", "a-long-password");
  cashier = await login("shop-a", "cashier@a.test", "cashier-password");
}, 60_000);

afterAll(async () => {
  await app?.close();
  await db?.drop();
});

describe("reading settings", () => {
  it("returns the business's own settings with sensible defaults", async () => {
    const r = await call("GET", "/settings", { token: owner });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      name: "Shop A Ltd", slug: "shop-a", currency: "KES", vatRegistered: false,
      pricesIncludeTax: true, cashRoundingCents: 100, kraPin: null,
    });
  });

  it("can be read by anyone signed in, because tills print receipts", async () => {
    expect((await call("GET", "/settings", { token: cashier })).status).toBe(200);
  });
});

describe("changing settings", () => {
  it("saves details and returns the new values", async () => {
    const r = await call("PATCH", "/settings", { token: owner, body: {
      name: "Shop A Traders Ltd", kraPin: "p051234567x", phone: "0712 345 678", email: "Info@ShopA.co.ke",
      address: "Moi Avenue, Nairobi", receiptFooter: "Thank you for shopping with us!", cashRoundingCents: 500,
    } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      name: "Shop A Traders Ltd", kraPin: "P051234567X", phone: "0712 345 678", email: "info@shopa.co.ke",
      cashRoundingCents: 500,
    });
  });

  it("turns on VAT once a KRA PIN is present", async () => {
    const r = await call("PATCH", "/settings", { token: owner, body: { vatRegistered: true, pricesIncludeTax: false } });
    expect(r.body).toMatchObject({ vatRegistered: true, pricesIncludeTax: false });
  });

  it("clears an optional field when it is left empty", async () => {
    const r = await call("PATCH", "/settings", { token: owner, body: { address: "" } });
    expect(r.body.address).toBeNull();
  });

  it("records only what changed in the audit log", async () => {
    const logs = (await call("GET", "/audit-logs?limit=50", { token: owner })).body;
    const last = logs.find((l: { action: string }) => l.action === "settings.update");
    expect(last.before).toEqual({ address: "Moi Avenue, Nairobi" });
    expect(last.after).toEqual({ address: null });
  });
});

describe("validation", () => {
  it("refuses VAT registration without a KRA PIN", async () => {
    const r = await call("PATCH", "/settings", { token: ownerB, body: { vatRegistered: true } });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/KRA PIN/);
  });

  it("refuses removing the KRA PIN while VAT registered", async () => {
    const r = await call("PATCH", "/settings", { token: owner, body: { kraPin: "" } });
    expect(r.status).toBe(400);
  });

  it("rejects badly formed values with field messages", async () => {
    const r = await call("PATCH", "/settings", { token: owner, body: { kraPin: "12345", phone: "abc", cashRoundingCents: 250 } });
    expect(r.status).toBe(400);
    const paths = r.body.issues.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(["kraPin", "phone", "cashRoundingCents"]));
  });

  it("does not accept fields that are not settings", async () => {
    const r = await call("PATCH", "/settings", { token: owner, body: { status: "ACTIVE" } });
    expect(r.status).toBe(400);
  });
});

describe("protection", () => {
  it("only people with settings.manage can change settings", async () => {
    const r = await call("PATCH", "/settings", { token: cashier, body: { name: "Hacked" } });
    expect(r.status).toBe(403);
  });

  it("one business's change never touches another", async () => {
    const b = await call("GET", "/settings", { token: ownerB });
    expect(b.body.name).toBe("Shop B Ltd");
    expect(b.body.kraPin).toBeNull();
  });

  it("the app's database account cannot change subscription status, even directly", async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.tenant_id', $1, true)", [A.tenantId]);
      await expect(c.query("update tenants set status = 'ACTIVE'")).rejects.toThrow(/permission denied/);
      await c.query("rollback");
    } finally {
      await c.end();
    }
  });
});