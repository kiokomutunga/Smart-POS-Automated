import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createTestDatabase, type TestDatabase } from "./testing.js";
import { provisionTenant, type ProvisionResult } from "./provision.js";

let db: TestDatabase;
let app: pg.Pool;
let A: ProvisionResult;
let B: ProvisionResult;

/** Run statements as the app role inside one transaction scoped to a tenant. */
async function asTenant<T>(tenantId: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query("begin");
    if (tenantId) await c.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 20 });
  const owner = { fullName: "Owner", password: "a-long-password", pin: "1234" };
  A = await provisionTenant(db.adminUrl, {
    slug: "shop-a", name: "Shop A", branch: { code: "HQ", name: "A HQ" },
    owner: { ...owner, email: "owner@a.test" },
  });
  B = await provisionTenant(db.adminUrl, {
    slug: "shop-b", name: "Shop B", branch: { code: "HQ", name: "B HQ" },
    owner: { ...owner, email: "owner@b.test" },
  });
}, 60_000);

afterAll(async () => {
  await app?.end();
  await db?.drop();
});

describe("tenant isolation (Row-Level Security)", () => {
  it("sees nothing when no tenant is set (fails closed)", async () => {
    const rows = await asTenant(null, async (c) => (await c.query("select * from users")).rows);
    expect(rows).toHaveLength(0);
    const t = await asTenant(null, async (c) => (await c.query("select * from tenants")).rows);
    expect(t).toHaveLength(0);
  });

  it("sees only its own rows", async () => {
    const users = await asTenant(A.tenantId, async (c) => (await c.query("select tenant_id from users")).rows);
    expect(users.length).toBeGreaterThan(0);
    expect(users.every((u) => u.tenant_id === A.tenantId)).toBe(true);
    const tenants = await asTenant(A.tenantId, async (c) => (await c.query("select id from tenants")).rows);
    expect(tenants.map((t) => t.id)).toEqual([A.tenantId]);
  });

  it("cannot read another tenant's row even by id", async () => {
    const rows = await asTenant(A.tenantId, async (c) =>
      (await c.query("select * from branches where id = $1", [B.branchId])).rows);
    expect(rows).toHaveLength(0);
  });

  it("cannot update or delete another tenant's rows", async () => {
    const upd = await asTenant(A.tenantId, async (c) =>
      c.query("update branches set name = 'hacked' where id = $1", [B.branchId]));
    expect(upd.rowCount).toBe(0);
    const del = await asTenant(A.tenantId, async (c) =>
      c.query("delete from user_roles where tenant_id = $1", [B.tenantId]));
    expect(del.rowCount).toBe(0);
  });

  it("cannot insert a row for another tenant", async () => {
    await expect(asTenant(A.tenantId, (c) =>
      c.query("insert into branches (tenant_id, code, name) values ($1, 'X1', 'sneaky')", [B.tenantId]),
    )).rejects.toThrow(/row-level security/);
  });

  it("cannot switch to a privileged role or turn RLS off", async () => {
    await expect(asTenant(A.tenantId, (c) => c.query("set role kyapta_admin"))).rejects.toThrow();
    const rows = await asTenant(null, async (c) => {
      await c.query("set local row_security = off").catch(() => undefined);
      return (await c.query("select * from users")).rows;
    }).catch(() => []);
    expect(rows).toHaveLength(0);
  });

  it("does not leak the tenant setting to the next transaction on the same connection", async () => {
    const c = await app.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.tenant_id', $1, true)", [A.tenantId]);
      await c.query("commit");
      const rows = (await c.query("select * from users")).rows;
      expect(rows).toHaveLength(0);
    } finally {
      c.release();
    }
  });
});

describe("pre-tenant authentication lookups", () => {
  it("finds a user by business code and email without opening the tables", async () => {
    const rows = await asTenant(null, async (c) =>
      (await c.query("select * from auth_find_user('shop-b', 'OWNER@b.test')")).rows);
    expect(rows).toHaveLength(1);
    expect(rows[0].tenant_id).toBe(B.tenantId);
  });
  it("returns nothing for the wrong business code", async () => {
    const rows = await asTenant(null, async (c) =>
      (await c.query("select * from auth_find_user('shop-a', 'owner@b.test')")).rows);
    expect(rows).toHaveLength(0);
  });
});

describe("audit log", () => {
  it("chains each entry to the previous one", async () => {
    const rows = await asTenant(A.tenantId, async (c) => {
      for (const action of ["login", "price.change", "logout"]) {
        await c.query(
          "insert into audit_logs (tenant_id, action, entity_type, entity_id, after) values ($1, $2, 'test', '1', $3)",
          [A.tenantId, action, JSON.stringify({ action })],
        );
      }
      return (await c.query("select seq, prev_hash, hash from audit_logs order by seq")).rows;
    });
    expect(rows.map((r) => Number(r.seq))).toEqual([1, 2, 3]);
    expect(rows[0].prev_hash).toBeNull();
    expect(rows[1].prev_hash.equals(rows[0].hash)).toBe(true);
    expect(rows[2].prev_hash.equals(rows[1].hash)).toBe(true);
  });

  it("keeps a separate chain per tenant", async () => {
    const rows = await asTenant(B.tenantId, async (c) => {
      await c.query("insert into audit_logs (tenant_id, action, entity_type) values ($1, 'login', 'user')", [B.tenantId]);
      return (await c.query("select seq from audit_logs")).rows;
    });
    expect(rows.map((r) => Number(r.seq))).toEqual([1]);
  });

  it("refuses updates and deletes", async () => {
    await expect(asTenant(A.tenantId, (c) => c.query("update audit_logs set action = 'x'"))).rejects.toThrow();
    await expect(asTenant(A.tenantId, (c) => c.query("delete from audit_logs"))).rejects.toThrow();
  });
});

describe("document numbering", () => {
  it("issues formatted numbers", async () => {
    const n = await asTenant(B.tenantId, async (c) =>
      (await c.query("select next_document_number('HQ', 'INVOICE') as n")).rows[0].n);
    expect(n).toBe("HQ-INV-000001");
  });

  it("is gap-free under 40 concurrent requests, with rollbacks returning their numbers", async () => {
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        asTenant(A.tenantId, async (c) => {
          const n = (await c.query("select next_document_number('HQ', 'INVOICE') as n")).rows[0].n as string;
          if (i % 5 === 0) throw new Error("simulated failure");
          return n;
        }).catch(() => null),
      ),
    );
    const issued = results.filter((n): n is string => n !== null).map((n) => Number(n.slice(-6))).sort((a, b) => a - b);
    expect(issued).toHaveLength(32);
    expect(issued).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
  });

  it("fails clearly for an unknown sequence", async () => {
    await expect(asTenant(A.tenantId, (c) => c.query("select next_document_number('XX', 'INVOICE')")))
      .rejects.toThrow(/no document sequence/);
  });
});
