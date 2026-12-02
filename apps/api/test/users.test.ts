import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import pg from "pg";
import { provisionTenant, type ProvisionResult } from "@kyapta/db";
import { createTestDatabase, type TestDatabase } from "@kyapta/db/testing";
import { createApp } from "../src/bootstrap.js";
import { loadConfig } from "../src/config.js";

let db: TestDatabase;
let app: INestApplication;
let base: string;
let A: ProvisionResult;
let B: ProvisionResult;
let owner: string; // owner session token for shop A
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

async function call(method: string, path: string, opts: { token?: string; body?: unknown; key?: string | false } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (method === "POST" && path === "/users" && opts.key !== false) headers["idempotency-key"] = opts.key ?? `test-key-${++keyN}`;
  const res = await fetch(base + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function login(businessCode: string, email: string, password: string, kind: "WEB" | "POS" = "WEB") {
  const r = await call("POST", "/auth/login", { body: { businessCode, email, password, kind, deviceId: kind === "POS" ? "till-01" : undefined } });
  return r.body?.token as string;
}

beforeAll(async () => {
  db = await createTestDatabase();
  const o = { fullName: "Owner", password: "a-long-password", pin: "1234" };
  A = await provisionTenant(db.adminUrl, { slug: "shop-a", name: "Shop A", branch: { code: "HQ", name: "A HQ" }, owner: { ...o, email: "owner@a.test" } });
  B = await provisionTenant(db.adminUrl, { slug: "shop-b", name: "Shop B", branch: { code: "HQ", name: "B HQ" }, owner: { ...o, email: "owner@b.test" } });
  app = await createApp(loadConfig({ DATABASE_URL: db.appUrl } as NodeJS.ProcessEnv));
  await app.listen(0);
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  owner = await login("shop-a", "owner@a.test", "a-long-password");
}, 60_000);

afterAll(async () => {
  await app?.close();
  await db?.drop();
});

describe("listing staff and roles", () => {
  it("lists the business's own staff with their role and branch", async () => {
    const r = await call("GET", "/users", { token: owner });
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toMatchObject({ email: "owner@a.test", role: { name: "Owner" }, hasPin: true, canSignInToBackOffice: true });
    expect(JSON.stringify(r.body)).not.toMatch(/hash/i);
  });

  it("lists roles with their permissions and whether you may assign them", async () => {
    const r = await call("GET", "/roles", { token: owner });
    expect(r.body.map((x: { name: string }) => x.name)).toEqual(["Accountant", "Branch Manager", "Cashier", "Owner", "Storekeeper"]);
    expect(r.body.every((x: { assignable: boolean }) => x.assignable)).toBe(true);
  });
});

describe("adding staff", () => {
  it("adds a cashier who can then sign in to the back office", async () => {
    const r = await call("POST", "/users", { token: owner, body: {
      fullName: "Wanjiku Kamau", email: "Wanjiku@A.test", password: "cashier-password", pin: "4321",
      roleId: A.roleIds.Cashier, branchId: A.branchId,
    } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ fullName: "Wanjiku Kamau", email: "wanjiku@a.test", role: { name: "Cashier" }, branch: { code: "HQ" } });
    expect(await login("shop-a", "wanjiku@a.test", "cashier-password")).toMatch(/^kys_/);
  });

  it("adds till-only staff with just a PIN, who can switch in on a till", async () => {
    const r = await call("POST", "/users", { token: owner, body: { fullName: "Otieno", pin: "5555", roleId: A.roleIds.Cashier } });
    expect(r.status).toBe(201);
    expect(r.body.canSignInToBackOffice).toBe(false);
    const till = await login("shop-a", "owner@a.test", "a-long-password", "POS");
    const sw = await call("POST", "/auth/pin-switch", { token: till, body: { userId: r.body.id, pin: "5555" } });
    expect(sw.status).toBe(200);
  });

  it("rejects missing or half-filled details with clear messages", async () => {
    const noLogin = await call("POST", "/users", { token: owner, body: { fullName: "Nobody", roleId: A.roleIds.Cashier } });
    expect(noLogin.status).toBe(400);
    expect(noLogin.body.issues[0].message).toMatch(/login|PIN/);
    const emailOnly = await call("POST", "/users", { token: owner, body: { fullName: "Half", email: "half@a.test", roleId: A.roleIds.Cashier } });
    expect(emailOnly.status).toBe(400);
    const shortPw = await call("POST", "/users", { token: owner, body: { fullName: "Short", email: "s@a.test", password: "short", roleId: A.roleIds.Cashier } });
    expect(shortPw.status).toBe(400);
  });

  it("refuses a duplicate email in the same business", async () => {
    const r = await call("POST", "/users", { token: owner, body: { fullName: "Copy", email: "wanjiku@a.test", password: "another-password", roleId: A.roleIds.Cashier } });
    expect(r.status).toBe(409);
  });

  it("allows the same email in a different business", async () => {
    const ownerB = await login("shop-b", "owner@b.test", "a-long-password");
    const r = await call("POST", "/users", { token: ownerB, body: { fullName: "Wanjiku at B", email: "wanjiku@a.test", password: "cashier-password", roleId: B.roleIds.Cashier } });
    expect(r.status).toBe(201);
  });

  it("cannot use a role or branch from another business", async () => {
    const role = await call("POST", "/users", { token: owner, body: { fullName: "X", pin: "1111", roleId: B.roleIds.Cashier } });
    expect(role.status).toBe(400);
    const branch = await call("POST", "/users", { token: owner, body: { fullName: "X", pin: "1111", roleId: A.roleIds.Cashier, branchId: B.branchId } });
    expect(branch.status).toBe(400);
  });

  it("creates once when the same request is retried", async () => {
    const body = { fullName: "Retry Person", pin: "2222", roleId: A.roleIds.Cashier };
    const first = await call("POST", "/users", { token: owner, body, key: "retry-user-0001" });
    const again = await call("POST", "/users", { token: owner, body, key: "retry-user-0001" });
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.replayed).toBe(true);
  });

  it("is limited to people with users.manage", async () => {
    const cashier = await login("shop-a", "wanjiku@a.test", "cashier-password");
    expect((await call("GET", "/users", { token: cashier })).status).toBe(403);
    expect((await call("POST", "/users", { token: cashier, body: { fullName: "Sneaky", pin: "1111", roleId: A.roleIds.Owner } })).status).toBe(403);
  });
});

describe("changing staff", () => {
  let staffId: string;
  beforeAll(async () => {
    const r = await call("POST", "/users", { token: owner, body: { fullName: "Mwangi", email: "mwangi@a.test", password: "mwangi-password", pin: "7777", roleId: A.roleIds.Cashier } });
    staffId = r.body.id;
  });

  it("changes role and branch", async () => {
    const r = await call("PATCH", `/users/${staffId}`, { token: owner, body: { roleId: A.roleIds["Branch Manager"], branchId: A.branchId } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ role: { name: "Branch Manager" }, branch: { code: "HQ" } });
  });

  it("disabling signs the person out everywhere and blocks sign-in", async () => {
    const theirSession = await login("shop-a", "mwangi@a.test", "mwangi-password");
    expect((await call("GET", "/auth/me", { token: theirSession })).status).toBe(200);
    const r = await call("PATCH", `/users/${staffId}`, { token: owner, body: { status: "DISABLED" } });
    expect(r.body.status).toBe("DISABLED");
    expect((await call("GET", "/auth/me", { token: theirSession })).status).toBe(401);
    expect(await login("shop-a", "mwangi@a.test", "mwangi-password")).toBeUndefined();
    await call("PATCH", `/users/${staffId}`, { token: owner, body: { status: "ACTIVE" } });
    expect(await login("shop-a", "mwangi@a.test", "mwangi-password")).toMatch(/^kys_/);
  });

  it("resets a PIN and unlocks the account", async () => {
    await admin("update users set failed_logins = 5, locked_until = now() + interval '1 hour' where id = $1", [staffId]);
    expect((await call("POST", `/users/${staffId}/pin`, { token: owner, body: { pin: "8888" } })).status).toBe(204);
    const till = await login("shop-a", "owner@a.test", "a-long-password", "POS");
    expect((await call("POST", "/auth/pin-switch", { token: till, body: { userId: staffId, pin: "8888" } })).status).toBe(200);
  });

  it("resets a password and signs the person out", async () => {
    const old = await login("shop-a", "mwangi@a.test", "mwangi-password");
    expect((await call("POST", `/users/${staffId}/password`, { token: owner, body: { password: "brand-new-password" } })).status).toBe(204);
    expect((await call("GET", "/auth/me", { token: old })).status).toBe(401);
    expect(await login("shop-a", "mwangi@a.test", "brand-new-password")).toMatch(/^kys_/);
  });

  it("records every change in the audit log without secrets", async () => {
    const logs = await call("GET", "/audit-logs?limit=200", { token: owner });
    const actions = logs.body.map((l: { action: string }) => l.action);
    expect(actions).toEqual(expect.arrayContaining(["user.create", "user.update", "user.pin_reset", "user.password_reset"]));
    expect(JSON.stringify(logs.body)).not.toMatch(/8888|brand-new-password|hash/i);
  });
});

describe("safety rules", () => {
  it("you cannot disable yourself or change your own role", async () => {
    const me = (await call("GET", "/auth/me", { token: owner })).body.user.id;
    expect((await call("PATCH", `/users/${me}`, { token: owner, body: { status: "DISABLED" } })).status).toBe(409);
    expect((await call("PATCH", `/users/${me}`, { token: owner, body: { roleId: A.roleIds.Cashier } })).status).toBe(409);
  });

  it("the business always keeps at least one active Owner", async () => {
    // a Deputy has every Owner permission but is not an Owner, so only the last-Owner rule can stop them
    const perms = await admin(`select permission_code from role_permissions where role_id = $1`, [A.roleIds.Owner]);
    const deputy = await admin(`insert into roles (tenant_id, name) values ($1, 'Deputy') returning id`, [A.tenantId]);
    for (const p of perms.rows) {
      await admin(`insert into role_permissions (tenant_id, role_id, permission_code) values ($1, $2, $3)`, [A.tenantId, deputy.rows[0].id, p.permission_code]);
    }
    await call("POST", "/users", { token: owner, body: { fullName: "Deputy", email: "deputy@a.test", password: "deputy-password", roleId: deputy.rows[0].id } });
    const dep = await login("shop-a", "deputy@a.test", "deputy-password");
    const me = (await call("GET", "/auth/me", { token: owner })).body.user.id;

    const demote = await call("PATCH", `/users/${me}`, { token: dep, body: { roleId: A.roleIds.Accountant } });
    expect(demote.status).toBe(409);
    expect(demote.body.message).toMatch(/at least one active Owner/);
    expect((await call("PATCH", `/users/${me}`, { token: dep, body: { status: "DISABLED" } })).status).toBe(409);

    // with a second Owner, demoting the first is allowed
    await call("POST", "/users", { token: owner, body: { fullName: "Co-owner", email: "co@a.test", password: "co-owner-password", roleId: A.roleIds.Owner } });
    expect((await call("PATCH", `/users/${me}`, { token: dep, body: { roleId: A.roleIds.Accountant } })).status).toBe(200);
    await call("PATCH", `/users/${me}`, { token: dep, body: { roleId: A.roleIds.Owner } });
    owner = await login("shop-a", "owner@a.test", "a-long-password");
  });

  it("nobody can hand out more power than they have", async () => {
    // a custom role that may manage staff but has none of the Owner's other powers
    const r = await admin(`insert into roles (tenant_id, name) values ($1, 'HR Officer') returning id`, [A.tenantId]);
    await admin(`insert into role_permissions (tenant_id, role_id, permission_code) values ($1, $2, 'users.manage')`, [A.tenantId, r.rows[0].id]);
    await call("POST", "/users", { token: owner, body: { fullName: "HR", email: "hr@a.test", password: "hr-officer-password", roleId: r.rows[0].id } });
    const hr = await login("shop-a", "hr@a.test", "hr-officer-password");

    const roles = (await call("GET", "/roles", { token: hr })).body;
    expect(roles.find((x: { name: string }) => x.name === "Owner").assignable).toBe(false);
    expect((await call("POST", "/users", { token: hr, body: { fullName: "Boss", pin: "1212", roleId: A.roleIds.Owner } })).status).toBe(403);
    const me = (await call("GET", "/auth/me", { token: owner })).body.user.id;
    expect((await call("PATCH", `/users/${me}`, { token: hr, body: { status: "DISABLED" } })).status).toBe(403);
  });
});