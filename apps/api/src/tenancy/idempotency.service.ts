import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Inject, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { idempotencyKeys, type Tx } from "@kyapta/db";
import { and, eq, sql } from "drizzle-orm";
import { TenantDb } from "./tenant-db.service.js";
import type { RequestContext } from "../common/context.js";

export interface IdempotentResult<T> {
  replayed: boolean;
  value: T;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/**
 * Exactly-once writes (spec section 13). The key row and the business change
 * are written in the SAME transaction:
 *  - first request: key inserted, work done, result stored, all committed together
 *  - concurrent duplicate: blocks on the key row until the first commits, then replays
 *  - later duplicate: replays the stored result
 *  - same key, different body: 422, never silently applied
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(TenantDb) private readonly tdb: TenantDb) {}

  async run<T>(
    ctx: RequestContext,
    key: string | undefined,
    body: unknown,
    work: (tx: Tx) => Promise<T>,
  ): Promise<IdempotentResult<T>> {
    if (!key || key.length < 8 || key.length > 200) {
      throw new BadRequestException("Idempotency-Key header is required (8-200 characters)");
    }
    const requestHash = createHash("sha256").update(stableStringify(body)).digest("hex");

    return this.tdb.run(ctx, async (tx) => {
      const inserted = await tx
        .insert(idempotencyKeys)
        .values({ tenantId: ctx.tenantId, key, requestHash })
        .onConflictDoNothing()
        .returning({ key: idempotencyKeys.key });

      if (inserted.length === 0) {
        const [existing] = await tx
          .select()
          .from(idempotencyKeys)
          .where(and(eq(idempotencyKeys.tenantId, ctx.tenantId), eq(idempotencyKeys.key, key)))
          .for("update");
        if (!existing) throw new ConflictException("Idempotency key is being processed; retry shortly");
        if (existing.requestHash !== requestHash) {
          throw new UnprocessableEntityException("Idempotency-Key was already used with a different request");
        }
        if (!existing.completedAt) throw new ConflictException("Request with this key is still in progress");
        return { replayed: true, value: existing.response as T };
      }

      const value = await work(tx);
      await tx
        .update(idempotencyKeys)
        .set({ response: value as unknown as object, statusCode: 200, completedAt: sql`now()` })
        .where(and(eq(idempotencyKeys.tenantId, ctx.tenantId), eq(idempotencyKeys.key, key)));
      return { replayed: false, value };
    });
  }
}
