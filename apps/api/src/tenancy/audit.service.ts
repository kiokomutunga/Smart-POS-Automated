import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { auditLogs, type Tx } from "@kyapta/db";
import { sql } from "drizzle-orm";
import type { RequestContext } from "../common/context.js";

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

type Actor = Pick<RequestContext, "tenantId" | "userId" | "ip" | "deviceId">;

/**
 * Writes to the append-only audit log. Always called with the transaction that
 * made the change, so the change and its audit row commit or fail together.
 * The hash chain itself is computed by a database trigger.
 */
@Injectable()
export class AuditService {
  async record(tx: Tx, actor: Actor, entry: AuditEntry): Promise<void> {
    await tx.insert(auditLogs).values({
      tenantId: actor.tenantId,
      userId: actor.userId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      reason: entry.reason ?? null,
      deviceId: actor.deviceId,
      ip: actor.ip,
      // filled in by the audit_logs_chain trigger
      seq: 0,
      occurredAt: new Date(),
      hash: Buffer.alloc(0),
    });
  }

  /**
   * Recompute the hash chain from the stored rows. Returns the first sequence
   * number whose hash does not match, or null if the log is intact.
   */
  async verify(tx: Tx): Promise<{ checked: number; brokenAt: number | null }> {
    const res = await tx.execute(sql`
      select seq, audit_ts(occurred_at) as occurred_at, tenant_id::text as tenant_id,
             coalesce(user_id::text, '') as user_id, action, entity_type,
             coalesce(entity_id, '') as entity_id, coalesce(before::text, '') as before,
             coalesce(after::text, '') as after, coalesce(reason, '') as reason,
             encode(prev_hash, 'hex') as prev_hash, encode(hash, 'hex') as hash
        from audit_logs order by seq`);
    let prev = "";
    let checked = 0;
    for (const r of res.rows as Record<string, string>[]) {
      const material = [prev, r.tenant_id, r.seq, r.occurred_at, r.user_id, r.action, r.entity_type,
        r.entity_id, r.before, r.after, r.reason].join("|");
      const expected = createHash("sha256").update(material).digest("hex");
      checked++;
      if ((r.prev_hash ?? "") !== prev || expected !== r.hash) {
        return { checked, brokenAt: Number(r.seq) };
      }
      prev = r.hash!;
    }
    return { checked, brokenAt: null };
  }
}
