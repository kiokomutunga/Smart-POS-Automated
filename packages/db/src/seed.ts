import pg from "pg";
import { provisionTenant } from "./provision.js";

export const DEMO = {
  businessCode: "demo-duka",
  email: "owner@demo-duka.test",
  password: "change-me-please",
  pin: "1234",
};

/** Local development data: one demo shop you can sign in to. Safe to run twice. */
export async function seed(adminUrl: string, log: (msg: string) => void = console.log): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  const exists = await client
    .query("select 1 from tenants where slug = $1", [DEMO.businessCode])
    .finally(() => client.end());
  if (exists.rowCount) {
    log(`demo business "${DEMO.businessCode}" already exists, nothing to do`);
    return;
  }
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