import { hash, verify } from "@node-rs/argon2";

// Argon2id with OWASP-recommended minimums.
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashSecret(secret: string): Promise<string> {
  return hash(secret, OPTIONS);
}

export async function verifySecret(stored: string | null | undefined, secret: string): Promise<boolean> {
  if (!stored) return false;
  try {
    return await verify(stored, secret);
  } catch {
    return false;
  }
}

/** A real hash of a random value, used to keep timing equal when the user does not exist. */
let dummy: Promise<string> | undefined;
export function dummyHash(): Promise<string> {
  dummy ??= hashSecret(`dummy-${Math.random()}`);
  return dummy;
}

export function isValidPin(pin: string): boolean {
  return /^\d{4}$/.test(pin);
}

export function passwordProblem(password: string): string | null {
  if (password.length < 10) return "Password must be at least 10 characters";
  if (password.length > 200) return "Password is too long";
  return null;
}
