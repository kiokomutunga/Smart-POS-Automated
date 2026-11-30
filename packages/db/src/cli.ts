import { loadEnv, requireEnv } from "./env.js";
import { ensureDatabase, migrate, resetDatabase } from "./migrate.js";
import { DEMO, seed } from "./seed.js";

/**
 * Database commands, the same on Windows, macOS and Linux:
 *   pnpm db:setup    create the database if needed, migrate, add the demo business
 *   pnpm db:migrate  apply new migrations only
 *   pnpm db:seed     add the demo business
 *   pnpm db:reset    wipe the development database and set it up again
 */
async function main(command: string | undefined) {
  const envFile = loadEnv();
  const url = requireEnv("DATABASE_ADMIN_URL");
  const where = new URL(url);
  console.log(`Using database "${where.pathname.slice(1)}" on ${where.hostname}:${where.port || 5432}${envFile ? "" : " (no .env file found)"}`);

  switch (command) {
    case "setup":
      if (await ensureDatabase(url)) console.log("created the database");
      await migrate(url);
      await seed(url);
      console.log(`\nReady. Sign in with business code ${DEMO.businessCode}, ${DEMO.email} / ${DEMO.password}`);
      break;
    case "migrate":
      await ensureDatabase(url);
      await migrate(url);
      break;
    case "seed":
      await seed(url);
      break;
    case "reset":
      await resetDatabase(url);
      console.log("wiped the database");
      await migrate(url);
      await seed(url);
      break;
    default:
      console.log("Usage: cli.ts setup | migrate | seed | reset");
      process.exitCode = 1;
  }
}

main(process.argv[2]).catch((err: Error & { code?: string }) => {
  if (err.code === "ECONNREFUSED") {
    console.error("Cannot reach PostgreSQL. Is it installed and running? See README > Troubleshooting.");
  } else if (err.code === "28P01") {
    console.error("PostgreSQL rejected the password in DATABASE_ADMIN_URL. Check the password in your .env file.");
  } else {
    console.error(err.message);
  }
  process.exit(1);
});