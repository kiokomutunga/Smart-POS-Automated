import { provisionTenant } from "./provision.js";

/** Local development data: one demo shop you can log in to. */
async function main() {
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) throw new Error("DATABASE_ADMIN_URL is not set");
  const r = await provisionTenant(url, {
    slug: "demo-duka",
    name: "Demo Duka Ltd",
    kraPin: "P051234567X",
    vatRegistered: true,
    branch: { code: "HQ", name: "Nairobi CBD" },
    owner: { fullName: "Demo Owner", email: "owner@demo-duka.test", password: "change-me-please", pin: "1234" },
  });
  console.log("Seeded tenant demo-duka", r);
  console.log("Log in with business code demo-duka, owner@demo-duka.test / change-me-please");
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
