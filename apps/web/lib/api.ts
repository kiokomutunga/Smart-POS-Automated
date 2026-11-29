export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(public status: number, message: string, public body: unknown) {
    super(message);
  }
}

/**
 * Calls the Kyapta API with the httpOnly session cookie. Writes pass an
 * idempotency key so a double-click or a retry never creates something twice.
 */
export async function api<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("content-type", "application/json");
  if (init.idempotencyKey) headers.set("idempotency-key", init.idempotencyKey);
  const res = await fetch(`${API_URL}${path}`, { ...init, headers, credentials: "include" });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const message = typeof body?.message === "string" ? body.message : `Request failed (${res.status})`;
    throw new ApiError(res.status, message, body);
  }
  return body as T;
}

export interface Me {
  user: { id: string; fullName: string; email: string | null };
  tenant: { id: string; name: string; slug: string; status: string; kraPin: string | null; vatRegistered: boolean };
  roles: { name: string; branchId: string | null }[];
  permissions: string[];
  sessionKind: "WEB" | "POS";
}

export interface Branch {
  id: string;
  code: string;
  name: string;
  createdAt: string;
}

export interface AuditRow {
  seq: number;
  occurredAt: string;
  action: string;
  entityType: string;
  entityId: string | null;
}
