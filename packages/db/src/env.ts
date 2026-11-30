import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Load the repository's .env file into process.env, on any operating system,
 * without shell tricks. Searches from the current folder upwards and stops at
 * the repository root (the folder with pnpm-workspace.yaml). Variables that are
 * already set win over the file, so CI and hosting settings are never overridden.
 * Returns the path it loaded, or null if there was no .env file.
 */
export function loadEnv(start: string = process.cwd()): string | null {
  let dir = start;
  for (;;) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) {
      apply(readFileSync(candidate, "utf8"));
      return candidate;
    }
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function apply(text: string): void {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(" #");
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

/** Read a required setting, with a message that says exactly what to do. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Copy .env.example to .env in the project folder and fill in your PostgreSQL password.`,
    );
  }
  return value;
}